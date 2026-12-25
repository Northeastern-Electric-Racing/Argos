import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FEATURE_FLAGS, FeatureFlag, FeatureFlagService } from 'src/services/feature-flag.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { decodeGraphSnapshot, encodeGraphSnapshot, GraphSnapshot, toWire } from 'src/utils/graph-snapshot.utils';
import { embedGraph } from '../graph/graph-image.utils';
import { GraphToSave, SaveGraphDialogComponent } from './save-graph-dialog.component';

const SNAPSHOT: GraphSnapshot = {
  title: 'Run #12',
  savedAt: 1765700000000,
  series: [{ topic: 'BMS/Pack/SoC', index: 0, points: [{ x: 1765700000700, y: 87.2 }] }]
};
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);

describe('SaveGraphDialogComponent', () => {
  let fixture: ComponentFixture<SaveGraphDialogComponent>;
  const close = vi.fn();
  const graph = {
    hasData: signal(true),
    snapshot: () => SNAPSHOT,
    saveFile: vi.fn(),
    savePng: vi.fn()
  } satisfies GraphToSave;
  /** What scylla-server answers, by method and path; anything else is a 404. */
  let answers: Record<string, unknown>;
  let requests: string[];

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    graph.hasData.set(true);
    answers = { 'GET /graphs': [] };
    requests = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const request = `${init?.method ?? 'GET'} ${url.slice(url.indexOf('/graphs'))}`;
      requests.push(request);
      return request in answers ? Response.json(answers[request]) : new Response('Not found', { status: 404 });
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogRef, useValue: { close } },
        { provide: DIALOG_DATA, useValue: graph }
      ]
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  async function open(off: FeatureFlag[] = []) {
    const flags = TestBed.inject(FeatureFlagService);
    off.forEach(flags.turnOff);
    fixture = TestBed.createComponent(SaveGraphDialogComponent);
    fixture.autoDetectChanges();
    await settle();
  }
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  }
  const root = (): HTMLElement => fixture.nativeElement;
  const options = () => [...root().querySelectorAll('h3')].map((h) => h.textContent!.trim());
  const button = (label: string) =>
    [...root().querySelectorAll('button')].find((b) => b.textContent!.trim() === label) as HTMLButtonElement;
  const optionSwitch = (label: string) => root().querySelector<HTMLButtonElement>(`[role=switch][aria-label="${label}"]`)!;
  async function click(element: HTMLElement) {
    element.click();
    await settle();
  }
  /** Picks a file as the browser's file chooser hands it over. */
  async function pick(file: File) {
    const input = root().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
  }

  describe('choosing options', () => {
    it('offers all four ways to save until the user switches one off', async () => {
      await open();
      expect(options()).toEqual(['Link', 'File', 'PNG', 'Argos server']);
    });

    it('switches an option off and back on, keeping every switch in place meanwhile', async () => {
      await open();
      await click(button('Choose Options'));
      await click(optionSwitch('PNG'));
      expect(options()).toEqual(['Link', 'File', 'PNG', 'Argos server']);
      expect(optionSwitch('PNG').getAttribute('aria-checked')).toBe('false');

      await click(button('Done'));
      expect(options()).toEqual(['Link', 'File', 'Argos server']);
      expect(root().textContent).toContain('1 option switched off');

      await click(button('Choose Options'));
      await click(optionSwitch('PNG'));
      await click(button('Done'));
      expect(options()).toEqual(['Link', 'File', 'PNG', 'Argos server']);
      expect(root().textContent).not.toContain('switched off');
    });

    it('says so when every option is off, and lets the user switch one back on', async () => {
      await open([...FEATURE_FLAGS]);
      expect(options()).toEqual([]);
      expect(root().textContent).toContain('Every way to save a graph is switched off');

      await click(button('Choose Options'));
      await click(optionSwitch('Link'));
      await click(button('Done'));

      expect(options()).toEqual(['Link']);
    });

    it('asks the server for its saved graphs only while that option is on', async () => {
      await open(['save-graph-server']);
      expect(requests).toEqual([]);

      await click(button('Choose Options'));
      await click(optionSwitch('Argos server'));
      await click(button('Done'));

      expect(requests).toEqual(['GET /graphs']);
    });
  });

  describe('saving', () => {
    const typeName = async (name: string) => {
      const input = root().querySelector<HTMLInputElement>('input#server-graph-name')!;
      input.value = name;
      input.dispatchEvent(new Event('input'));
      await settle();
    };

    it('copies a link that carries the graph', async () => {
      const written: Promise<Blob>[] = [];
      vi.stubGlobal(
        'ClipboardItem',
        class {
          constructor(items: Record<string, Promise<Blob>>) {
            written.push(items['text/plain']);
          }
        }
      );
      // jsdom's navigator has no clipboard
      Object.defineProperty(navigator, 'clipboard', { value: { write: async () => undefined }, configurable: true });
      await open();

      await click(button('Copy Link'));

      Reflect.deleteProperty(navigator, 'clipboard');
      const link = await (await written[0]).text();
      expect(await decodeGraphSnapshot(link.split('#graph=')[1])).toEqual(SNAPSHOT);
    });

    it('shows the link to copy by hand where the page has no clipboard, as over plain HTTP', async () => {
      expect(navigator.clipboard).toBeUndefined();
      await open();

      await click(button('Copy Link'));

      await vi.waitFor(() => expect(root().querySelector<HTMLInputElement>('input[readonly]')?.value).toContain('#graph='));
    });

    it('saves a file or a PNG through the graph', async () => {
      await open();

      await click(button('Save File'));
      await click(button('Save PNG'));

      expect(graph.saveFile).toHaveBeenCalledTimes(1);
      expect(graph.savePng).toHaveBeenCalledTimes(1);
    });

    it('saves to the server by name, then lists it', async () => {
      answers['PUT /graphs/add'] = { id: 3, name: 'Skidpad', savedAt: 1765700000000 };
      await open();
      answers['GET /graphs'] = [{ id: 3, name: 'Skidpad', savedAt: 1765700000000 }];

      await typeName(' Skidpad ');
      await click(button('Save'));

      expect(requests).toEqual(['GET /graphs', 'PUT /graphs/add', 'GET /graphs']);
      expect(root().textContent).toContain('Skidpad');
    });

    it('says why when the server refuses, and keeps the name typed', async () => {
      await open();
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

      await typeName('Skidpad');
      await click(button('Save'));

      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'Not found' }));
      expect(root().querySelector<HTMLInputElement>('input#server-graph-name')!.value).toBe('Skidpad');
    });

    it('has nothing to save without a graph, but can still open one', async () => {
      graph.hasData.set(false);
      await open();
      await typeName('Skidpad');

      expect(['Copy Link', 'Save File', 'Save PNG', 'Save'].map((label) => button(label).disabled)).toEqual([
        true,
        true,
        true,
        true
      ]);
      expect(button('Open File').disabled).toBe(false);
    });
  });

  describe('opening', () => {
    it('opens a graph saved to a file', async () => {
      await open();
      await pick(new File([JSON.stringify(toWire(SNAPSHOT))], 'graph.json'));
      expect(close).toHaveBeenCalledWith(SNAPSHOT);
    });

    it('opens a graph from the PNG that carries it', async () => {
      await open();
      await pick(new File([embedGraph(PNG, await encodeGraphSnapshot(SNAPSHOT))], 'graph.PNG'));
      await vi.waitFor(() => expect(close).toHaveBeenCalledWith(SNAPSHOT));
    });

    it.each([
      ['a PNG without a graph', new File([PNG], 'photo.png')],
      ['a file that is not JSON', new File(['time,V'], 'graph.json')],
      ['JSON that is not a graph', new File(['{"v":1}'], 'graph.json')]
    ])('refuses %s, and stays open', async (_, file) => {
      await open();
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

      await pick(file);

      await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' })));
      expect(close).not.toHaveBeenCalled();
    });

    it('opens a graph saved on the server', async () => {
      answers['GET /graphs'] = [{ id: 3, name: 'Skidpad', savedAt: 1765700000000 }];
      answers['GET /graphs/3'] = { id: 3, name: 'Skidpad', savedAt: 1765700000000, graph: toWire(SNAPSHOT) };
      await open();

      await click(button('Open'));

      expect(close).toHaveBeenCalledWith({ ...SNAPSHOT, title: 'Skidpad' });
    });

    it('says when the server has no saved graphs to give, without a toast each time the dialog opens', async () => {
      answers = {};
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
      await open();

      expect(root().textContent).toContain("Can't load the graphs saved on this server");
      expect(toast).not.toHaveBeenCalled();
    });
  });
});
