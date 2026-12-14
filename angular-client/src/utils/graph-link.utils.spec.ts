import {
  buildGraphLink,
  decodeGraphSnapshot,
  downsample,
  encodeGraphSnapshot,
  encodeGraphSnapshotToFit,
  GraphSnapshot,
  loadSavedGraphs,
  readGraphFragment,
  saveGraph
} from './graph-link.utils';

const snapshot: GraphSnapshot = {
  title: 'Run #12',
  savedAt: 1765700000000,
  series: [
    {
      label: 'DTI/RPM/ERPM 0',
      points: [
        { x: 1765700000000, y: 0 },
        { x: 1765700000025, y: 1520.5 },
        { x: 1765700000050, y: -3.1234 }
      ]
    },
    { label: 'BMS/Pack/SoC 0', points: [{ x: 1765700000700, y: 87.2 }] }
  ]
};

describe('graph link utils', () => {
  afterEach(() => localStorage.clear());

  it('round-trips a snapshot through its encoding', async () => {
    const encoded = await encodeGraphSnapshot(snapshot);

    expect(await decodeGraphSnapshot(encoded)).toEqual(snapshot);
  });

  it('encodes to characters that need no escaping in a URL fragment', async () => {
    const encoded = await encodeGraphSnapshot(snapshot);

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('rejects a payload that is not a snapshot', async () => {
    await expect(decodeGraphSnapshot('not-a-graph')).rejects.toThrow();
  });

  it('puts the payload in the fragment, where the server never sees it', () => {
    const link = buildGraphLink('https://argos.example/graph?topics=a', 'abc');

    expect(link).toBe('https://argos.example/graph#graph=abc');
    expect(readGraphFragment(new URL(link).hash)).toBe('abc');
    expect(readGraphFragment('#other=1')).toBeUndefined();
  });

  it('downsamples a series to at most the given points, keeping its ends and extremes', () => {
    const points = Array.from({ length: 1000 }, (_, i) => ({ x: i, y: i === 500 ? 99 : i === 600 ? -99 : 0 }));

    const kept = downsample(points, 100);

    expect(kept.length).toBeLessThanOrEqual(100);
    expect(kept[0]).toEqual(points[0]);
    expect(kept.at(-1)).toEqual(points.at(-1));
    expect(kept).toContainEqual({ x: 500, y: 99 });
    expect(kept).toContainEqual({ x: 600, y: -99 });
    expect(kept.map((p) => p.x)).toEqual([...kept.map((p) => p.x)].sort((a, b) => a - b));
  });

  it('keeps full resolution when the link fits, and downsamples when it does not', async () => {
    const big: GraphSnapshot = {
      ...snapshot,
      series: [{ label: 'noise 0', points: Array.from({ length: 5000 }, (_, i) => ({ x: i * 25, y: Math.sin(i) * i })) }]
    };

    const fits = await encodeGraphSnapshotToFit(snapshot, 10_000);
    const squeezed = await encodeGraphSnapshotToFit(big, 10_000);

    expect(fits.maxPointsPerSeries).toBeUndefined();
    expect(fits.encoded.length).toBeLessThanOrEqual(10_000);
    expect(squeezed.maxPointsPerSeries).toBeDefined();
    expect(squeezed.encoded.length).toBeLessThanOrEqual(10_000);
    const decoded = await decodeGraphSnapshot(squeezed.encoded);
    expect(decoded.series[0].points.length).toBeLessThanOrEqual(squeezed.maxPointsPerSeries!);
  });

  it('keeps opened graphs in local storage, still compressed', () => {
    saveGraph(snapshot, 'abc');
    saveGraph({ ...snapshot, title: 'Run #13' }, 'def');

    expect(loadSavedGraphs()).toEqual([
      { title: 'Run #12', savedAt: snapshot.savedAt, encoded: 'abc' },
      { title: 'Run #13', savedAt: snapshot.savedAt, encoded: 'def' }
    ]);
  });

  it('does not store the same graph twice', () => {
    saveGraph(snapshot, 'abc');
    saveGraph(snapshot, 'abc');

    expect(loadSavedGraphs()).toHaveLength(1);
  });
});
