import { crc32 } from 'node:zlib';
import { embedSavedGraph, readSavedGraph, SavedGraph } from './graph-image.utils';

/** A 1 x 1 PNG, as a canvas exports it: IHDR, IDAT, IEND. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);

const GRAPH: SavedGraph = {
  title: 'Run #12',
  multipleYAxes: true,
  yMin: null,
  yMax: 450,
  view: { min: 1_700_000_000_000, max: 1_700_000_060_000 },
  series: [
    {
      label: 'BMS/Pack/Voltage 0',
      points: [
        { x: 1_700_000_000_000, y: 400.1234 },
        { x: 1_700_000_000_100, y: 401 },
        { x: 1_700_000_000_250, y: -3.5 }
      ]
    },
    { label: 'VCU/CarState/speed 0', points: [{ x: 1_700_000_000_050, y: 12 }] }
  ]
};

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

describe('saved graph images', () => {
  it('reads back the graph embedded in a PNG', async () => {
    const saved = await embedSavedGraph(PNG, GRAPH);
    expect(await readSavedGraph(saved)).toEqual(GRAPH);
  });

  it('stays a valid PNG: the same image, with one compressed text chunk before its end', async () => {
    const saved = await embedSavedGraph(PNG, GRAPH);
    expect(saved.subarray(0, 8)).toEqual(PNG.subarray(0, 8));
    expect(chunks(saved)).toEqual([
      { type: 'IHDR', crcOk: true },
      { type: 'IDAT', crcOk: true },
      { type: 'iTXt', crcOk: true },
      { type: 'IEND', crcOk: true }
    ]);
  });

  it('finds no graph in a PNG without one, or in a file that is not a PNG', async () => {
    expect(await readSavedGraph(PNG)).toBeUndefined();
    expect(await readSavedGraph(new TextEncoder().encode('time,V\r\n'))).toBeUndefined();
  });

  it('finds no graph in a PNG whose chunk was cut short', async () => {
    const saved = await embedSavedGraph(PNG, GRAPH);
    expect(await readSavedGraph(saved.subarray(0, saved.length - 40))).toBeUndefined();
  });
});
