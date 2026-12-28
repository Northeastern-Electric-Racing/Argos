import { TestBed } from '@angular/core/testing';
import { Map as MapLibreMap, Marker } from 'maplibre-gl';
import Storage from 'src/services/storage.service';
import { LINES } from 'src/utils/map.utils';
import { topics } from 'src/utils/topic.utils';
import { Coordinate } from 'src/utils/types.utils';
import { setup as mapPage } from '../color-by.testing';
import { fix, lap, liveLap, tick } from '../map.testing';
import { LAP_LINES_REDRAW_MS, lapLinesOverlay } from './lap-lines.layer';
import { traceOverlay } from './trace.layer';

/** Where the car was `second`s into the run, as the map draws it */
const at = (second: number) => [-84, expect.closeTo(42 + second / 10_000, 9)];
const lap1 = lap(1_500, 4_500);
const lap2 = lap(4_500, 7_500);
const live = liveLap(7_500, 10_000);

/**
 * What the trace and lap lines draw on track 7, run 1: a fix a second for 10 s, laps 1 and 2 completed in it, lap 3
 * being driven and `ticked` ticked, with `more` of what the map page has. The map (a real one needs WebGL) puts
 * 100,000 px to a degree, so the fixes are 10 px apart; MapLibre's markers go into `container`, standing in for its canvas
 * container.
 */
const setup = async (ticked: number[], more: Partial<Parameters<typeof mapPage>[0]> = {}) => {
  const page = await mapPage({ ticked, runLaps: [lap1, lap2], liveLapNow: live, ...more });
  const storage = TestBed.inject(Storage);
  const setPaintProperty = vi.fn();
  const onSourceData = vi.fn();
  const map = {
    project: ({ lat, lon }: Coordinate) => ({ x: lon * 100_000, y: -lat * 100_000 }),
    getBounds: () => ({ contains: () => true }),
    getZoom: () => 17,
    fitBounds: () => undefined,
    on: (_: 'sourcedata', listener: (event: unknown) => void) => onSourceData.mockImplementation(listener),
    setPaintProperty
  } as unknown as MapLibreMap;
  page.map.set(map);
  const container = document.body.appendChild(document.createElement('div'));
  const markers = new Set<Marker>();
  vi.spyOn(Marker.prototype, 'addTo').mockImplementation(function (this: Marker) {
    markers.add(this);
    container.appendChild(this.getElement());
    return this;
  });
  // The overlays redraw on a timer, as fixes arrive
  vi.useFakeTimers();
  const fill = vi.fn();
  TestBed.runInInjectionContext(() => [traceOverlay, lapLinesOverlay].forEach((overlay) => overlay.draw(fill)));
  TestBed.tick();
  const fills = (source: string) => fill.mock.calls.filter(([, filled]) => filled === source);
  const drawn = (source: string) => fills(source).at(-1)?.[2];
  const arrive = (second: number) => {
    storage.addValue(topics.gpsLocation(), {
      values: [String(fix(second).lat), '-84'],
      time: String(second * 1000),
      unit: 'deg'
    });
    TestBed.tick();
  };
  return {
    /** The fix the cursor finds `second`s along the run's way north */
    hover: (second: number) => page.cursorAt(map, fix(second)).fix,
    /** Ticks `startMs` alone, once the lines' redraw wait is over */
    tickOnly: (startMs: number) => {
      vi.advanceTimersByTime(LAP_LINES_REDRAW_MS);
      tick(page, [startMs]);
      TestBed.tick();
    },
    /** Starts or stops placing the start line, once the lines' redraw wait is over */
    togglePlacing: () => {
      vi.advanceTimersByTime(LAP_LINES_REDRAW_MS);
      page.togglePlacing(LINES[0]);
      TestBed.tick();
    },
    /** The labels shown on the map: what each says, where, and whether screen readers skip it */
    labels: () =>
      [...markers]
        .map((marker) => ({ element: marker.getElement(), at: marker.getLngLat() }))
        .filter(({ element }) => element.isConnected)
        .map(({ element, at }) => ({
          text: element.textContent,
          at: { lng: at.lng, lat: at.lat },
          hidden: element.getAttribute('aria-hidden')
        })),
    /** Counts the lap lines' redraws as a fix arrives at `second`, once the first drawing's redraw wait is over */
    redrawsWithFixAt: (second: number) => {
      vi.advanceTimersByTime(LAP_LINES_REDRAW_MS);
      const before = fills('lap-focus').length;
      arrive(second);
      vi.advanceTimersByTime(LAP_LINES_REDRAW_MS);
      return fills('lap-focus').length - before;
    },
    /** Fixes arrive at `seconds` one after another, once the first drawing's redraw wait is over */
    fixesArrive: (...seconds: number[]) => {
      vi.advanceTimersByTime(LAP_LINES_REDRAW_MS);
      seconds.forEach(arrive);
    },
    redraws: () => fills('lap-focus').length,
    /** The map has tiles of `source`, and with the last of them, the lines as last drawn */
    tileLoads: (source: string, last = true) => onSourceData({ sourceId: source, tile: {}, isSourceLoaded: last }),
    /** The focus line's gradient as last set */
    gradient: () =>
      setPaintProperty.mock.calls.filter(([layer, name]) => layer === 'lap-focus' && name === 'line-gradient').at(-1)?.[2],
    trace: () => drawn('trace').geometry.coordinates,
    /** The focus's line, and the ghost's in the parts its GPS gaps leave */
    lines: () => ({
      focus: drawn('lap-focus').features[0]?.geometry.coordinates,
      ghost: drawn('lap-ghost').geometry.coordinates
    })
  };
};

describe('lap lines', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("draws the run's trace and no lap lines while no lap is ticked", async () => {
    const { trace, lines } = await setup([]);

    expect(trace()).toEqual([[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(at)]);
    expect(lines()).toEqual({ focus: undefined, ghost: [] });
  });

  it('draws a ticked lap as the focus, from where the car crossed the start line to where it next did, in place of the trace', async () => {
    const { trace, lines } = await setup([lap1.startMs]);

    expect(lines()).toEqual({ focus: [at(1.5), at(2), at(3), at(4), at(4.5)], ghost: [] });
    expect(trace()).toEqual([]);
  });

  it('draws the newer of two ticked laps as the focus and the older as the ghost', async () => {
    const { lines } = await setup([lap1.startMs, lap2.startMs]);

    expect(lines()).toEqual({
      focus: [at(4.5), at(5), at(6), at(7), at(7.5)],
      ghost: [[at(1.5), at(2), at(3), at(4), at(4.5)]]
    });
  });

  it('draws a lap from before the trace along its own path', async () => {
    const { lines } = await setup([lap1.startMs], {
      seconds: [5, 6, 7, 8, 9, 10],
      runLaps: [{ ...lap1, path: [1, 2, 3, 4, 5].map(fix) }, lap2]
    });

    expect(lines().focus).toEqual([at(1.5), at(2), at(3), at(4), at(4.5)]);
  });

  it("draws nothing of a lap the trace has only the end of until its path loads, so it doesn't look whole", async () => {
    const { lines } = await setup([lap1.startMs], { seconds: [3, 4, 5, 6, 7, 8, 9, 10], loaded: false });

    expect(lines().focus).toBeUndefined();
  });

  it("colors the focus line along its length by Color by's gradient, gray where its laps have no values to color by", async () => {
    const { gradient, tileLoads } = await setup([lap1.startMs]);
    tileLoads('lap-focus');

    expect(gradient()).toEqual([
      'interpolate',
      ['linear'],
      ['line-progress'],
      0,
      '#a3a3a3',
      expect.closeTo(1 / 6, 9),
      '#a3a3a3',
      expect.closeTo(1 / 2, 9),
      '#a3a3a3',
      expect.closeTo(5 / 6, 9),
      '#a3a3a3',
      1,
      '#a3a3a3'
    ]);
  });

  it("changes the gradient only once the map has the new lines, so the last lap isn't painted in the next one's colors", async () => {
    const { gradient, tickOnly, tileLoads } = await setup([lap1.startMs]);
    tileLoads('lap-focus');
    const first = gradient();
    tickOnly(123);
    tileLoads('trace');
    tileLoads('lap-focus', false);

    expect(gradient()).toBe(first);

    tileLoads('lap-focus');

    expect(gradient()).toBeUndefined();
  });

  it('draws the live lap up to the latest fix', async () => {
    const { lines } = await setup([live.startMs, lap2.startMs]);

    expect(lines()).toEqual({
      focus: [at(7.5), at(8), at(9), at(10)],
      ghost: [[at(4.5), at(5), at(6), at(7), at(7.5)]]
    });
  });

  it("redraws the live lap's line as fixes arrive", async () => {
    expect((await setup([live.startMs, lap2.startMs])).redrawsWithFixAt(11)).toBe(1);
  });

  it("leaves two completed laps' lines as they are while fixes arrive", async () => {
    expect((await setup([lap1.startMs, lap2.startMs])).redrawsWithFixAt(11)).toBe(0);
  });

  it("redraws the live lap's line within 250 ms of a fix, so it keeps close behind the car", async () => {
    const { fixesArrive, redraws } = await setup([live.startMs, lap2.startMs]);
    const before = redraws();
    // The first fix draws at once; the second waits out the 250 ms since
    fixesArrive(11, 12);
    vi.advanceTimersByTime(249);

    expect(redraws() - before).toBe(1);

    vi.advanceTimersByTime(1);

    expect(redraws() - before).toBe(2);
  });

  it("labels the ghost on the map just above its northernmost point, hidden from screen readers as Compare's columns name the laps", async () => {
    const { labels } = await setup([lap1.startMs, lap2.startMs]);

    expect(labels()).toEqual([
      { text: 'Lap 1 · ghost', at: { lng: -84, lat: expect.closeTo(42.00045, 9) }, hidden: 'true' }
    ]);
  });

  it('labels the ghost while the live lap is the focus', async () => {
    const { labels } = await setup([live.startMs, lap2.startMs]);

    expect(labels().map(({ text }) => text)).toEqual(['Lap 2 · ghost']);
  });

  it("hides the label while a line is placed, as the page's banner can lie over it", async () => {
    const { labels, togglePlacing } = await setup([lap1.startMs, lap2.startMs]);
    togglePlacing();

    expect(labels()).toEqual([]);

    togglePlacing();

    expect(labels().map(({ text }) => text)).toEqual(['Lap 1 · ghost']);
  });

  it('shows no label with one lap ticked', async () => {
    expect((await setup([lap1.startMs])).labels()).toEqual([]);
  });

  it('takes the label off once one of the two laps is unticked', async () => {
    const { labels, tickOnly } = await setup([lap1.startMs, lap2.startMs]);
    tickOnly(lap2.startMs);

    expect(labels()).toEqual([]);
  });

  it("finds the fix under the cursor on the run's trace while no lap is ticked", async () => {
    const { hover } = await setup([]);

    expect(hover(9)).toEqual(fix(9));
  });

  it("finds the point under the cursor only on the ticked laps' lines, as they stand in for the trace, between fixes too", async () => {
    const { hover } = await setup([lap1.startMs]);

    expect(hover(3.5)).toEqual({ lat: expect.closeTo(fix(3.5).lat, 9), lon: -84, timeMs: expect.closeTo(3500, 6) });
    expect(hover(9)).toBeNull();
  });

  it('keeps the trace while the only tick is on no lap of this track', async () => {
    const { trace, lines } = await setup([123]);

    expect(trace()).toEqual([[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(at)]);
    expect(lines()).toEqual({ focus: undefined, ghost: [] });
  });
});
