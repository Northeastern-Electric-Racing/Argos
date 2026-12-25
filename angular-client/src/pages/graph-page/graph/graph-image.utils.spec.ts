import { crc32 } from 'node:zlib';
import { embedGraph, readEmbeddedGraph } from './graph-image.utils';

/** A 1 x 1 PNG, as a canvas exports it: IHDR, IDAT, IEND. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);

/** Each chunk's type and whether its CRC matches, in file order. */
function chunks(png: Uint8Array): { type: string; crcOk: boolean }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const found = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    const typeAndData = png.subarray(at + 4, at + 8 + length);
    found.push({
      type: String.fromCharCode(...typeAndData.subarray(0, 4)),
      crcOk: view.getUint32(at + 8 + length) === crc32(typeAndData)
    });
    at += 12 + length;
  }
  return found;
}

describe('graph images', () => {
  it('reads back the graph embedded in a PNG', () => {
    expect(readEmbeddedGraph(embedGraph(PNG, 'q1bKL_-9'))).toBe('q1bKL_-9');
  });

  it('stays a valid PNG: the same image, with one text chunk before its end', () => {
    const saved = embedGraph(PNG, 'q1bKL_-9');

    expect(saved.subarray(0, 8)).toEqual(PNG.subarray(0, 8));
    expect(chunks(saved)).toEqual([
      { type: 'IHDR', crcOk: true },
      { type: 'IDAT', crcOk: true },
      { type: 'tEXt', crcOk: true },
      { type: 'IEND', crcOk: true }
    ]);
  });

  it('finds no graph in a PNG without one, one cut short, or a file that is not a PNG', () => {
    const saved = embedGraph(PNG, 'q1bKL_-9');

    expect(readEmbeddedGraph(PNG)).toBeUndefined();
    expect(readEmbeddedGraph(saved.subarray(0, saved.length - 20))).toBeUndefined();
    expect(readEmbeddedGraph(new TextEncoder().encode('time,V\r\n'))).toBeUndefined();
  });
});
