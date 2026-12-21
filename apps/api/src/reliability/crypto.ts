import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Transform, Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * AES-256-GCM stream encryption for platform backups (Phase 11.7,
 * blueprint §11.7.4). Format v1:
 *
 *   [magic "SCBK"][version u8 = 1][IV 12B][ciphertext ...][authTag 16B]
 *
 * The key comes from `BACKUP_ENCRYPTION_KEY` (base64, 32 bytes,
 * validated in config) and is retained by the operator outside the
 * backed-up filesystem (§11.7.5) — it never appears in backups,
 * logs, or API responses. Wrong keys and any tampering fail GCM
 * authentication at end-of-stream.
 */

const MAGIC = Buffer.from("SCBK", "ascii");
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 1 + IV_BYTES;

export function decodeBackupKey(encoded: string): Buffer {
  const decoded = Buffer.from(encoded.trim(), "base64");
  if (decoded.length !== 32) {
    throw new Error("Backup encryption key must decode to exactly 32 bytes");
  }
  return decoded;
}

class GcmEncryptTransform extends Transform {
  readonly #cipher;
  readonly #iv: Buffer;

  constructor(key: Buffer) {
    super();
    this.#iv = randomBytes(IV_BYTES);
    this.#cipher = createCipheriv("aes-256-gcm", key, this.#iv);
    this.push(Buffer.concat([MAGIC, Buffer.from([VERSION]), this.#iv]));
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void {
    try {
      const out = this.#cipher.update(chunk);
      if (out.length > 0) this.push(out);
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }

  override _flush(callback: (error?: Error | null, data?: Buffer) => void): void {
    try {
      const tail = this.#cipher.final();
      if (tail.length > 0) this.push(tail);
      this.push(this.#cipher.getAuthTag());
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

class GcmDecryptTransform extends Transform {
  readonly #decipher;
  #held = Buffer.alloc(0);

  constructor(key: Buffer, iv: Buffer) {
    super();
    this.#decipher = createDecipheriv("aes-256-gcm", key, iv);
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void {
    try {
      this.#held = Buffer.concat([this.#held, chunk]);
      if (this.#held.length > TAG_BYTES) {
        const body = this.#held.subarray(0, this.#held.length - TAG_BYTES);
        this.#held = this.#held.subarray(this.#held.length - TAG_BYTES);
        const out = this.#decipher.update(body);
        if (out.length > 0) this.push(out);
      }
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }

  override _flush(callback: (error?: Error | null, data?: Buffer) => void): void {
    try {
      if (this.#held.length !== TAG_BYTES) {
        throw new Error("Backup file is truncated");
      }
      this.#decipher.setAuthTag(this.#held);
      const tail = this.#decipher.final();
      if (tail.length > 0) this.push(tail);
      callback();
    } catch {
      callback(new Error("Backup authentication failed (wrong key or tampered data)"));
    }
  }
}

export interface EncryptResult {
  destPath: string;
  bytesWritten: number;
  plaintextSha256: string;
}

/** Encrypt a plaintext stream to a file; also hashes the plaintext. */
export async function encryptStreamToFile(
  input: Readable,
  key: Buffer,
  destPath: string,
): Promise<EncryptResult> {
  const hash = createHash("sha256");
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(input, tap, new GcmEncryptTransform(key), createWriteStream(destPath));
  const info = await stat(destPath);
  return {
    destPath,
    bytesWritten: info.size,
    plaintextSha256: hash.digest("hex"),
  };
}

/** Open an encrypted backup as a plaintext stream (validates header). */
export async function decryptFileToReadable(
  srcPath: string,
  key: Buffer,
): Promise<Readable> {
  const handle = await open(srcPath, "r");
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(header, 0, HEADER_BYTES, 0);
    if (bytesRead < HEADER_BYTES) {
      throw new Error("Backup file is truncated (incomplete header)");
    }
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error("Not a StaticCloud backup file (bad magic)");
    }
    if (header[MAGIC.length] !== VERSION) {
      throw new Error("Unsupported backup format version");
    }
    const iv = header.subarray(MAGIC.length + 1, HEADER_BYTES);
    return createReadStream(srcPath, { start: HEADER_BYTES }).pipe(
      new GcmDecryptTransform(key, Buffer.from(iv)),
    ) as Readable;
  } finally {
    await handle.close();
  }
}

/**
 * Full decryption pass verifying GCM authenticity and the recorded
 * plaintext SHA-256 (§11.7 REL-07 "verify archive" step).
 */
export async function verifyEncryptedFile(
  srcPath: string,
  key: Buffer,
  expectedPlaintextSha256: string,
): Promise<boolean> {
  const input = await decryptFileToReadable(srcPath, key);
  const hash = createHash("sha256");
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      callback();
    },
  });
  await pipeline(input, sink);
  return hash.digest("hex") === expectedPlaintextSha256;
}

/** Decrypt a backup file to a plaintext file (used by restore). */
export async function decryptFileToFile(
  srcPath: string,
  key: Buffer,
  destPath: string,
): Promise<{ bytesWritten: number; plaintextSha256: string }> {
  const input = await decryptFileToReadable(srcPath, key);
  const hash = createHash("sha256");
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(input, tap, createWriteStream(destPath, { flags: "wx" }));
  const info = await stat(destPath);
  return { bytesWritten: info.size, plaintextSha256: hash.digest("hex") };
}
