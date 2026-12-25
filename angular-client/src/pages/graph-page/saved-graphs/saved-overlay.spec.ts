import { SavedView } from 'src/pages/graph-page/graph/saved-chart.utils';
import { createSavedOverlay } from './saved-overlay';
import { fakeServer, savedGraph, SavedGraphWithPoints } from './saved-view.testing';
import { Points } from './saved-view.utils';

const MONDAY = Date.UTC(2026, 11, 14, 15);
const TUESDAY = MONDAY + 24 * 60 * 60 * 1000 + 12_345;
const MINUTE = 60_000;

/** 100 Hz noise over `ms`, from 0. */
function noisy(ms: number, base = 0): Points {
  const count = ms / 10;
  const values = Float64Array.from({ length: count }, (_, i) => base + Math.sin(i * 12.9898) * 10);
  return { times: Float64Array.from({ length: count }, (_, i) => i * 10), values };
}

describe('createSavedOverlay', () => {
  const before = savedGraph(1, MONDAY, { Speed: noisy(20 * MINUTE), Temp: noisy(20 * MINUTE, 60) });
  const after = savedGraph(2, TUESDAY, { Speed: noisy(10 * MINUTE, 5) });

  function setUp(graphs: SavedGraphWithPoints[] = [before, after]) {
    const server = fakeServer(graphs);
    const fetchView = vi.fn(server.fetchView);
    const onGone = vi.fn();
    const overlay = createSavedOverlay({ fetchView, onGone });
    graphs.forEach(({ graph }) => overlay.open(graph));
    onTestFinished(overlay.destroy);
    /** Waits until nothing the plot could show is still to come. */
    const settle = () => vi.waitFor(() => expect(overlay.loading()).toBe(false), { interval: 5 });
    /** Shows `from`..`to` past the graphs' start across a 1,000 px plot. */
    const look = async (from: number, to: number, width = 1000) => {
      const { origin } = overlay.xWindow()!;
      const view: SavedView = { min: origin + from, max: origin + to, width };
      overlay.look(view);
      await settle();
      return view;
    };
    /** What the saved chart would draw of a line for a view. */
    const drawn = (id: number, { min, max, width }: SavedView) => {
      const line = overlay.lines().find((each) => each.id === String(id))!;
      return line.points({ min: min - line.shiftMs, max: max - line.shiftMs, width });
    };
    return { ...server, fetchView, onGone, overlay, look, settle, drawn };
  }

  it('opens every graph in one request, holding a few points per pixel column of each line', async () => {
    const { overlay, look, asked } = setUp();

    await look(0, 20 * MINUTE);

    expect(asked.length).toBe(1);
    expect(asked[0].windows.flatMap(({ lineIds }) => lineIds)).toEqual([100, 101, 200]);
    expect(asked[0].columns).toBe(1024);
    const { holding, saved } = overlay.detail();
    expect(saved).toBe(2 * 120_000 + 60_000);
    expect(holding).toBeLessThanOrEqual(3 * 4 * 1025);
    expect(overlay.detail().everyPoint).toBe(false);
  });

  it('lines graphs from different days up at the first one’s start, leaving their points’ times alone', async () => {
    const { overlay, look, drawn } = setUp();

    const view = await look(0, 20 * MINUTE);

    expect(overlay.xWindow()).toEqual({ origin: MONDAY, min: MONDAY, max: MONDAY + 20 * MINUTE - 10 });
    expect(overlay.lines().map(({ shiftMs }) => shiftMs)).toEqual([0, 0, MONDAY - TUESDAY]);
    expect(drawn(200, view)[0].x).toBe(TUESDAY);
  });

  it('draws every saved point, exactly, once zoomed in to where the plot can show them', async () => {
    const { overlay, look, drawn } = setUp();
    await look(0, 20 * MINUTE);

    const view = await look(5 * MINUTE, 5 * MINUTE + 1000);

    const { times, values } = after.points.get(200)!;
    const first = (5 * MINUTE) / 10;
    // One second, and the point either side of it
    const expected = Array.from({ length: 103 }, (_, i) => ({ x: times[first - 1 + i], y: values[first - 1 + i] }));
    expect(drawn(200, view)).toEqual(expected);
    expect(overlay.detail().everyPoint).toBe(true);
  });

  it('draws what it holds until the zoomed view’s detail arrives', async () => {
    const { overlay, look, settle, drawn } = setUp();
    await look(0, 20 * MINUTE);
    const view = { min: MONDAY + 60_000, max: MONDAY + 120_000, width: 1000 };

    overlay.look(view);

    expect(overlay.loading()).toBe(true);
    const coarse = drawn(100, view).length;
    expect(coarse).toBeGreaterThan(100);
    await settle();
    expect(overlay.loading()).toBe(false);
    expect(drawn(100, view).length).toBeGreaterThan(10 * coarse);
  });

  it('asks a few times a second while the view keeps moving, then for where it stops', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { overlay, asked } = setUp();
    const pan = async (frames: number) => {
      for (let i = 0; i < frames; i++) {
        overlay.look({ min: MONDAY + i * 1000, max: MONDAY + 4 * MINUTE + i * 1000, width: 1000 });
        await vi.advanceTimersByTimeAsync(16);
      }
    };

    await pan(60);
    expect(overlay.loading()).toBe(true);
    await vi.advanceTimersByTimeAsync(150);

    expect(overlay.loading()).toBe(false);
    // The overview and the first detail at once, then one for each 150 ms of the second it moved for
    expect(asked.length).toBeLessThanOrEqual(9);
    expect(asked.at(-1)!.windows[0].from).toBe(MONDAY + 59_000);
  });

  it('needs no request to pan or zoom within what a close view brought along', async () => {
    const { overlay, look, asked } = setUp();
    await look(0, 20 * MINUTE);
    await look(5 * MINUTE, 5 * MINUTE + 2000);
    const { length } = asked;

    await look(5 * MINUTE - 1500, 5 * MINUTE + 500);
    await look(5 * MINUTE + 500, 5 * MINUTE + 1500);

    expect(asked.length).toBe(length);
    expect(overlay.detail().everyPoint).toBe(true);
  });

  it('settles on a burst denser than the line’s average', async () => {
    // A point a second for 10 minutes, but 10,000 in one of those seconds
    const times = [
      ...Array.from({ length: 300 }, (_, i) => i * 1000),
      ...Array.from({ length: 10_000 }, (_, i) => 300_000 + i / 10),
      ...Array.from({ length: 300 }, (_, i) => 301_000 + i * 1000)
    ];
    const burst = savedGraph(3, MONDAY, { Shock: { times: Float64Array.from(times), values: Float64Array.from(times) } });
    const { look, drawn, asked } = setUp([burst]);
    await look(0, 600_000);

    const view = await look(300_000, 301_000);

    expect(drawn(300, view).length).toBeGreaterThan(1000);
    // Three windows first, on the average, then the one
    expect(asked.slice(1).map(({ windows: [{ from, to }] }) => to - from)).toEqual([3000, 1000]);
  });

  it('goes back to the whole graph without a request, letting the detail go', async () => {
    const { overlay, look, asked } = setUp();
    await look(0, 20 * MINUTE);
    const { holding } = overlay.detail();
    await look(5 * MINUTE, 6 * MINUTE);
    expect(overlay.detail().holding).toBeGreaterThan(holding);
    const { length } = asked;

    await look(0, 20 * MINUTE);

    expect(asked.length).toBe(length);
    expect(overlay.detail().holding).toBe(holding);
  });

  it('asks for no detail past a shorter graph’s end', async () => {
    const { look, asked } = setUp();
    await look(0, 20 * MINUTE);

    await look(15 * MINUTE, 16 * MINUTE);

    expect(asked[1].windows.flatMap(({ lineIds }) => lineIds)).toEqual([100, 101]);
  });

  it('fetches a hidden topic’s points only once it is shown', async () => {
    const { overlay, look, asked } = setUp();
    overlay.toggleTopic('Temp 0');
    await look(0, 20 * MINUTE);
    expect(asked[0].windows.flatMap(({ lineIds }) => lineIds)).toEqual([100, 200]);
    expect(overlay.lines().map(({ id }) => id)).toEqual(['100', '200']);

    overlay.toggleTopic('Temp 0');
    await look(0, 20 * MINUTE);

    expect(asked[1].windows.flatMap(({ lineIds }) => lineIds)).toEqual([101]);
  });

  it('hides and shows every topic at once', () => {
    const { overlay } = setUp();
    overlay.showTopics(false);
    expect(overlay.lines()).toEqual([]);
    expect(overlay.topics().map(({ shown }) => shown)).toEqual([false, false]);
    overlay.showTopics(true);
    expect(overlay.lines().length).toBe(3);
  });

  it('says why detail is missing, keeps what it holds, and asks again', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { overlay, fetchView, drawn } = setUp();
    const whole = { min: MONDAY, max: MONDAY + 20 * MINUTE, width: 1000 };
    overlay.look(whole);
    await vi.advanceTimersByTimeAsync(1000);
    fetchView.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const view = { min: MONDAY, max: MONDAY + MINUTE, width: 1000 };
    overlay.look(view);
    await vi.advanceTimersByTimeAsync(1);
    expect(overlay.problem()).toBe('No connection to the server');
    const coarse = drawn(100, view).length;
    expect(coarse).toBeGreaterThan(100);

    fetchView.mockResolvedValueOnce(new Response('Could not connect to db', { status: 500 }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(overlay.problem()).toBe('Could not connect to db');

    await vi.advanceTimersByTimeAsync(3000);
    expect(overlay.problem()).toBeUndefined();
    expect(drawn(100, view).length).toBeGreaterThan(10 * coarse);
  });

  it('closes a graph that is no longer on the server, and says so', async () => {
    const { overlay, points, onGone, look } = setUp();
    points.delete(200);

    await look(0, 20 * MINUTE);

    expect(overlay.graphs().map(({ graph }) => graph.id)).toEqual([1]);
    expect(onGone).toHaveBeenCalledExactlyOnceWith(after.graph);
  });

  it('holds nothing of a closed graph', async () => {
    const { overlay, look } = setUp();
    await look(0, 20 * MINUTE);

    overlay.close(1);
    await look(0, 10 * MINUTE);

    expect(overlay.detail().saved).toBe(60_000);
    expect(overlay.detail().holding).toBeLessThanOrEqual(4 * 1025);
    // Lined up at the start of the graph that is now first
    expect(overlay.xWindow()!.origin).toBe(TUESDAY);
    overlay.close(2);
    expect(overlay.xWindow()).toBeUndefined();
    expect(overlay.detail().holding).toBe(0);
  });

  it('lines graphs up at a given time, such as now for live data, and nudges one against the others', () => {
    const { overlay } = setUp();
    const now = TUESDAY + 5 * MINUTE;

    overlay.lineUpAt(now);
    overlay.nudge(2, 1500);

    expect(overlay.lines().map(({ shiftMs }) => shiftMs)).toEqual([now - MONDAY, now - MONDAY, now - TUESDAY + 1500]);
    expect(overlay.xWindow()).toEqual({ origin: now, min: now, max: now + 20 * MINUTE - 10 });
    overlay.nudge(2, -1500);
    expect(overlay.xWindow()!.min).toBe(now - 1500);
  });

  it('colors one graph by topic, live lines included, and several by graph, unless told otherwise', () => {
    const { overlay } = setUp([before]);
    expect(overlay.colorBy()).toBe('topic');
    const byTopic = overlay.lines().map(({ color }) => color);
    expect(new Set(byTopic).size).toBe(2);
    expect(overlay.lines().every(({ colorsLive }) => colorsLive)).toBe(true);

    overlay.open(after.graph);
    const byGraph = overlay.lines().map(({ color }) => color);
    expect(byGraph[0]).toBe(byGraph[1]);
    expect(byGraph[2]).not.toBe(byGraph[0]);
    expect(overlay.lines().some(({ colorsLive }) => colorsLive)).toBe(false);

    overlay.setColorBy('topic');
    expect(overlay.lines().map(({ color }) => color)).toEqual([...byTopic, byTopic[0]]);
  });

  it('keeps each graph’s color as others close, and opens a graph once', () => {
    const { overlay } = setUp();
    const [, { color }] = overlay.graphs();

    overlay.close(1);
    expect(overlay.graphs()[0].color).toBe(color);
    overlay.open(after.graph);
    expect(overlay.graphs().length).toBe(1);
    overlay.open(before.graph);
    expect(overlay.graphs()[1].color).not.toBe(color);
  });

  it('reads each line’s nearest saved point under the pointer, at its own time', async () => {
    const { overlay, look } = setUp();
    await look(5 * MINUTE, 5 * MINUTE + 1000);

    overlay.hover(MONDAY + 5 * MINUTE + 204);

    const { times, values } = after.points.get(200)!;
    expect(overlay.readout().get(200)).toEqual({ x: times[30_020], y: values[30_020] });
    expect(overlay.readout().size).toBe(3);
    overlay.hover(undefined);
    expect(overlay.readout().size).toBe(0);
  });

  it('reads nothing past the end of a shorter graph', async () => {
    const { overlay, look } = setUp();
    await look(0, 20 * MINUTE);

    overlay.hover(MONDAY + 15 * MINUTE);

    expect([...overlay.readout().keys()]).toEqual([100, 101]);
  });
});
