import { writeGraphFile } from './graph-file.utils';
import { blobSource, openGraphFile } from './graph-reader';
import { overlayLayers, overlayWindow } from './overlay.utils';
import { OpenGraph } from './saved-graphs.service';

/** An open graph of two topics, sampled every second from `start` for `seconds`. */
async function openRun(id: number, start: number, seconds: number): Promise<OpenGraph> {
  const times = Float64Array.from({ length: seconds + 1 }, (_, i) => start + i * 1_000);
  const line = (topic: string) => ({ topic, unit: '', index: 0, times, values: times.map((_, i) => id * 100 + i) });
  const file = await writeGraphFile({ name: `Run ${id}`, savedAt: 0, source: '' }, [line('Speed'), line('Volts')]);
  return { id, name: `Run ${id}`, color: `#00000${id}`, hidden: false, reader: await openGraphFile(blobSource(file)) };
}

const DAY_MS = 86_400_000;

describe('overlaying saved graphs', () => {
  let open: OpenGraph[];

  beforeEach(async () => {
    open = [await openRun(1, 1_000_000, 60), await openRun(2, 1_000_000 + DAY_MS, 90)];
  });

  it("spans the longest graph, from the first one's start or a given time, hidden or not", () => {
    expect(overlayWindow(open)).toEqual({ min: 1_000_000, max: 1_090_000 });
    expect(overlayWindow(open, 5_000)).toEqual({ min: 5_000, max: 95_000 });
    expect(overlayWindow([open[0], { ...open[1], hidden: true }])).toEqual({ min: 1_000_000, max: 1_090_000 });
    expect(overlayWindow([])).toBeUndefined();
  });

  it('lines the starts up by drawing each graph later or earlier, not by changing its times', () => {
    const [first, second] = overlayLayers(open, { at: 5_000 }).map((layer) =>
      layer.series({ min: 5_000, max: 15_000, width: 100 })
    );

    expect(first[0].times[0] + first[0].shiftMs!).toBe(5_000);
    expect(second[0].times[0] + second[0].shiftMs!).toBe(5_000);
    expect(second[0].times[0]).toBe(1_000_000 + DAY_MS);
  });

  it("keys lines like the live ones, and tells each graph's apart", () => {
    const series = overlayLayers(open).flatMap((layer) => layer.series({ min: 1_000_000, max: 1_010_000, width: 100 }));

    expect(series.map(({ key }) => key)).toEqual(['Speed 0', 'Volts 0', 'Speed 0', 'Volts 0']);
    expect(new Set(series.map(({ id }) => id)).size).toBe(4);
  });

  it("takes the topics' colors for a graph on its own, and a color each for several or over other data", () => {
    const colors = (graphs: OpenGraph[], at?: number) =>
      overlayLayers(graphs, { at }).map((layer) => layer.series({ min: 0, max: 2 * DAY_MS, width: 100 })[0].color);

    expect(colors([open[0]])).toEqual([undefined]);
    expect(colors(open)).toEqual(['#000001', '#000002']);
    expect(colors([open[0]], 5_000)).toEqual(['#000001']);
  });

  it('draws only the topics wanted, and no hidden graph', () => {
    const layers = overlayLayers([open[0], { ...open[1], hidden: true }], { wanted: (topic) => topic === 'Volts' });

    expect(layers.map(({ keys }) => keys)).toEqual([['Volts 0']]);
    expect(layers[0].series({ min: 1_000_000, max: 1_010_000, width: 100 }).map(({ key }) => key)).toEqual(['Volts 0']);
  });

  it('gives the same lines until the view or their detail changes, so live frames leave them alone', () => {
    const [layer] = overlayLayers(open);
    const view = { min: 1_000_000, max: 1_010_000, width: 100 };

    expect(layer.series(view)).toBe(layer.series({ ...view }));
    expect(layer.series({ ...view, max: 1_020_000 })).not.toBe(layer.series(view));
  });
});
