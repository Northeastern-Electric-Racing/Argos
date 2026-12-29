import { TestBed } from '@angular/core/testing';
import { Map as MapLibreMap } from 'maplibre-gl';
import Storage from 'src/services/storage.service';
import Theme from 'src/services/theme.service';
import { UiIconRegistry } from 'src/ui/icon/icon-registry';
import { pointsGeoJson, setOverlay } from 'src/utils/map.utils';
import { Fix, LiveLap } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { answerLaps, lap, liveLap, placed, settle, tick } from '../map.testing';
import { brakingPointsOverlay } from './braking-points.layer';

const point = (lat: number, timeMs: number): Fix => ({ lat, lon: -84, timeMs });
const completed = [
  { ...lap(0, 30_000), brakingPoints: [point(42, 5_000)] },
  { ...lap(30_000, 60_000), brakingPoints: [point(42.001, 35_000), point(42.002, 50_000)] }
];
const live: LiveLap = { ...liveLap(60_000, 70_000, null), brakingPoints: [point(42.003, 65_000)] };

describe('brakingPointsOverlay', () => {
  // jsdom loads no images; the browser decodes the ▼'s before MapLibre takes it
  beforeEach(() =>
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.resolve() })
  );
  afterEach(() => {
    delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
    vi.unstubAllGlobals();
  });

  const setup = async () => {
    vi.spyOn(window, 'fetch').mockImplementation((url) => answerLaps(completed)(String(url)));
    const icon = new DOMParser().parseFromString(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 14"><path d="M2 2.5h12L8 11.5z"/></svg>',
      'image/svg+xml'
    ).documentElement;
    vi.spyOn(UiIconRegistry.prototype, 'svg').mockResolvedValue(icon as unknown as SVGElement);
    const images = new Set<string>();
    const setData = vi.fn();
    const map = {
      hasImage: (id: string) => images.has(id),
      addImage: vi.fn<(id: string, image: HTMLImageElement, options: { pixelRatio: number }) => void>((id) => {
        images.add(id);
      }),
      getSource: (id: string) => (id === 'braking-points' ? { setData } : undefined),
      fitBounds: () => undefined
    };
    TestBed.configureTestingModule({ providers: [MapPageService] });
    const page = TestBed.inject(MapPageService);
    const storage = TestBed.inject(Storage);
    TestBed.runInInjectionContext(() => brakingPointsOverlay.draw(setOverlay));
    storage.setCurrentRunId(1);
    storage.setTracks([placed]);
    page.selectedTrackId.set(7);
    storage.setLiveLaps({ runId: 1, laps: { 7: completed }, live: {} });
    page.map.set(map as unknown as MapLibreMap);
    await settle();
    /** Where the ▼ on the map are, as [lon, lat] */
    const drawn = async () => {
      TestBed.tick();
      // a ticked lap's braking points load
      await settle();
      TestBed.tick();
      const data: ReturnType<typeof pointsGeoJson> | undefined = setData.mock.lastCall?.[0];
      return data?.features.map(({ geometry }) => geometry.coordinates);
    };
    return { page, storage, map, setData, drawn };
  };

  it("puts a ▼ at each of the focus lap's braking points only, the live lap's so far too, and takes them off with its tick", async () => {
    const { page, storage, drawn } = await setup();

    expect(await drawn()).toEqual([]);

    tick(page, [0, 30_000]);

    expect(await drawn()).toEqual([
      [-84, 42.001],
      [-84, 42.002]
    ]);

    storage.setLiveLaps({ runId: 1, laps: { 7: completed }, live: { 7: live } });
    tick(page, [30_000, 60_000]);

    expect(await drawn()).toEqual([[-84, 42.003]]);

    tick(page, []);

    expect(await drawn()).toEqual([]);
  });

  it("draws the ▼ as the map key's icon, in its colors, as sharp as the screen", async () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const { map, drawn } = await setup();
    await drawn();

    expect(map.addImage).toHaveBeenCalledExactlyOnceWith('braking-point', expect.any(HTMLImageElement), {
      pixelRatio: 2
    });
    const [[, image]] = map.addImage.mock.calls;
    const svg = new DOMParser().parseFromString(
      decodeURIComponent(image.src.replace('data:image/svg+xml,', '')),
      'image/svg+xml'
    ).documentElement;
    expect([image.width, image.height]).toEqual([32, 28]);
    expect(['width', 'height', 'fill', 'stroke'].map((name) => svg.getAttribute(name))).toEqual([
      '32',
      '28',
      Theme.fg,
      Theme.page
    ]);
  });

  it("redraws nothing when another lap completes and the focus lap's braking points stay the same", async () => {
    const { page, storage, setData, drawn } = await setup();
    tick(page, [0]);
    await drawn();
    setData.mockClear();

    storage.setLiveLaps({ runId: 1, laps: { 7: [...structuredClone(completed), lap(60_000, 90_000)] }, live: {} });
    await drawn();

    expect(setData).not.toHaveBeenCalled();
  });
});
