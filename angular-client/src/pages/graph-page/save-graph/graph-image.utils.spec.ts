import { crc32 } from 'node:zlib';
import { embedText, readText } from './graph-image.utils';

/** A 1 x 1 PNG, as a canvas exports it: IHDR, IDAT, IEND. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);

/** Each chunk's type and whether its CRC matches, in file order. */
function chunks(png: Uint8Array): string[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const found = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    const typeAndData = png.subarray(at + 4, at + 8 + length);
    const crcOk = view.getUint32(at + 8 + length) === crc32(typeAndData);
    found.push(String.fromCharCode(...typeAndData.subarray(0, 4)) + (crcOk ? '' : ' (bad CRC)'));
    at += 12 + length;
  }
  return found;
}

describe('graph images', () => {
  it('reads back the text embedded in a PNG', async () => {
    expect(await readText(await embedText(PNG, 'Run #12 °C'))).toBe('Run #12 °C');
  });

  it('stays a valid PNG: the same image, with one text chunk before its end', async () => {
    const png = await embedText(PNG, 'Run #12');
    expect(png.subarray(0, 8)).toEqual(PNG.subarray(0, 8));
    expect(chunks(png)).toEqual(['IHDR', 'IDAT', 'iTXt', 'IEND']);
  });

  it('finds nothing in a PNG without the text, one cut short, or another kind of file', async () => {
    const png = await embedText(PNG, 'Run #12');
    expect(await readText(PNG)).toBeUndefined();
    expect(await readText(png.slice(0, png.length - 40))).toBeUndefined();
    expect(await readText(new TextEncoder().encode('time,V\r\n'))).toBeUndefined();
  });
});
