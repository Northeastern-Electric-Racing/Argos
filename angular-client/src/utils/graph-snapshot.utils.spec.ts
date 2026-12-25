import {
  buildGraphLink,
  decodeGraphSnapshot,
  downsample,
  encodeGraphSnapshot,
  encodeGraphSnapshotToFit,
  fromWire,
  GraphSnapshot,
  readGraphFragment,
  snapshotToGraphInfo,
  toWire
} from './graph-snapshot.utils';

const snapshot: GraphSnapshot = {
  title: 'Run #12',
  savedAt: 1765700000000,
  series: [
    {
      topic: 'DTI/RPM/ERPM',
      index: 0,
      points: [
        { x: 1765700000000, y: 0 },
        { x: 1765700000025, y: 1520.5 },
        { x: 1765700000050, y: -3.1234 }
      ]
    },
    { topic: 'BMS/Pack/SoC', index: 0, points: [{ x: 1765700000700, y: 87.2 }] }
  ]
};

/** Deflates any JSON into a link payload, as encodeGraphSnapshot does, to forge links of the wrong shape. */
async function encodeJson(value: unknown): Promise<string> {
  const stream = new Response(JSON.stringify(value)).body!.pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('graph snapshot utils', () => {
  it('round-trips a snapshot through its encoding', async () => {
    const encoded = await encodeGraphSnapshot(snapshot);

    expect(await decodeGraphSnapshot(encoded)).toEqual(snapshot);
  });

  it('leaves out points that are not numbers, which would make the saved graph unreadable', () => {
    const points = [
      { x: 0, y: 1 },
      { x: 25, y: NaN },
      { x: 50, y: 2 }
    ];

    const saved = JSON.stringify(toWire({ ...snapshot, series: [{ topic: 'V', index: 0, points }] }));

    expect(fromWire(JSON.parse(saved)).series[0].points).toEqual([points[0], points[2]]);
  });

  it('encodes to characters that need no escaping in a URL fragment', async () => {
    const encoded = await encodeGraphSnapshot(snapshot);

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('rejects a payload that does not decompress', async () => {
    await expect(decodeGraphSnapshot('not-a-graph')).rejects.toThrow();
  });

  it('rejects a payload that decompresses to JSON that is not a snapshot', async () => {
    const line = ['BMS/Pack/SoC', 0, 0, [25], [1, 2]];
    const wrong = [
      { v: 2, title: '', savedAt: 0, series: [] },
      { v: 1, title: '', savedAt: 0, series: 'none' },
      { v: 1, title: 7, savedAt: 0, series: [] },
      { v: 1, title: '', savedAt: 0, series: [['BMS/Pack/SoC', 0, 0, [25], ['high']]] },
      // One delta fewer than values, or the times don't line up
      { v: 1, title: '', savedAt: 0, series: [['BMS/Pack/SoC', 0, 0, [], [1, 2]]] },
      // A line index far past any DataType's values would make a huge sparse array
      { v: 1, title: '', savedAt: 0, series: [['BMS/Pack/SoC', 1e9, 0, [25], [1, 2]]] },
      ['not', 'an', 'object']
    ];

    expect(await decodeGraphSnapshot(await encodeJson({ v: 1, title: '', savedAt: 0, series: [line] }))).toBeDefined();
    for (const value of wrong) {
      await expect(decodeGraphSnapshot(await encodeJson(value)), JSON.stringify(value)).rejects.toThrow(
        'Not an Argos graph'
      );
    }
  });

  it('puts the payload in the fragment, where the server never sees it', () => {
    const link = buildGraphLink('https://argos.example/graph?topics=a', 'abc');

    expect(link).toBe('https://argos.example/graph#graph=abc');
    expect(readGraphFragment(new URL(link).hash)).toBe('abc');
    expect(readGraphFragment('graph=abc')).toBe('abc');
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
      series: [
        { topic: 'noise', index: 0, points: Array.from({ length: 5000 }, (_, i) => ({ x: i * 25, y: Math.sin(i) * i })) }
      ]
    };

    const fits = await encodeGraphSnapshotToFit(snapshot, 10_000);
    const squeezed = await encodeGraphSnapshotToFit(big, 10_000);

    expect(fits.maxPointsPerSeries).toBeUndefined();
    expect(fits.encoded.length).toBeLessThanOrEqual(10_000);
    expect(squeezed.maxPointsPerSeries).toBeDefined();
    expect(squeezed.encoded.length).toBeLessThanOrEqual(10_000);
    // Close to the most that fits, not a cap halved past it
    expect(squeezed.maxPointsPerSeries).toBeGreaterThan(5000 * (10_000 / (await encodeGraphSnapshot(big)).length) * 0.5);
    const decoded = await decodeGraphSnapshot(squeezed.encoded);
    expect(decoded.series[0].points.length).toBeLessThanOrEqual(squeezed.maxPointsPerSeries!);
  });

  it('refuses, rather than return a link over the limit, when even a few points per line do not fit', async () => {
    const many: GraphSnapshot = {
      ...snapshot,
      series: Array.from({ length: 200 }, (_, i) => ({
        topic: `topic/${i}`,
        index: 0,
        points: Array.from({ length: 100 }, (_, j) => ({ x: j * 25, y: Math.sin(i * j) * j }))
      }))
    };

    await expect(encodeGraphSnapshotToFit(many, 1_000)).rejects.toThrow();
  });

  describe('snapshotToGraphInfo', () => {
    it("groups the lines by topic, each at its value's index", () => {
      const graph = snapshotToGraphInfo({
        ...snapshot,
        series: [
          { topic: 'VCU/IMU/Accel', index: 0, points: [{ x: 0, y: 0.1 }] },
          { topic: 'BMS/Pack/SoC', index: 0, points: [{ x: 700, y: 87 }] },
          { topic: 'VCU/IMU/Accel', index: 1, points: [{ x: 0, y: -0.2 }] }
        ]
      });

      expect(graph).toEqual([
        { label: 'VCU/IMU/Accel', data: [[{ x: 0, y: 0.1 }], [{ x: 0, y: -0.2 }]] },
        { label: 'BMS/Pack/SoC', data: [[{ x: 700, y: 87 }]] }
      ]);
    });

    it('leaves a gap for a line that was hidden, so the next keeps its index', () => {
      const [graph] = snapshotToGraphInfo({
        ...snapshot,
        series: [{ topic: 'VCU/IMU/Accel', index: 1, points: [{ x: 0, y: -0.2 }] }]
      });

      expect(graph.data).toHaveLength(2);
      expect(0 in graph.data).toBe(false);
      expect(graph.data[1]).toEqual([{ x: 0, y: -0.2 }]);
    });

    it('keeps a topic name that has spaces whole', () => {
      const [graph] = snapshotToGraphInfo({
        ...snapshot,
        series: [{ topic: 'Lap 2 speed', index: 0, points: [{ x: 0, y: 1 }] }]
      });

      expect(graph.label).toBe('Lap 2 speed');
    });
  });
});
