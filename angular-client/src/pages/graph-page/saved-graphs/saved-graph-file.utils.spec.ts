import { syntheticRun } from 'src/pages/overlay-bench/synthetic-run.utils';
import { timeAt, timeColumn, valueAt, valueColumn } from './packed-columns.utils';
import { packSavedGraph, SavedGraph, SavedLine, unpackSavedGraph } from './saved-graph-file.utils';

const line = (times: number[], values: number[]): SavedLine => ({
  times: timeColumn(Float64Array.from(times)),
  values: valueColumn(Float64Array.from(values))
});

const graphOf = (...lines: SavedLine[]): SavedGraph => ({
  name: 'Endurance, lap 3',
  source: 'Run #12',
  savedAt: 1766620800000,
  series: [{ topic: 'BMS/Pack/Voltage', unit: 'V', lines }]
});

const START = 1766620000000;
/** 20 s of a noisy signal with one decimal, its times about 10 ms apart. */
function noisyLine(run = 1): SavedLine {
  const [{ times, values }] = syntheticRun(run, 20_000);
  return { times: timeColumn(times), values: valueColumn(values) };
}

const pointsOf = ({ times, values }: SavedLine) => Array.from(times.raw, (_, i) => [timeAt(times, i), valueAt(values, i)]);

/** Packs and unpacks a graph, checking it comes back the same. */
async function roundTrip(graph: SavedGraph): Promise<SavedGraph> {
  const read = await unpackSavedGraph(await packSavedGraph(graph));
  expect(read).toEqual(graph);
  return read;
}

describe('saved graph file', () => {
  it('gives back the name, source, save time, topics and units', async () => {
    await roundTrip({
      ...graphOf(line([START], [401.3])),
      series: [
        { topic: 'BMS/Pack/Voltage', unit: 'V', lines: [line([START], [401.3])] },
        { topic: 'BMS/Status/Temp_Average', unit: '°C', lines: [line([START + 4], [31.5]), line([START + 4], [-2])] }
      ]
    });
  });

  it.each([
    ['2-byte whole numbers', [401.3, 401.4, -401.3, 0]],
    ['whole numbers jumping across all 4 bytes', [2 ** 31 - 1, -(2 ** 31 - 1), 2 ** 31 - 1, 0]],
    ['4-byte floats', [1.2345678, -9.8765432e-5, 3.3333333e7, -0]],
    ['doubles', [Math.PI, 1e300, -5e-324, NaN, Infinity]],
    ['no points', []]
  ])('gives back every point of a line held as %s', async (_, values) => {
    const saved = line(
      values.map((_, i) => START + i * 10),
      values
    );
    const read = await roundTrip(graphOf(saved));

    // toEqual reads the columns' raw numbers; these are the times and values themselves
    expect(pointsOf(read.series[0].lines[0])).toEqual(values.map((value, i) => [START + i * 10, value]));
  });

  it.each([
    ['out of order, as saved', [START + 20, START, START + 10]],
    ['weeks apart', [0, START]],
    ['fractions of a millisecond', [START + 0.25, START + 0.5]]
  ])('gives back times that are %s', async (_, times) => {
    const read = await roundTrip(
      graphOf(
        line(
          times,
          times.map((_, i) => i)
        )
      )
    );

    expect(pointsOf(read.series[0].lines[0])).toEqual(times.map((time, i) => [time, i]));
  });

  it('is a tenth of the JSON for a noisy signal', async () => {
    const saved = noisyLine();

    const file = await packSavedGraph(graphOf(saved));
    expect(file.byteLength).toBeLessThan(JSON.stringify(pointsOf(saved)).length / 10);
  });

  it('stores and holds the times once when lines share them, as the values of one message do', async () => {
    const [one, other] = [noisyLine(1), noisyLine(2)];
    const sharing = { ...other, times: { ...one.times, raw: one.times.raw.slice() } };

    const [first, second] = (await roundTrip(graphOf(one, sharing))).series[0].lines;
    expect(second.times.raw).toBe(first.times.raw);

    const { byteLength: once } = await packSavedGraph(graphOf(one, sharing));
    const { byteLength: twice } = await packSavedGraph(graphOf(one, other));
    expect(once).toBeLessThan(0.85 * twice);
  });

  describe('a file it cannot read', () => {
    const saved = graphOf(noisyLine());
    const packed = packSavedGraph(saved);
    const reading = async (change: (file: Uint8Array) => Uint8Array) => unpackSavedGraph(change((await packed).slice()));

    it('says when it is not a saved graph', async () => {
      await expect(unpackSavedGraph(new TextEncoder().encode('time,Voltage\n1,2'))).rejects.toThrow('Not a saved graph');
      await expect(unpackSavedGraph(new Uint8Array())).rejects.toThrow('Not a saved graph');
    });

    it('says when a later Argos saved it', async () => {
      const later = reading((file) => {
        new DataView(file.buffer).setUint32(4, 2, true);
        return file;
      });

      await expect(later).rejects.toThrow('newer version of Argos');
    });

    it('says it is damaged when a byte past the version changed, rather than show wrong points', async () => {
      const { byteLength } = await packed;
      // Bytes 4 to 9 of each gzip stream are its time and system, which no reader checks and no point depends on
      for (let at = 8; at < byteLength; at += 7) {
        const read = await reading((file) => {
          file[at] ^= 0x10;
          return file;
        }).catch((error: Error) => error);

        if (read instanceof Error) expect(read.message).toContain('damaged');
        else expect(read).toEqual(saved);
      }
    });

    it('says it is damaged when it was cut short or has bytes left over', async () => {
      await expect(reading((file) => file.slice(0, -1))).rejects.toThrow('damaged');
      await expect(reading((file) => file.slice(0, 40))).rejects.toThrow('damaged');
      await expect(reading((file) => Uint8Array.from([...file, 0]))).rejects.toThrow('damaged');
    });
  });
});
