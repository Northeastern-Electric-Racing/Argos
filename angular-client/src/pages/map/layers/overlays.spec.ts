import { mapStyle } from 'src/utils/map.utils';
import { OVERLAYS } from './overlays';

describe('OVERLAYS', () => {
  // What's drawn later covers what's under it, so the car, the last, always shows
  it('draws the trace at the bottom, then the timing lines and the line being placed, then the car on top', () => {
    const layers = mapStyle(OVERLAYS).layers.map(({ id }) => id);

    expect(layers.slice(layers.indexOf('trace'))).toEqual([
      'trace',
      'start-line',
      'finish-line',
      'draft-line',
      'draft-end',
      'car'
    ]);
  });
});
