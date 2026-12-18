import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

const CHUNK_SIZE_BYTES = 64 * 1024;
const FULL_HASH_THRESHOLD_BYTES = CHUNK_SIZE_BYTES * 3;

/**
 * Computes a deterministic, read-only content fingerprint for move detection.
 * - Files <= 192 KiB: full SHA-256 over every byte + size.
 * - Larger files: SHA-256 over file size + first 64 KiB + middle 64 KiB + last 64 KiB.
 * Opens the file strictly read-only (`"r"`).
 */
export async function computeContentHash(filePath: string, sizeBytes: number): Promise<string> {
  const hash = createHash("sha256");
  hash.update(`hum-v1:${sizeBytes}:`);

  const handle = await open(filePath, "r");
  try {
    if (sizeBytes <= FULL_HASH_THRESHOLD_BYTES) {
      const buffer = Buffer.allocUnsafe(Math.max(sizeBytes, 0));
      let offset = 0;
      while (offset < sizeBytes) {
        const { bytesRead } = await handle.read(buffer, offset, sizeBytes - offset, offset);
        if (bytesRead === 0) {
          break;
        }
        offset += bytesRead;
      }
      hash.update(buffer.subarray(0, offset));
      return `sha256:${hash.digest("hex")}`;
    }

    const chunk = Buffer.allocUnsafe(CHUNK_SIZE_BYTES);
    const offsets = [
      0,
      Math.floor((sizeBytes - CHUNK_SIZE_BYTES) / 2),
      sizeBytes - CHUNK_SIZE_BYTES,
    ];

    for (const pos of offsets) {
      let readTotal = 0;
      while (readTotal < CHUNK_SIZE_BYTES) {
        const { bytesRead } = await handle.read(
          chunk,
          readTotal,
          CHUNK_SIZE_BYTES - readTotal,
          pos + readTotal,
        );
        if (bytesRead === 0) {
          break;
        }
        readTotal += bytesRead;
      }
      hash.update(chunk.subarray(0, readTotal));
    }

    return `sha256-partial:${hash.digest("hex")}`;
  } finally {
    await handle.close();
  }
}
