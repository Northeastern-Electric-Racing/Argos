import { crc32 } from 'node:zlib';
import type { SavedGraph } from '../saved-graph.utils';
import { embedSavedGraph, readSavedGraph } from './graph-image.utils';

/** A 1 x 1 PNG, as a canvas exports it: IHDR, IDAT, IEND. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);

const GRAPH: SavedGraph = {
  source: 'Run #12',
  multipleYAxes: true,
  yMin: null,
  yMax: 450,
  series: [
    {
      topic: 'BMS/Pack/Voltage',
      index: 0,
      points: [
        { x: 1_700_000_000_000, y: 400.1234 },
        { x: 1_700_000_000_100, y: 401 },
        { x: 1_700_000_000_250, y: -3.5 }
      ]
    },
    { topic: 'BMS/Pack/Voltage', index: 2, points: [{ x: 1_700_000_000_020, y: 3.9 }] },
    { topic: 'VCU/CarState/speed', index: 0, points: [{ x: 1_700_000_000_050, y: 12 }] }
  ]
};

/** A PNG chunk of this type and data, length and CRC framed as the spec says. */
function framedChunk(type: string, data: Uint8Array): Uint8Array {
  const typeAndData = new Uint8Array([...new TextEncoder().encode(type), ...data]);
  const out = new Uint8Array(typeAndData.length + 8);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeAndData, 4);
  view.setUint32(out.length - 4, crc32(typeAndData));
  return out;
}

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

  it('finds no graph in a whole, correctly framed chunk whose compressed data is broken', async () => {
    // The iTXt header embedSavedGraph writes, then a zlib header followed by bytes that are no deflate stream
    const header = new TextEncoder().encode('argos-graph\0\x01\x00\0\0');
    const garbage = framedChunk('iTXt', new Uint8Array([...header, 0x78, 0x9c, 0xff, 0xff, 0xff, 0x00, 0x13, 0x37]));
    const iend = PNG.length - 12;
    const png = new Uint8Array([...PNG.subarray(0, iend), ...garbage, ...PNG.subarray(iend)]);
    expect(chunks(png).map((c) => c.crcOk)).toEqual([true, true, true, true]);

    expect(await readSavedGraph(png)).toBeUndefined();
  });
});
