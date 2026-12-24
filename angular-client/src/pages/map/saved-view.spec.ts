import { DEFAULT_COLUMNS, SIDEBAR_PX } from './laps-columns';
import { showing } from './map.testing';
import { SavedView, loadView, saveView } from './saved-view';

const KEY = 'argos.mapView';
const firstVisit: SavedView = { trackId: null, columns: DEFAULT_COLUMNS, sidebarPx: SIDEBAR_PX, colorBy: 'speed' };

describe('saved view', () => {
  it('loads what was saved', () => {
    const view: SavedView = { trackId: 7, columns: showing('faults').reverse(), sidebarPx: 500, colorBy: 'hv' };
    saveView(view);

    expect(loadView()).toEqual(view);
  });

  it.each([
    ['nothing', null],
    ['no JSON', 'not json'],
    ['null', 'null'],
    ['values it no longer knows', JSON.stringify({ trackId: 'x', columns: [null, 3], sidebarPx: '9', colorBy: 'tires' })]
  ])('is as on a first visit with %s saved', (_, saved) => {
    if (saved) localStorage.setItem(KEY, saved);

    expect(loadView()).toEqual(firstVisit);
  });

  it('drops a saved column the page no longer has, and ends with those it has gained since', () => {
    const columns = [
      { id: 'faults', shown: true },
      { id: 'gone', shown: true },
      { id: 'energy', shown: false }
    ];
    localStorage.setItem(KEY, JSON.stringify({ columns }));

    expect(loadView().columns.map(({ id, shown }) => [id, shown])).toEqual([
      ['faults', true],
      ['energy', false],
      ['delta', true],
      ['whPerKm', false],
      ['avgKw', false],
      ['socEnd', false],
      ['maxPackTemp', false]
    ]);
  });

  it('starts as on a first visit, and warns once it saves, where the browser blocks storage', () => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(loadView()).toEqual(firstVisit);

    saveView(firstVisit);

    expect(warn).toHaveBeenCalledOnce();
  });
});
