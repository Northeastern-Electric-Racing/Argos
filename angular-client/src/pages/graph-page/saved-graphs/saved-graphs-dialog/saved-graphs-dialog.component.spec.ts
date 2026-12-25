import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { RecordedGraph } from 'src/utils/saved-graph.utils';
import { createSavedOverlay, SavedOverlay } from '../saved-overlay';
import { pointsOf, savedGraph } from '../saved-view.testing';
import { SavedGraphsDialogComponent, SavedGraphsDialogData } from './saved-graphs-dialog.component';

const { graph: accel } = savedGraph(4, 1_000, {
  Speed: pointsOf([
    [0, 1],
    [83_000, 2]
  ])
});
const { graph: skidpad } = savedGraph(5, 1_000, { Speed: pointsOf([[0, 1]]) });
const run: RecordedGraph = { source: 'Run #3', topics: ['Speed'], span: { runId: 3 } };

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));
/** A response the test answers when it chooses. */
const later = () => {
  let answer!: (body: unknown) => void;
  const response = new Promise<Response>((resolve) => (answer = (body) => resolve(new Response(JSON.stringify(body)))));
  return { response, answer };
};

describe('SavedGraphsDialogComponent', () => {
  let fixture: ComponentFixture<SavedGraphsDialogComponent>;
  let overlay: SavedOverlay;
  let fetchMock: Mock;
  let toast: Mock;
  let confirm: Mock;

  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };

  async function create(recorded: () => RecordedGraph | null = () => run) {
    overlay = createSavedOverlay({ fetchView: () => json([]), onGone: () => undefined });
    onTestFinished(overlay.destroy);
    toast = vi.fn();
    confirm = vi.fn();
    fetchMock = vi.fn((url: string) => {
      if (url.endsWith('/graphs')) return json([skidpad, accel]);
      if (url.endsWith('/graphs/add/recorded') || url.endsWith('/graphs/add')) return json({ ...accel, id: 6 });
      if (url.endsWith('/graphs/delete/4')) return json('Saved graph deleted!');
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    const data: SavedGraphsDialogData = { overlay, recorded };
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogRef, useValue: { close: vi.fn() } },
        { provide: DIALOG_DATA, useValue: data },
        { provide: ToastService, useValue: { add: toast } },
        { provide: ConfirmService, useValue: { confirm } }
      ]
    });
    fixture = TestBed.createComponent(SavedGraphsDialogComponent);
    fixture.autoDetectChanges();
    await settle();
  }

  afterEach(() => vi.unstubAllGlobals());

  const el = (): HTMLElement => fixture.nativeElement;
  const control = (name: string) =>
    [...el().querySelectorAll<HTMLElement>('button, a')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name
    )! as HTMLButtonElement;
  const checkbox = (id: number) => el().querySelector<HTMLInputElement>(`#show-saved-${id}`)!;
  const nameInput = () => el().querySelector<HTMLInputElement>('#saved-graph-name')!;
  const typeName = async (name: string) => {
    nameInput().value = name;
    nameInput().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path));
  /** Answers the requests to `path` with `respond` from now on, the others as before. */
  const answer = (path: string, respond: () => Promise<Response>) => {
    const others = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string) => (url.endsWith(path) ? respond() : others(url)));
  };

  it('lists the graphs on the server, with how long and how big each is', async () => {
    await create();
    const rows = [...el().querySelectorAll('tbody tr')].map((row) => row.textContent!.replace(/\s+/g, ' '));

    expect(rows.length).toBe(2);
    expect(rows[1]).toContain('Graph 4');
    expect(rows[1]).toContain('1:23 · 2 pts');
    expect(control('Export Graph 4').getAttribute('href')).toMatch(/\/graphs\/export\/4$/);
  });

  it('shows and hides graphs as they are ticked, staying open for more', async () => {
    await create();

    checkbox(4).click();
    checkbox(5).click();
    expect(overlay.graphs().map(({ graph }) => graph.id)).toEqual([4, 5]);
    checkbox(4).click();
    expect(overlay.graphs().map(({ graph }) => graph.id)).toEqual([5]);
    expect(TestBed.inject(DialogRef).close).not.toHaveBeenCalled();
  });

  it('has the server save the recorded data on screen, without sending any points', async () => {
    await create();
    await typeName(' Accel after ');

    control('Save').click();
    await settle();

    const [[, { method, body }]] = calls('/graphs/add/recorded');
    expect(method).toBe('PUT');
    expect(JSON.parse(body)).toEqual({ name: 'Accel after', source: 'Run #3', topics: ['Speed'], runId: 3 });
    expect(calls('/graphs').length).toBe(2);
    expect(nameInput().value).toBe('');
    expect(document.activeElement).toBe(nameInput());
  });

  it('saves what is on screen when Save is pressed, and says so when there is nothing', async () => {
    let recorded: RecordedGraph | null = null;
    await create(() => recorded);
    await typeName('Accel after');
    expect(el().textContent).not.toContain('Load a Run');

    control('Save').click();
    await settle();
    expect(calls('/graphs/add/recorded')).toEqual([]);
    expect(el().textContent).toContain('Load a Run or time range to save its graph');

    recorded = { ...run, span: { fromMs: 5, toMs: 9 } };
    control('Save').click();
    await settle();
    expect(JSON.parse(calls('/graphs/add/recorded')[0][1].body)).toMatchObject({ fromMs: 5, toMs: 9 });
    expect(el().textContent).not.toContain('Load a Run');
  });

  it('saves once when Save is pressed again while saving', async () => {
    await create();
    const saving = later();
    answer('/graphs/add/recorded', () => saving.response);
    await typeName('Accel after');

    control('Save').click();
    await fixture.whenStable();
    expect(control('Save').disabled).toBe(true);
    nameInput().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
    saving.answer(accel);
    await settle();

    expect(calls('/graphs/add/recorded').length).toBe(1);
  });

  it('keeps the typed name when the save fails, and says why', async () => {
    await create();
    answer('/graphs/add/recorded', () => Promise.resolve(new Response('There are no points to save', { status: 400 })));
    await typeName('Accel after');

    control('Save').click();
    await settle();

    expect(toast).toHaveBeenCalledWith({
      severity: 'error',
      summary: 'Save Failed',
      detail: 'There are no points to save'
    });
    expect(nameInput().value).toBe('Accel after');
  });

  it('uploads a file as it is', async () => {
    await create();
    const file = new File(['{"name":"Accel"}'], 'accel.json', { type: 'application/json' });
    const input = el().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file] });

    input.dispatchEvent(new Event('change'));
    await settle();

    expect(calls('/graphs/add')[0][1].body).toBe(file);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success', summary: 'Graph Uploaded' }));
  });

  it('deletes a graph once confirmed, closing it on the plot', async () => {
    await create();
    checkbox(4).click();
    control('Delete Graph 4').click();
    expect(calls('/graphs/delete/4')).toEqual([]);

    answer('/graphs', () => json([skidpad]));
    await confirm.mock.calls[0][0].accept();
    await settle();

    expect(calls('/graphs/delete/4')[0][1]).toEqual({ method: 'POST' });
    expect(overlay.graphs()).toEqual([]);
    expect(el().querySelectorAll('tbody tr').length).toBe(1);
    expect(document.activeElement).toBe(nameInput());
  });

  it('shows the latest list when an earlier one answers after it', async () => {
    await create();
    const first = later();
    let lists = 0;
    answer('/graphs', () => (++lists === 1 ? first.response : json([skidpad, accel])));
    fixture.componentInstance.ngOnInit();
    await typeName('Accel after');
    control('Save').click();
    await settle();

    first.answer([]);
    await settle();

    expect(el().querySelectorAll('tbody tr').length).toBe(2);
  });

  it('says when nothing is saved yet, but not before the server answers', async () => {
    await create();
    const listing = later();
    answer('/graphs', () => listing.response);
    fixture.destroy();
    fixture = TestBed.createComponent(SavedGraphsDialogComponent);
    fixture.autoDetectChanges();
    await settle();
    expect(el().textContent).not.toContain('No saved graphs');

    listing.answer([]);
    await settle();
    expect(el().textContent).toContain('No saved graphs on this server');
  });
});
