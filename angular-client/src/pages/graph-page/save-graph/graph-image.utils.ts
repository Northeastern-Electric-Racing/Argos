import { deflate, inflate } from './deflate.utils';

/** The iTXt keyword the text is stored under. */
const KEYWORD = 'argos-graph';
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** After the keyword: NUL, compression flag 1 and method 0 (zlib), then an empty language tag and translated keyword. */
const HEADER = new TextEncoder().encode(KEYWORD + '\0\x01\x00\0\0');

/** Returns the PNG with the text added as a zlib-compressed iTXt chunk just before its IEND (spike #862). */
export async function embedText(png: Uint8Array, text: string): Promise<Uint8Array<ArrayBuffer>> {
  const end = findChunk(png, 'IEND');
  if (end === undefined) throw new Error('Not a PNG');
  return concat(png.subarray(0, end), chunk('iTXt', concat(HEADER, await deflate(text))), png.subarray(end));
}

/** The text embedText added, or undefined if the file has none or isn't a PNG. */
export async function readText(png: Uint8Array): Promise<string | undefined> {
  const at = findChunk(png, 'iTXt', KEYWORD);
  if (at === undefined) return undefined;
  const length = new DataView(png.buffer, png.byteOffset).getUint32(at);
  return inflate(png.slice(at + 8 + HEADER.length, at + 8 + length)).catch(() => undefined);
}

/** The offset of the first whole chunk of this type (and, for text chunks, keyword), or undefined. */
function findChunk(png: Uint8Array, type: string, keyword = ''): number | undefined {
  if (SIGNATURE.some((byte, i) => png[i] !== byte)) return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 12 <= png.length; ) {
    const length = view.getUint32(at);
    if (at + 12 + length > png.length) return undefined;
    if (latin1(png.subarray(at + 4, at + 8 + Math.min(length, 80))).startsWith(type + keyword)) return at;
    at += 12 + length;
  }
  return undefined;
}

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const typeAndData = concat(new TextEncoder().encode(type), data);
  const out = new Uint8Array(typeAndData.length + 8);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeAndData, 4);
  view.setUint32(out.length - 4, crc32(typeAndData));
  return out;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The PNG spec's CRC-32 (ISO 3309), over a chunk's type and data. */
const crc32 = (bytes: Uint8Array): number =>
  (bytes.reduce((c, byte) => CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const latin1 = (bytes: Uint8Array): string => String.fromCharCode(...bytes);
