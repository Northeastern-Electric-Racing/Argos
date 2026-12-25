import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { ToastService } from 'src/ui/toast/toast.service';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';
import { toServerGraph } from './graph-server.utils';
import { SaveServerComponent } from './save-server.component';

const saved: SavedGraph = {
  source: 'Run #3',
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  series: [{ topic: 'VCU/CarState/speed', index: 0, points: [{ x: 1000, y: 12.5 }] }]
};
const accel = { id: 4, name: 'Accel', savedAt: 1_765_000_000_000 };
const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));

describe('SaveServerComponent', () => {
  let fixture: ComponentFixture<SaveServerComponent>;
  let opened: SavedGraph[];
  let fetchMock: Mock;
  let toast: Mock;
  let confirm: Mock;

  /** Each request the option makes, by the end of its path. */
  const answers: Record<string, () => Promise<Response>> = {};

  beforeEach(async () => {
    Object.assign(answers, {
      '/graphs': () => json([accel]),
      '/graphs/4': () => json({ ...accel, graph: toServerGraph(saved) }),
      '/graphs/add': () => json({ ...accel, id: 5 }),
      '/graphs/delete/4': () => json('Saved graph deleted!')
    });
    fetchMock = vi.fn((url: string) => answers[/\/graphs.*$/.exec(url)![0]]());
    vi.stubGlobal('fetch', fetchMock);
    toast = vi.fn();
    confirm = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: ToastService, useValue: { add: toast } },
        { provide: ConfirmService, useValue: { confirm } }
      ]
    });
    const graph: GraphSource = { hasData: signal(true), toSavedGraph: () => saved, toImage: async () => undefined };
    fixture = TestBed.createComponent(SaveServerComponent);
    fixture.componentRef.setInput('graph', graph);
    opened = [];
    fixture.componentInstance.opened.subscribe((graph) => opened.push(graph));
    fixture.autoDetectChanges();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
  });

  afterEach(() => vi.unstubAllGlobals());

  const el = (): HTMLElement => fixture.nativeElement;
  const rows = () => [...el().querySelectorAll('tbody tr')].map((row) => row.textContent);
  const button = (label: string) => [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
  const saveCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/graphs/add'));
  const typeName = async (name: string) => {
    const input = el().querySelector('input')!;
    input.value = name;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };

  it('lists the graphs on the server', () => {
    expect(rows()[0]).toContain('Accel');
  });

  it('saves the graph under the typed name, once however often Save is pressed', async () => {
    await typeName('Accel after');

    button('Save').click();
    button('Save').click();

    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Graph Saved' })));
    expect(saveCalls()).toHaveLength(1);
    expect(JSON.parse(saveCalls()[0][1].body)).toEqual({ name: 'Accel after', graph: toServerGraph(saved) });
  });

  it('keeps the typed name when saving fails, and says why', async () => {
    answers['/graphs/add'] = () => Promise.resolve(new Response('The argos database is unavailable', { status: 503 }));
    await typeName('Accel after');

    button('Save').click();

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ detail: 'The argos database is unavailable' }))
    );
    expect(el().querySelector('input')!.value).toBe('Accel after');
  });

  it('opens a graph under its saved name', async () => {
    button('Open').click();

    await vi.waitFor(() => expect(opened).toEqual([{ ...saved, source: 'Accel' }]));
  });

  it('deletes a graph once confirmed, then lists what is left', async () => {
    button('Delete').click();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    answers['/graphs'] = () => json([]);
    await confirm.mock.calls[0][0].accept();

    await vi.waitFor(() => expect(el().textContent).toContain('No saved graphs on this server yet'));
    expect(rows()).toEqual([]);
  });
});
