/** The tEXt keyword the graph is stored under. */
const KEYWORD = 'argos-graph';
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A chunk's bytes besides its data: length, type and CRC. */
const CHUNK_OVERHEAD = 12;

/** Returns the PNG with an encoded graph (encodeGraphSnapshot) in a text chunk just before its IEND. */
export function embedGraph(png: Uint8Array, encoded: string): Uint8Array<ArrayBuffer> {
  const end = png.length - CHUNK_OVERHEAD; // IEND is last, and empty
  const typeAndData = new TextEncoder().encode('tEXt' + KEYWORD + '\0' + encoded);
  const out = new Uint8Array(png.length + typeAndData.length + 8);
  const view = new DataView(out.buffer);
  out.set(png.subarray(0, end));
  view.setUint32(end, typeAndData.length - 4);
  out.set(typeAndData, end + 4);
  view.setUint32(end + 4 + typeAndData.length, crc32(typeAndData));
  out.set(png.subarray(end), end + 8 + typeAndData.length);
  return out;
}

/** The encoded graph embedGraph put in a PNG, or undefined if the file has none, is cut short or isn't a PNG. */
export function readEmbeddedGraph(png: Uint8Array): string | undefined {
  if (SIGNATURE.some((byte, i) => png[i] !== byte)) return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = SIGNATURE.length; at + CHUNK_OVERHEAD <= png.length; at += CHUNK_OVERHEAD + view.getUint32(at)) {
    const text = new TextDecoder('latin1').decode(png.subarray(at + 4, at + 8 + view.getUint32(at)));
    const prefix = 'tEXt' + KEYWORD + '\0';
    if (text.startsWith(prefix)) {
      return at + CHUNK_OVERHEAD + view.getUint32(at) <= png.length ? text.slice(prefix.length) : undefined;
    }
  }
  return undefined;
}

/** The PNG spec's CRC-32 (ISO 3309), over a chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
