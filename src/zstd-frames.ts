import { zstdDecompressSync } from 'node:zlib';

const maxDecodedBytes = 128 * 1024 * 1024;

// RFC 8878 §3.1.1. Frame boundaries matter because Node 24 decodes one frame,
// including partial output if that frame's final block or checksum is absent.
function frameEnd(buffer: Buffer, start: number): number | undefined {
  if (buffer.length - start < 4) return;
  const magic = buffer.readUInt32LE(start);
  if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
    if (buffer.length - start < 8) return;
    const end = start + 8 + buffer.readUInt32LE(start + 4);
    return end <= buffer.length ? end : undefined;
  }
  if (magic !== 0xfd2fb528) throw new Error(`Invalid Zstandard frame at byte ${start}`);
  if (buffer.length - start < 5) return;
  const descriptor = buffer[start + 4];
  if (descriptor & 8) throw new Error('Invalid Zstandard frame descriptor');
  const singleSegment = Boolean(descriptor & 32);
  const contentSizeBytes = [singleSegment ? 1 : 0, 2, 4, 8][descriptor >>> 6];
  const dictionaryBytes = [0, 1, 2, 4][descriptor & 3];
  let cursor = start + 5 + (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  while (cursor + 3 <= buffer.length) {
    const block = buffer.readUIntLE(cursor, 3);
    const type = (block >>> 1) & 3;
    if (type === 3) throw new Error('Invalid Zstandard block');
    cursor += 3 + (type === 1 ? 1 : block >>> 3);
    if (block & 1) {
      const end = cursor + (descriptor & 4 ? 4 : 0);
      return end <= buffer.length ? end : undefined;
    }
  }
}

export function decodeCompleteFrames(buffer: Buffer) {
  const parts: Buffer[] = [];
  let offset = 0;
  let decodedBytes = 0;
  while (offset < buffer.length) {
    const end = frameEnd(buffer, offset);
    if (end === undefined) break;
    if (buffer.readUInt32LE(offset) === 0xfd2fb528) {
      const remaining = maxDecodedBytes - decodedBytes;
      if (remaining <= 0) throw new Error('DSH journal exceeds the decoded size limit');
      const decoded = zstdDecompressSync(buffer.subarray(offset, end), { maxOutputLength: remaining });
      parts.push(decoded);
      decodedBytes += decoded.length;
    }
    offset = end;
  }
  return { decoded: Buffer.concat(parts, decodedBytes), incompleteFrame: offset < buffer.length };
}
