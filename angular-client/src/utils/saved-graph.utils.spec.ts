import {
  decodeGraph,
  downsample,
  embedInPng,
  encodeGraph,
  encodeGraphToFit,
  fromSavedJson,
  graphLink,
  readGraphFile,
  readGraphFragment,
  SavedGraph,
  toGraphInfo,
  toSavedJson
} from './saved-graph.utils';

const graph: SavedGraph = {
  title: 'Run #12',
  savedAt: 1765700000000,
  multipleYAxes: true,
  yMin: 0,
  yMax: null,
  lines: [
    {
      topic: 'DTI/RPM/ERPM',
      index: 0,
      points: [
        { x: 1765700000000, y: 0 },
        { x: 1765700000025, y: 1520.5 },
        { x: 1765700000050, y: -3.1234 }
      ]
    },
    { topic: 'IMU/Accel', index: 2, points: [{ x: 1765700000700, y: 9.8 }] }
  ]
};

const long = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i * 10, y: Math.round(Math.sin(i) * 1e4) / 1e4 }));

/** A 1x1 PNG. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
  (char) => char.charCodeAt(0)
);

describe('saved graph utils', () => {
  it('reads back what each carrier holds: JSON, a link and a PNG', async () => {
    const encoded = await encodeGraph(graph);
    const json = JSON.stringify(toSavedJson(graph));
    const link = new URL(graphLink('https://argos.example/faults/fault-graph?topics=a', encoded));
    const png = new Blob([embedInPng(PNG, encoded)]);

    expect(fromSavedJson(JSON.parse(json))).toEqual(graph);
    expect(link.href.split('#')[0]).toBe('https://argos.example/graph');
    expect(await decodeGraph(readGraphFragment(link.hash.slice(1))!)).toEqual(graph);
    expect(await readGraphFile(new Blob([json]))).toEqual(graph);
    expect(await readGraphFile(png)).toEqual(graph);
  });

  it('leaves out points that are not numbers, which JSON cannot hold', () => {
    const points = [
      { x: 1, y: NaN },
      { x: 2, y: 5 }
    ];
    const saved = toSavedJson({ ...graph, lines: [{ topic: 'A', index: 0, points }] });
    expect(fromSavedJson(JSON.parse(JSON.stringify(saved))).lines[0].points).toEqual([{ x: 2, y: 5 }]);
  });

  it('rejects anything that is not a saved graph', async () => {
    const saved = toSavedJson(graph);
    const wrong = [
      null,
      'text',
      { ...saved, v: 2 },
      { ...saved, title: 7 },
      { ...saved, lines: 'none' },
      { ...saved, lines: [['A', 0, 0, [25], ['high']]] },
      { ...saved, lines: [['A', 0, 0, [], [1, 2]]] },
      // An index far past any DataType's values would make a huge sparse array
      { ...saved, lines: [['A', 1e9, 0, [], [1]]] }
    ];
    for (const value of wrong) expect(() => fromSavedJson(value), JSON.stringify(value)).toThrow('Not a saved Argos graph');

    await expect(decodeGraph('not-a-graph')).rejects.toThrow();
    await expect(readGraphFile(new Blob(['time,A\r\n']))).rejects.toThrow('Not a saved Argos graph');
    await expect(readGraphFile(new Blob([PNG]))).rejects.toThrow('This picture holds no graph');
  });

  it('knows a graph link from any other fragment', () => {
    expect(readGraphFragment('graph=abc')).toBe('abc');
    expect(readGraphFragment('section')).toBeUndefined();
    expect(readGraphFragment(null)).toBeUndefined();
  });

  it('cuts a graph down, keeping its spikes, only when it is too long for a link', async () => {
    const points = long(5000);
    points[2500].y = 99;
    const big = { ...graph, lines: [{ topic: 'A', index: 0, points }] };

    expect(await encodeGraphToFit(graph, 4000)).toEqual({ encoded: await encodeGraph(graph), cutTo: undefined });
    const { encoded, cutTo } = await encodeGraphToFit(big, 4000);
    expect(encoded.length).toBeLessThanOrEqual(4000);
    const [line] = (await decodeGraph(encoded)).lines;
    expect(line.points.length).toBeLessThanOrEqual(cutTo!);
    expect(line.points.some(({ y }) => y === 99)).toBe(true);
    await expect(encodeGraphToFit(big, 20)).rejects.toThrow('Too many lines');
  });

  it('downsamples to the cap, keeping the ends and the order', () => {
    const points = long(1000);
    const kept = downsample(points, 100);
    expect(kept.length).toBeLessThanOrEqual(100);
    expect([kept[0], kept.at(-1)]).toEqual([points[0], points.at(-1)]);
    expect(kept.map(({ x }) => x)).toEqual(kept.map(({ x }) => x).sort((a, b) => a - b));
    expect(downsample(points, 1000)).toBe(points);
  });

  it('groups the lines by topic, each at its index', () => {
    expect(toGraphInfo(graph)).toEqual([
      { label: 'DTI/RPM/ERPM', data: [graph.lines[0].points] },
      // eslint-disable-next-line no-sparse-arrays -- values 0 and 1 were hidden when saved
      { label: 'IMU/Accel', data: [, , graph.lines[1].points] }
    ]);
  });
});
