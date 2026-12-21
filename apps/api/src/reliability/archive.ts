import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { Readable, Transform, type Writable } from "node:stream";
import { createDeflateRaw } from "node:zlib";
import yauzl from "yauzl";
import { conflictError, validationError } from "../errors.js";

/**
 * Streaming ZIP writer + safe extraction (Phase 11, REL-06/07/08).
 *
 * Hand-rolled writer (no new dependency — the `archiver` package's
 * transitive `minimatch` advisories regressed the zero-vulnerability
 * posture): sequential entries, raw deflate, data descriptors,
 * ZIP64 when sizes/offsets/counts require it. The central directory
 * always carries final values. Extraction treats the archive as
 * untrusted input even when it comes from an administrator (§11.8.2):
 * path containment, size/count/depth caps, symlink rejection,
 * declared-vs-actual size checks, and optional SHA-256 verification
 * against a checksums manifest.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer: Buffer, initial = 0): number {
  let crc = initial ^ 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getSeconds() >> 1) | (date.getMinutes() << 5) | (date.getHours() << 11),
    day: date.getDate() | ((date.getMonth() + 1) << 5) | ((year - 1980) << 9),
  };
}

const ZIP64_LIMIT = 0xffffffff;
const LFH_SIG = 0x04034b50;
const DD_SIG = 0x08074b50;
const CD_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const METHOD_DEFLATE = 8;

interface CentralRecord {
  name: string;
  nameBytes: Buffer;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
  dosTime: number;
  dosDate: number;
}

export interface ZipEntryResult {
  name: string;
  size: number;
  sha256: string;
  crc32: number;
  compressedSize: number;
}

export interface ZipFinalizeResult {
  entries: number;
  bytesWritten: number;
}

export function validateZipEntryName(name: string): string {
  if (!name || name.length > 1024) {
    throw validationError([{ path: "archive", message: "Invalid ZIP entry name" }]);
  }
  const normalized = name.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized) ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    throw validationError([
      { path: "archive", message: `Unsafe ZIP entry name: ${name}` },
    ]);
  }
  return normalized;
}

class HashCountingReader {
  readonly hash = createHash("sha256");
  crc = 0;
  size = 0;

  consume(chunk: Buffer): void {
    this.hash.update(chunk);
    this.crc = crc32(chunk, this.crc);
    this.size += chunk.length;
  }

  digest(): string {
    return this.hash.digest("hex");
  }
}

export class ZipWriter {
  readonly #output: Writable;
  #offset = 0;
  #records: CentralRecord[] = [];
  #finalized = false;

  constructor(output: Writable) {
    this.#output = output;
  }

  async addFile(entryName: string, absolutePath: string): Promise<ZipEntryResult> {
    const name = validateZipEntryName(entryName);
    const analyze = new HashCountingReader();
    for await (const chunk of createReadStream(absolutePath) as AsyncIterable<Buffer>) {
      analyze.consume(chunk as Buffer);
    }
    return this.#appendEntry(name, analyze, () => createReadStream(absolutePath));
  }

  async addBuffer(entryName: string, data: Buffer | string): Promise<ZipEntryResult> {
    const name = validateZipEntryName(entryName);
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    const analyze = new HashCountingReader();
    analyze.consume(buffer);
    return this.#appendEntry(name, analyze, () => Readable.from([buffer]) as Readable);
  }

  async finalize(): Promise<ZipFinalizeResult> {
    if (this.#finalized) throw new Error("ZipWriter already finalized");
    this.#finalized = true;
    const cdStart = this.#offset;
    for (const record of this.#records) {
      await this.#write(this.#centralRecord(record));
    }
    const cdSize = this.#offset - cdStart;
    const entryCount = this.#records.length;
    const needsZip64 =
      entryCount > 0xffff || cdSize >= ZIP64_LIMIT || cdStart >= ZIP64_LIMIT;
    if (needsZip64) {
      const zip64Eocd = Buffer.alloc(56);
      zip64Eocd.writeUInt32LE(ZIP64_EOCD_SIG, 0);
      zip64Eocd.writeBigUInt64LE(44n, 4);
      zip64Eocd.writeUInt16LE(45, 12); // version made by
      zip64Eocd.writeUInt16LE(45, 14); // version needed
      zip64Eocd.writeUInt32LE(0, 16); // disk
      zip64Eocd.writeUInt32LE(0, 20); // cd disk
      zip64Eocd.writeBigUInt64LE(BigInt(entryCount), 24);
      zip64Eocd.writeBigUInt64LE(BigInt(entryCount), 32);
      zip64Eocd.writeBigUInt64LE(BigInt(cdSize), 40);
      zip64Eocd.writeBigUInt64LE(BigInt(cdStart), 48);
      await this.#write(zip64Eocd);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(ZIP64_LOCATOR_SIG, 0);
      locator.writeBigUInt64LE(BigInt(cdStart + cdSize), 12);
      locator.writeUInt32LE(1, 16);
      await this.#write(locator);
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    const saturatedCount = needsZip64 ? 0xffff : entryCount;
    eocd.writeUInt16LE(saturatedCount, 8);
    eocd.writeUInt16LE(saturatedCount, 10);
    eocd.writeUInt32LE(needsZip64 ? ZIP64_LIMIT : cdSize, 12);
    eocd.writeUInt32LE(needsZip64 ? ZIP64_LIMIT : cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    await this.#write(eocd);

    this.#output.end();
    await once(this.#output, "finish");
    return { entries: entryCount, bytesWritten: this.#offset };
  }

  async #appendEntry(
    name: string,
    analyzed: HashCountingReader,
    openStream: () => Readable,
  ): Promise<ZipEntryResult> {
    if (this.#finalized) throw new Error("ZipWriter already finalized");
    const nameBytes = Buffer.from(name, "utf8");
    // eslint-disable-next-line no-control-regex -- intentional range check for the ZIP UTF-8 flag
    const nonAscii = /[^\x00-\x7f]/.test(name);
    const flags = 0x08 | (nonAscii ? 0x800 : 0); // data descriptor (+UTF-8)
    const zip64 = analyzed.size >= ZIP64_LIMIT;
    const { time, day } = dosDateTime(new Date());
    const entryOffset = this.#offset;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(LFH_SIG, 0);
    header.writeUInt16LE(zip64 ? 45 : 20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(METHOD_DEFLATE, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(day, 12);
    header.writeUInt32LE(0, 14); // crc in descriptor
    header.writeUInt32LE(zip64 ? ZIP64_LIMIT : 0, 18);
    header.writeUInt32LE(zip64 ? ZIP64_LIMIT : 0, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(zip64 ? 20 : 0, 28);
    await this.#write(header);
    await this.#write(nameBytes);
    if (zip64) {
      const extra = Buffer.alloc(20);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(0xffffffffffffffffn, 4);
      extra.writeBigUInt64LE(0xffffffffffffffffn, 12);
      await this.#write(extra);
    }

    const compressedSize = await this.#pumpDeflate(openStream());
    analyzed.crc = analyzed.crc >>> 0;

    const descriptor = zip64 ? Buffer.alloc(24) : Buffer.alloc(16);
    descriptor.writeUInt32LE(DD_SIG, 0);
    descriptor.writeUInt32LE(analyzed.crc, 4);
    if (zip64) {
      descriptor.writeBigUInt64LE(BigInt(compressedSize), 8);
      descriptor.writeBigUInt64LE(BigInt(analyzed.size), 16);
    } else {
      descriptor.writeUInt32LE(compressedSize, 8);
      descriptor.writeUInt32LE(analyzed.size, 12);
    }
    await this.#write(descriptor);

    this.#records.push({
      name,
      nameBytes,
      flags,
      crc: analyzed.crc,
      compressedSize,
      uncompressedSize: analyzed.size,
      offset: entryOffset,
      dosTime: time,
      dosDate: day,
    });
    return {
      name,
      size: analyzed.size,
      sha256: analyzed.digest(),
      crc32: analyzed.crc,
      compressedSize,
    };
  }

  async #pumpDeflate(input: Readable): Promise<number> {
    const deflate = createDeflateRaw();
    let compressed = 0;
    let chain: Promise<void> = Promise.resolve();
    let failure: unknown = null;
    deflate.on("data", (chunk: Buffer) => {
      compressed += chunk.length;
      chain = chain
        .then(() => this.#write(chunk))
        .catch((error: unknown) => {
          failure ??= error;
        });
    });
    const endPromise = once(deflate, "end");
    const errorPromise = once(deflate, "error").then(([error]) => {
      throw error;
    });
    errorPromise.catch(() => undefined);
    for await (const chunk of input) {
      if (!deflate.write(chunk as Buffer)) {
        await once(deflate, "drain");
      }
    }
    deflate.end();
    await Promise.race([endPromise, errorPromise]);
    await chain;
    if (failure) throw failure;
    return compressed;
  }

  #centralRecord(record: CentralRecord): Buffer {
    const needsZip64 =
      record.uncompressedSize >= ZIP64_LIMIT ||
      record.compressedSize >= ZIP64_LIMIT ||
      record.offset >= ZIP64_LIMIT;
    const extraParts: Buffer[] = [];
    if (needsZip64) {
      const values: bigint[] = [];
      if (record.uncompressedSize >= ZIP64_LIMIT)
        values.push(BigInt(record.uncompressedSize));
      if (
        record.compressedSize >= ZIP64_LIMIT ||
        record.uncompressedSize >= ZIP64_LIMIT
      ) {
        values.push(BigInt(record.compressedSize));
      }
      if (record.offset >= ZIP64_LIMIT) values.push(BigInt(record.offset));
      const extra = Buffer.alloc(4 + values.length * 8);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(values.length * 8, 2);
      values.forEach((value, index) => {
        extra.writeBigUInt64LE(value, 4 + index * 8);
      });
      extraParts.push(extra);
    }
    const extra = Buffer.concat(extraParts);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(CD_SIG, 0);
    header.writeUInt16LE(20, 4); // version made by
    header.writeUInt16LE(needsZip64 ? 45 : 20, 6);
    header.writeUInt16LE(record.flags, 8);
    header.writeUInt16LE(METHOD_DEFLATE, 10);
    header.writeUInt16LE(record.dosTime, 12);
    header.writeUInt16LE(record.dosDate, 14);
    header.writeUInt32LE(record.crc, 16);
    header.writeUInt32LE(
      record.compressedSize >= ZIP64_LIMIT ? ZIP64_LIMIT : record.compressedSize,
      20,
    );
    header.writeUInt32LE(
      record.uncompressedSize >= ZIP64_LIMIT ? ZIP64_LIMIT : record.uncompressedSize,
      24,
    );
    header.writeUInt16LE(record.nameBytes.length, 28);
    header.writeUInt16LE(extra.length, 30);
    header.writeUInt16LE(0, 32); // comment length
    header.writeUInt16LE(0, 34); // disk number
    header.writeUInt16LE(0, 36); // internal attrs
    header.writeUInt32LE(0, 38); // external attrs
    header.writeUInt32LE(record.offset >= ZIP64_LIMIT ? ZIP64_LIMIT : record.offset, 42);
    return Buffer.concat([header, record.nameBytes, extra]);
  }

  async #write(chunk: Buffer): Promise<void> {
    this.#offset += chunk.length;
    if (!this.#output.write(chunk)) {
      await once(this.#output, "drain");
    }
  }
}

export interface ExtractZipOptions {
  maxTotalBytes: number;
  maxFiles: number;
  maxSingleFileBytes: number;
  maxDepth: number;
  /**
   * When provided, entries whose names appear here are SHA-256
   * verified; entries absent from the map are allowed only when also
   * listed in `uncheckedEntries`.
   */
  checksums?: ReadonlyMap<string, string>;
  uncheckedEntries?: ReadonlySet<string>;
}

export interface ExtractZipResult {
  files: string[];
  totalBytes: number;
  shaByEntry: Map<string, string>;
}

function isSymlinkEntry(entry: yauzl.Entry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
  return mode === 0o120000;
}

async function openZip(archivePath: string): Promise<yauzl.ZipFile> {
  try {
    return await yauzl.openPromise(archivePath, {
      lazyEntries: true,
      strictFileNames: true,
    });
  } catch {
    throw validationError([
      { path: "archive", message: "Uploaded file is not a valid ZIP archive" },
    ]);
  }
}

/** Read one entry into memory (bounded) — for small JSON documents. */
export async function readZipEntryBuffer(
  archivePath: string,
  entryName: string,
  maxBytes: number,
): Promise<Buffer> {
  const zip = await openZip(archivePath);
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== entryName) continue;
      if (entry.uncompressedSize > maxBytes) {
        throw validationError([
          { path: "archive", message: `Entry ${entryName} exceeds size limit` },
        ]);
      }
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of stream) {
        total += (chunk as Buffer).length;
        if (total > maxBytes) {
          throw validationError([
            { path: "archive", message: `Entry ${entryName} exceeds size limit` },
          ]);
        }
        chunks.push(chunk as Buffer);
      }
      return Buffer.concat(chunks);
    }
  } finally {
    zip.close();
  }
  throw validationError([
    { path: "archive", message: `Archive is missing entry ${entryName}` },
  ]);
}

/** Safely extract an (untrusted) archive into a fresh directory. */
export async function extractZipToDirectory(
  archivePath: string,
  destDir: string,
  options: ExtractZipOptions,
): Promise<ExtractZipResult> {
  const zip = await openZip(archivePath);
  const files: string[] = [];
  const shaByEntry = new Map<string, string>();
  let totalBytes = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const rawName = entry.fileName;
      const isDirectory = rawName.endsWith("/");
      const name = validateZipEntryName(isDirectory ? rawName.slice(0, -1) : rawName);
      const segments = name.split("/");
      if (segments.some((s) => s.length === 0)) {
        throw validationError([
          { path: "archive", message: `Invalid ZIP entry name: ${rawName}` },
        ]);
      }
      if (segments.length > options.maxDepth) {
        throw validationError([
          { path: "archive", message: `ZIP entry exceeds maximum depth: ${rawName}` },
        ]);
      }
      if (isSymlinkEntry(entry)) {
        throw validationError([
          { path: "archive", message: `Symbolic links are not allowed: ${rawName}` },
        ]);
      }
      const destination = path.resolve(destDir, ...segments);
      if (
        destination !== destDir &&
        !destination.startsWith(`${path.resolve(destDir)}${path.sep}`)
      ) {
        throw validationError([
          { path: "archive", message: `ZIP entry escapes destination: ${rawName}` },
        ]);
      }
      if (isDirectory) {
        await mkdir(destination, { recursive: true });
        continue;
      }
      if (files.length >= options.maxFiles) {
        throw validationError([
          { path: "archive", message: "Archive exceeds maximum file count" },
        ]);
      }
      if (entry.uncompressedSize > options.maxSingleFileBytes) {
        throw validationError([
          { path: "archive", message: `ZIP entry too large: ${rawName}` },
        ]);
      }
      if (totalBytes + entry.uncompressedSize > options.maxTotalBytes) {
        throw validationError([
          { path: "archive", message: "Extracted archive exceeds maximum total size" },
        ]);
      }

      await mkdir(path.dirname(destination), { recursive: true });
      const hash = createHash("sha256");
      let actualBytes = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          actualBytes += chunk.length;
          totalBytes += chunk.length;
          if (actualBytes > options.maxSingleFileBytes) {
            callback(new Error(`Extracted file exceeds limit: ${rawName}`));
            return;
          }
          if (totalBytes > options.maxTotalBytes) {
            callback(new Error("Extracted archive exceeds maximum total size"));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      const stream = await zip.openReadStreamPromise(entry);
      try {
        await new Promise<void>((resolvePromise, rejectPromise) => {
          const writeStream = createWriteStream(destination, { flags: "wx" });
          stream.pipe(counter).pipe(writeStream);
          writeStream.on("finish", resolvePromise);
          writeStream.on("error", rejectPromise);
          stream.on("error", rejectPromise);
          counter.on("error", rejectPromise);
        });
      } catch (error) {
        await rm(destination, { force: true }).catch(() => undefined);
        if (error instanceof Error && /exceeds/i.test(error.message)) {
          throw validationError([{ path: "archive", message: error.message }]);
        }
        throw conflictError(`Failed to extract archive entry: ${rawName}`);
      }
      if (actualBytes !== entry.uncompressedSize) {
        await rm(destination, { force: true }).catch(() => undefined);
        throw conflictError(
          `Archive entry size mismatch (possible tampering): ${rawName}`,
        );
      }
      const sha256 = hash.digest("hex");
      const relative = segments.join("/");
      shaByEntry.set(relative, sha256);
      if (options.checksums) {
        const expected = options.checksums.get(relative);
        if (expected !== undefined) {
          if (expected !== sha256) {
            throw conflictError(`Checksum mismatch for archive entry: ${relative}`);
          }
        } else if (!options.uncheckedEntries?.has(relative)) {
          throw conflictError(`Archive entry missing from checksums: ${relative}`);
        }
      }
      files.push(relative);
    }
  } finally {
    zip.close();
  }
  return { files, totalBytes, shaByEntry };
}
