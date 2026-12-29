import { mapStyle } from 'src/utils/map.utils';
import { OVERLAYS } from './overlays';

describe('OVERLAYS', () => {
  // What's drawn later covers what's under it, so the car, the last, always shows
  it("draws the trace at the bottom, then the ticked laps' lines, the focus between the ghost's light dashes and its dark ones, the braking points, the timing lines and the line being placed, then the car on top", () => {
    const layers = mapStyle(OVERLAYS).layers.map(({ id }) => id);

    expect(layers.slice(layers.indexOf('trace'))).toEqual([
      'trace',
      'lap-ghost',
      'lap-focus',
      'lap-ghost-over-focus',
      'braking-points',
      'start-line',
      'finish-line',
      'draft-line',
      'draft-end',
      'car'
    ]);
  });

  // Along a measured line, MapLibre's dashes stretch with the zoom and the line's length
  it("measures only the lines that a gradient colors, so that a dash's length stays the same", () => {
    const { sources } = mapStyle(OVERLAYS);
    const measured = Object.keys(sources).filter((id) => (sources[id] as { lineMetrics?: boolean }).lineMetrics);

    expect(measured).toEqual(['lap-focus']);
  });

  // Its colors are placed by its whole length, which would be longer than what's drawn
  it('draws every point of a measured line', () => {
    expect(mapStyle(OVERLAYS).sources['lap-focus']).toMatchObject({ tolerance: 0 });
  });
});
