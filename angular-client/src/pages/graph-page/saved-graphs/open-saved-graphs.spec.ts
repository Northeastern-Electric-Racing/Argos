import { SERIES_COLORS } from '../graph/graph-chart.utils';
import { createOpenSavedGraphs } from './open-saved-graphs';
import { timeAt, timeColumn, valueAt, valueColumn } from './packed-columns.utils';
import { SavedGraph, SavedLine } from './saved-graph-file.utils';

const line = (points: [number, number][]): SavedLine => ({
  times: timeColumn(Float64Array.from(points, ([time]) => time)),
  values: valueColumn(Float64Array.from(points, ([, value]) => value))
});

/** A saved Run with a line per topic, its points at `start` and `start + length`. */
const run = (name: string, start: number, length: number, topics = ['Voltage']): SavedGraph => ({
  name,
  source: name,
  savedAt: 0,
  series: topics.map((topic) => ({
    topic,
    unit: '',
    lines: [
      line([
        [start, 1.5],
        [start + length, 2.5]
      ])
    ]
  }))
});

describe('open saved graphs', () => {
  const drawnTimes = (saved: ReturnType<typeof createOpenSavedGraphs>) =>
    saved.series().map(({ times }) => Array.from(times.raw, (_, i) => timeAt(times, i)));

  it('draws nothing, and leaves the x window alone, with none open', () => {
    const saved = createOpenSavedGraphs();

    expect(saved.series()).toEqual([]);
    expect(saved.xWindow()).toBeUndefined();
  });

  it('draws a graph at its own times, its points as saved', () => {
    const saved = createOpenSavedGraphs();
    saved.add([{ graph: run('Run 1', 5_000, 1_000), bytes: 10 }]);

    expect(drawnTimes(saved)).toEqual([[5_000, 6_000]]);
    expect(saved.series()[0].key).toBe('Voltage 0');
    expect(valueAt(saved.series()[0].values, 1)).toBe(2.5);
    expect(saved.xWindow()).toEqual({ min: 5_000, max: 6_000 });
  });

  it("lines up later graphs' starts with the first's, without changing their saved times", () => {
    const saved = createOpenSavedGraphs();
    const second = run('Run 2', 90_000, 3_000);
    saved.add([
      { graph: run('Run 1', 5_000, 1_000), bytes: 10 },
      { graph: second, bytes: 10 }
    ]);

    expect(drawnTimes(saved)).toEqual([
      [5_000, 6_000],
      [5_000, 8_000]
    ]);
    expect(saved.xWindow()).toEqual({ min: 5_000, max: 8_000 });
    expect(timeAt(second.series[0].lines[0].times, 0)).toBe(90_000);
    // The moved line shares the saved one's times rather than copying them
    expect(saved.series()[1].times.raw).toBe(second.series[0].lines[0].times.raw);
  });

  it("lines a graph's topics up together, by whichever starts first", () => {
    const saved = createOpenSavedGraphs();
    const graph = run('Run 1', 5_000, 1_000, ['Voltage', 'Current']);
    graph.series[1].lines = [line([[5_400, 1]])];
    saved.add([{ graph, bytes: 10 }]);
    saved.startAt.set(0);
    saved.showTopics(['Voltage', 'Current']);

    expect(drawnTimes(saved)).toEqual([[0, 1_000], [400]]);
  });

  it('lines up with the graph under them, or shows every graph at its own time', () => {
    const saved = createOpenSavedGraphs();
    saved.add([
      { graph: run('Run 1', 5_000, 1_000), bytes: 10 },
      { graph: run('Run 2', 90_000, 3_000), bytes: 10 }
    ]);

    saved.startAt.set(200_000);
    expect(drawnTimes(saved)).toEqual([
      [200_000, 201_000],
      [200_000, 203_000]
    ]);

    saved.atOwnTimes.set(true);
    expect(drawnTimes(saved)).toEqual([
      [5_000, 6_000],
      [90_000, 93_000]
    ]);
    expect(saved.xWindow()).toEqual({ min: 5_000, max: 93_000 });
  });

  it('draws a graph saved out of time order in order, its points otherwise the same', () => {
    const saved = createOpenSavedGraphs();
    const graph = run('Run 1', 0, 0);
    graph.series[0].lines = [
      line([
        [3_000, 0.33333334],
        [1_000, 1.1],
        [3_000, 0.12345678],
        [2_000, 2.2]
      ])
    ];
    saved.add([{ graph, bytes: 10 }]);

    const [{ times, values }] = saved.series();
    expect(Array.from(times.raw, (_, i) => [timeAt(times, i), valueAt(values, i)])).toEqual([
      [1_000, 1.1],
      [2_000, 2.2],
      [3_000, 0.33333334],
      [3_000, 0.12345678]
    ]);
  });

  describe('topics', () => {
    const twoRuns = () => {
      const saved = createOpenSavedGraphs();
      const topics = ['Voltage', 'Current'];
      saved.add([
        { graph: run('Run 1', 0, 10, topics), bytes: 10 },
        { graph: run('Run 2', 0, 10, topics), bytes: 10 }
      ]);
      return saved;
    };
    const drawn = (saved: ReturnType<typeof createOpenSavedGraphs>) => saved.series().map(({ key }) => key);

    it('starts with the first topic, each Run in its own color', () => {
      const saved = twoRuns();

      expect(saved.topics()).toEqual(['Voltage', 'Current']);
      expect(drawn(saved)).toEqual(['Voltage 0', 'Voltage 0']);
      const colors = saved.series().map(({ color }) => color);
      expect(colors).toEqual(saved.graphs().map(({ color }) => color));
      expect(new Set(colors).size).toBe(2);
      // Blue is the first live line's
      expect(colors).not.toContain(SERIES_COLORS[0]);
    });

    it('starts with the topics on the graph instead, when a saved graph has any of them', () => {
      const saved = createOpenSavedGraphs();
      saved.add([{ graph: run('Run 1', 0, 10, ['Voltage', 'Current', 'Speed']), bytes: 10 }], ['Speed', 'Current', 'Other']);

      expect(drawn(saved)).toEqual(['Current 0', 'Speed 0']);
    });

    it("draws several topics in their own colors, as the graph's lines are", () => {
      const saved = twoRuns();
      saved.toggleTopic('Current');

      expect(drawn(saved)).toEqual(['Voltage 0', 'Current 0', 'Voltage 0', 'Current 0']);
      expect(saved.series().every(({ color }) => color === undefined)).toBe(true);
      expect(saved.coloredByGraph()).toBe(false);

      saved.toggleTopic('Voltage');
      expect(drawn(saved)).toEqual(['Current 0', 'Current 0']);
      expect(saved.coloredByGraph()).toBe(true);
    });

    it('keeps the topics shown as more graphs open, and starts over once all are closed', () => {
      const saved = twoRuns();
      saved.showTopics(['Current']);
      saved.add([{ graph: run('Run 3', 0, 10, ['Speed', 'Current']), bytes: 10 }]);

      expect(saved.topics()).toEqual(['Voltage', 'Current', 'Speed']);
      expect(drawn(saved)).toEqual(['Current 0', 'Current 0', 'Current 0']);

      saved.graphs().forEach(({ id }) => saved.close(id));
      saved.add([{ graph: run('Run 1', 0, 10, ['Voltage']), bytes: 10 }]);
      expect(drawn(saved)).toEqual(['Voltage 0']);
    });

    it('shows a graph that has none of the topics shown, by its first', () => {
      const saved = twoRuns();
      saved.add([{ graph: run('Run 3', 0, 10, ['Speed']), bytes: 10 }]);

      expect(drawn(saved)).toEqual(['Voltage 0', 'Voltage 0', 'Speed 0']);
    });
  });

  describe('graphs', () => {
    it('hides and shows one, keeping its color and the x window', () => {
      const saved = createOpenSavedGraphs();
      saved.add([
        { graph: run('Run 1', 0, 1_000), bytes: 10 },
        { graph: run('Run 2', 0, 3_000), bytes: 10 }
      ]);
      const [, second] = saved.graphs();

      saved.toggle(second.id);
      expect(saved.series().length).toBe(1);
      expect(saved.xWindow()).toEqual({ min: 0, max: 3_000 });

      saved.toggle(second.id);
      expect(saved.series()[1].color).toBe(second.color);
    });

    it('closes one, giving its color to the next opened', () => {
      const saved = createOpenSavedGraphs();
      saved.add([
        { graph: run('Run 1', 0, 1_000), bytes: 10 },
        { graph: run('Run 2', 0, 3_000), bytes: 10 }
      ]);
      const [first] = saved.graphs();

      saved.close(first.id);
      expect(saved.graphs().map(({ name }) => name)).toEqual(['Run 2']);
      saved.add([{ graph: run('Run 3', 0, 1_000), bytes: 10 }]);
      expect(saved.graphs()[1].color).toBe(first.color);
    });

    it('counts the points and bytes open', () => {
      const saved = createOpenSavedGraphs();
      saved.add([
        { graph: run('Run 1', 0, 1_000, ['Voltage', 'Current']), bytes: 1_000 },
        { graph: run('Run 2', 0, 3_000), bytes: 500 }
      ]);

      expect(saved.graphs().map(({ points, bytes }) => [points, bytes])).toEqual([
        [4, 1_000],
        [2, 500]
      ]);
    });

    it('keeps a graph with no points from moving the others', () => {
      const saved = createOpenSavedGraphs();
      const empty = run('Empty', 0, 0);
      empty.series[0].lines = [line([])];
      saved.add([
        { graph: empty, bytes: 10 },
        { graph: run('Run 2', 7_000, 1_000), bytes: 10 }
      ]);

      expect(saved.xWindow()).toEqual({ min: 7_000, max: 8_000 });
    });
  });
});
