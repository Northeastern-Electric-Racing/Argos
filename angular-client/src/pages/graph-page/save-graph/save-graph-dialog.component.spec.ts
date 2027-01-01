import { DIALOG_DATA } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { FeatureOptionsService } from 'src/services/feature-options.service';
import { decodeGraph } from './graph-link.utils';
import { readText } from './graph-image.utils';
import { SAVE_GRAPH, SaveOptionId } from './save-graph.feature';
import { SaveGraphDialogComponent } from './save-graph-dialog.component';
import { parseSavedGraph, SavedGraph } from './saved-graph.utils';

const GRAPH: SavedGraph = {
  source: 'Run #12',
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  series: [{ topic: 'BMS/Pack/Voltage', index: 0, points: [{ x: 1_700_000_000_000, y: 400 }] }]
};
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);
const LABELS: Record<SaveOptionId, string> = {
  link: 'Link',
  file: 'File',
  'scylla-server': 'scylla-server',
  png: 'PNG'
};
const ALL = Object.keys(LABELS) as SaveOptionId[];

describe('SaveGraphDialogComponent', () => {
  let fixture: ComponentFixture<SaveGraphDialogComponent>;
  /** What was handed to the browser's download, by extension. */
  let downloads: Map<string, Blob>;
  let fetchMock: Mock;

  beforeEach(() => {
    localStorage.clear();
    downloads = new Map();
    let blob: Blob;
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: (b: Blob) => ((blob = b), 'blob:x'), revokeObjectURL: vi.fn() })
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.set(this.download.split('.').at(-1)!, blob);
    });
    fetchMock = vi.fn(async () => new Response('{"id":7,"name":"Run #12","savedAt":0}'));
    vi.stubGlobal('fetch', fetchMock);
  });
  // Spec files in one worker share window (Vitest runs with isolate: false): leave storage empty.
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function open(off: SaveOptionId[] = []) {
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: { graph: () => GRAPH, image: async () => new Blob([PNG], { type: 'image/png' }) } }
      ]
    });
    const features = TestBed.inject(FeatureOptionsService);
    off.forEach((option) => features.set(SAVE_GRAPH, option, false));
    fixture = TestBed.createComponent(SaveGraphDialogComponent);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  }

  const el = (): HTMLElement => fixture.nativeElement;
  const rows = () => [...el().querySelectorAll<HTMLElement>('li')];
  const labels = () => rows().map((r) => r.querySelector('h3')!.textContent!.trim());
  const row = (option: SaveOptionId) => rows()[labels().indexOf(LABELS[option])];
  const save = async (option: SaveOptionId) => {
    row(option).querySelector<HTMLButtonElement>('[data-save]')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(result(option)).not.toMatch(/^(Saving…)?$/);
    });
  };
  const result = (option: SaveOptionId) =>
    row(option).querySelector('[data-result]')!.textContent!.replace(/\s+/g, ' ').trim();

  it('offers all four ways to save, with no hint, to start with', async () => {
    await open();
    expect(labels()).toEqual(Object.values(LABELS));
    expect(el().querySelector('feature-hint')!.textContent!.trim()).toBe('');
  });

  it('leaves the default, with the hint, when all four are off', async () => {
    await open(ALL);
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain(SAVE_GRAPH.options[SAVE_GRAPH.defaultOption].label);
    expect(rows()[0].textContent).toContain('Default');
    expect(el().querySelector('feature-hint')!.textContent).toContain('Every option is switched off');
    expect(el().querySelectorAll('feature-hint button').length).toBe(3);
  });

  it('saves with the default while every option is off', async () => {
    await open(ALL);
    await save('file');
    expect(parseSavedGraph(await downloads.get('json')!.text())).toEqual(GRAPH);
    expect(result('file')).toContain('Saved as argos-graph-');
  });

  it('saves a PNG that carries the graph', async () => {
    await open();
    await save('png');
    const png = new Uint8Array(await downloads.get('png')!.arrayBuffer());
    expect(parseSavedGraph((await readText(png))!)).toEqual(GRAPH);
  });

  it('copies a link that carries the graph', async () => {
    const write = vi.fn(async (items: { parts: Record<string, Promise<Blob>> }[]) => {
      copied = await (await items[0].parts['text/plain']).text();
    });
    let copied = '';
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly parts: Record<string, Promise<Blob>>) {}
      }
    );
    vi.stubGlobal('navigator', { clipboard: { write } });
    await open();
    await save('link');
    expect(copied).toMatch(/\/graph#graph=[\w-]+$/);
    expect(await decodeGraph(copied.split('#graph=')[1])).toEqual(GRAPH);
    expect(result('link')).toContain('Link copied');
    expect(row('link').querySelector('input')).toBeNull();
  });

  it('shows the link to copy by hand where the page has no clipboard, as over plain HTTP', async () => {
    vi.stubGlobal('navigator', {});
    await open();
    await save('link');
    expect(result('link')).toContain('Copy the link from the field');
    expect(row('link').querySelector('input')!.value).toMatch(/\/graph#graph=[\w-]+$/);
  });

  it.each([
    [
      'with',
      { clipboard: { write: async (items: { parts: Record<string, Promise<Blob>> }[]) => items[0].parts['text/plain'] } }
    ],
    ['without', {}]
  ])('says a graph has too many lines for a link, %s a clipboard', async (_what, navigator) => {
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly parts: Record<string, Promise<Blob>>) {}
      }
    );
    vi.stubGlobal('navigator', navigator);
    await open();
    const points = Array.from({ length: 5 }, (_point, i) => ({ x: i * 25, y: Math.sin(i) }));
    const series = Array.from({ length: 8000 }, (_line, i) => ({ topic: `topic/${Math.sin(i)}`, index: 0, points }));
    vi.spyOn(TestBed.inject(DIALOG_DATA), 'graph').mockReturnValue({ ...GRAPH, series });
    await save('link');
    expect(result('link')).toBe('Not saved. This graph has too many lines to fit in a link.');
  });

  it('saves through scylla-server, and gives the link that opens it', async () => {
    await open();
    await save('scylla-server');
    const [[url, request]] = fetchMock.mock.calls;
    expect(url).toMatch(/\/graphs\/add$/);
    expect(request.method).toBe('PUT');
    const { name, graph } = JSON.parse(request.body);
    expect(name).toContain('Run #12');
    expect(parseSavedGraph(JSON.stringify(graph))).toEqual(GRAPH);
    expect(row('scylla-server').querySelector('input')!.value).toMatch(/\/graph#graph-id=7$/);
  });

  it.each([
    ['is down', () => Promise.reject(new TypeError('Failed to fetch')), "Couldn't reach scylla-server."],
    ['has no such route', async () => new Response('', { status: 404 }), "scylla-server couldn't save it (error 404)."],
    [
      'takes too long',
      () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
      'scylla-server took too long to answer.'
    ]
  ])('says why in the row when scylla-server %s, and keeps the other options', async (_what, answer, message) => {
    fetchMock.mockImplementation(answer);
    await open(['link', 'png']);
    await save('scylla-server');
    expect(result('scylla-server')).toBe(`Not saved. ${message}`);
    expect(rows().length).toBe(2);
    expect(el().querySelectorAll('feature-hint button').length).toBe(2);
  });

  it('points to the switched-off options when the only one shown fails, until another is on', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await open(['link', 'file', 'png']);
    await save('scylla-server');
    expect(result('scylla-server')).toBe("Not saved. Couldn't reach scylla-server. Switch on another way below.");

    el().querySelector<HTMLButtonElement>('[aria-label="Switch on File"]')!.click();
    await fixture.whenStable();
    expect(result('scylla-server')).toBe("Not saved. Couldn't reach scylla-server.");
    await save('file');
    expect(downloads.has('json')).toBe(true);
  });

  it('does not send a second save while one is on its way', async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    await open();
    const button = row('scylla-server').querySelector<HTMLButtonElement>('[data-save]')!;
    button.click();
    button.click();
    await fixture.whenStable();
    expect(result('scylla-server')).toBe('Saving…');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    answer(new Response('{"id":7}'));
  });
});
