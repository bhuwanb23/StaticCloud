import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildZip } from "../deployments/fixtures.js";
import { extractZipToDirectory, readZipEntryBuffer, ZipWriter } from "./archive.js";
import {
  decodeBackupKey,
  decryptFileToFile,
  decryptFileToReadable,
  encryptStreamToFile,
  verifyEncryptedFile,
} from "./crypto.js";

/**
 * ZIP writer/extractor + AES-256-GCM round trips (Phase 11.6/11.7
 * foundations): content fidelity, checksum enforcement, traversal
 * rejection, tamper/wrong-key/truncation detection.
 */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-archive-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("streaming ZIP writer", () => {
  it("round-trips files and buffers through yauzl extraction", async () => {
    const srcFile = path.join(root, "source.bin");
    const binary = randomBytes(200_000);
    await writeFile(srcFile, binary);
    const zipPath = path.join(root, "out.zip");

    const { createWriteStream } = await import("node:fs");
    const writer = new ZipWriter(createWriteStream(zipPath));
    const fileResult = await writer.addFile("nested/dir/source.bin", srcFile);
    const bufferResult = await writer.addBuffer("manifest.json", '{"ok":true}');
    const unicodeResult = await writer.addBuffer("ünïcode-文件.txt", "héllo");
    const finalized = await writer.finalize();

    expect(finalized.entries).toBe(3);
    expect(fileResult.sha256).toBe(sha256(binary));
    expect(fileResult.size).toBe(binary.length);
    expect(bufferResult.size).toBe(Buffer.byteLength('{"ok":true}'));
    expect(unicodeResult.name).toBe("ünïcode-文件.txt");

    const destDir = path.join(root, "extracted");
    const extracted = await extractZipToDirectory(zipPath, destDir, {
      maxTotalBytes: 10 * 1024 * 1024,
      maxFiles: 10,
      maxSingleFileBytes: 10 * 1024 * 1024,
      maxDepth: 10,
      checksums: new Map([
        ["nested/dir/source.bin", sha256(binary)],
        ["manifest.json", sha256(Buffer.from('{"ok":true}'))],
      ]),
      uncheckedEntries: new Set(["ünïcode-文件.txt"]),
    });
    expect(extracted.files).toHaveLength(3);
    await expect(readFile(path.join(destDir, "nested/dir/source.bin"))).resolves.toEqual(
      binary,
    );
    await expect(readFile(path.join(destDir, "ünïcode-文件.txt"), "utf8")).resolves.toBe(
      "héllo",
    );

    const manifest = await readZipEntryBuffer(zipPath, "manifest.json", 1024);
    expect(manifest.toString("utf8")).toBe('{"ok":true}');
  });

  it("rejects checksum mismatches and unlisted entries", async () => {
    const zipPath = path.join(root, "bad.zip");
    const { createWriteStream } = await import("node:fs");
    const writer = new ZipWriter(createWriteStream(zipPath));
    await writer.addBuffer("a.txt", "hello");
    await writer.addBuffer("b.txt", "world");
    await writer.finalize();

    await expect(
      extractZipToDirectory(zipPath, path.join(root, "x1"), {
        maxTotalBytes: 1024,
        maxFiles: 10,
        maxSingleFileBytes: 1024,
        maxDepth: 5,
        checksums: new Map([["a.txt", "0".repeat(64)]]),
        uncheckedEntries: new Set(["b.txt"]),
      }),
    ).rejects.toThrow(/Checksum mismatch/);

    await expect(
      extractZipToDirectory(zipPath, path.join(root, "x2"), {
        maxTotalBytes: 1024,
        maxFiles: 10,
        maxSingleFileBytes: 1024,
        maxDepth: 5,
        checksums: new Map([["a.txt", sha256(Buffer.from("hello"))]]),
      }),
    ).rejects.toThrow(/missing from checksums/);
  });

  it("extraction rejects traversal entries in foreign archives", async () => {
    const zipPath = path.join(root, "evil.zip");
    await writeFile(zipPath, buildZip([{ name: "../evil.txt", data: "pwned" }]));
    await expect(
      extractZipToDirectory(zipPath, path.join(root, "dest"), {
        maxTotalBytes: 1024,
        maxFiles: 10,
        maxSingleFileBytes: 1024,
        maxDepth: 5,
      }),
    ).rejects.toThrow(/invalid relative path|Unsafe ZIP entry name|not a valid ZIP/);
  });
});

describe("AES-256-GCM backup encryption", () => {
  const key = decodeBackupKey(randomBytes(32).toString("base64"));

  it("round-trips and verifies via recorded plaintext hash", async () => {
    const payload = randomBytes(150_000);
    const encPath = path.join(root, "backup.enc");
    const encrypted = await encryptStreamToFile(
      Readable.from([payload]) as Readable,
      key,
      encPath,
    );
    expect(encrypted.plaintextSha256).toBe(sha256(payload));
    expect(encrypted.bytesWritten).toBeGreaterThan(payload.length);

    await expect(
      verifyEncryptedFile(encPath, key, encrypted.plaintextSha256),
    ).resolves.toBe(true);
    await expect(verifyEncryptedFile(encPath, key, "0".repeat(64))).resolves.toBe(false);

    const plainPath = path.join(root, "backup.zip");
    const decrypted = await decryptFileToFile(encPath, key, plainPath);
    expect(decrypted.plaintextSha256).toBe(sha256(payload));
    await expect(readFile(plainPath)).resolves.toEqual(payload);
  });

  it("detects tampering, wrong keys, and truncation", async () => {
    const encPath = path.join(root, "backup2.enc");
    await encryptStreamToFile(
      Readable.from([Buffer.from("sensitive platform backup payload")]) as Readable,
      key,
      encPath,
    );
    const tampered = Buffer.from(await readFile(encPath));
    tampered[tampered.length - 20]! ^= 0xff; // flip a ciphertext bit
    const tamperedPath = path.join(root, "tampered.enc");
    await writeFile(tamperedPath, tampered);

    const drain = async (p: string, k: Buffer): Promise<void> => {
      const stream = await decryptFileToReadable(p, k);
      const sink = new Writable({
        write(_chunk: Buffer, _encoding: BufferEncoding, cb: (e?: Error | null) => void) {
          cb();
        },
      });
      await pipeline(stream, sink);
    };

    await expect(drain(tamperedPath, key)).rejects.toThrow(/authentication failed/);
    await expect(drain(encPath, randomBytes(32))).rejects.toThrow(
      /authentication failed/,
    );

    const truncatedPath = path.join(root, "truncated.enc");
    await writeFile(truncatedPath, tampered.subarray(0, 24));
    await expect(drain(truncatedPath, key)).rejects.toThrow(
      /truncated|authentication failed/,
    );

    const notBackupPath = path.join(root, "not-backup.enc");
    await writeFile(notBackupPath, "plain bytes, not a backup......");
    await expect(drain(notBackupPath, key)).rejects.toThrow(/bad magic/);
  });

  it("decodes only canonical 32-byte keys", () => {
    expect(() => decodeBackupKey("aGVsbG8=")).toThrow(/32 bytes/);
    expect(decodeBackupKey(randomBytes(32).toString("base64"))).toHaveLength(32);
  });
});
