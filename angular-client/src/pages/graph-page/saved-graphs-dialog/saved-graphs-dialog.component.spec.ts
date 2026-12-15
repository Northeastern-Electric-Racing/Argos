import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { SavedGraph, SavedGraphFormat } from 'src/utils/saved-graph.utils';
import { SavedGraphsDialogComponent } from './saved-graphs-dialog.component';

const graph: SavedGraphFormat = {
  version: 1,
  source: 'Run #3',
  series: [{ topic: 'VCU/CarState/speed', unit: 'm/s', lines: [[[1000, 12.5]]] }]
};
const accel: SavedGraph = { id: 4, name: 'Accel', savedAt: 1_765_000_000_000, graph };

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));
const summary = ({ id, name, savedAt }: SavedGraph) => ({ id, name, savedAt });
/** A response the test answers when it chooses */
const later = () => {
  let answer!: (body: unknown) => void;
  const response = new Promise<Response>((resolve) => (answer = (body) => resolve(new Response(JSON.stringify(body)))));
  return { response, answer };
};
/** Lets the server calls answer, which whenStable alone doesn't wait for */
const settle = async (fixture: ComponentFixture<unknown>) => {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
};

describe('SavedGraphsDialogComponent', () => {
  let fixture: ComponentFixture<SavedGraphsDialogComponent>;
  let close: Mock;
  let fetchMock: Mock;
  let toast: Mock;
  let confirm: Mock;

  const create = async (snapshot: () => SavedGraphFormat | null = () => null) => {
    close = vi.fn();
    toast = vi.fn();
    confirm = vi.fn();
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/graphs')) return json([summary(accel)]);
      if (url.endsWith('/graphs/delete/4')) return json('Saved graph deleted!');
      if (url.endsWith('/graphs/4')) return json(accel);
      if (url.endsWith('/graphs/add')) {
        const { name } = JSON.parse(init!.body as string);
        return json({ id: 5, name, savedAt: accel.savedAt });
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    await TestBed.configureTestingModule({
      imports: [SavedGraphsDialogComponent],
      providers: [
        { provide: DialogRef, useValue: { close } },
        { provide: DIALOG_DATA, useValue: { snapshot } },
        { provide: ToastService, useValue: { add: toast } },
        { provide: ConfirmService, useValue: { confirm } }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(SavedGraphsDialogComponent);
    fixture.autoDetectChanges();
    await settle(fixture);
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const el = (): HTMLElement => fixture.nativeElement;
  const buttons = (label: string) =>
    [...el().querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent?.trim() === label);
  const saveCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/graphs/add'));
  const rows = () => [...el().querySelectorAll('tbody tr')].map((r) => r.textContent);
  const nameInput = () => el().querySelector<HTMLInputElement>('#saved-graph-name')!;
  const typeName = async (name: string) => {
    nameInput().value = name;
    nameInput().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  /** Answers the requests to `path` with `respond` from now on, the others as before */
  const answer = (path: string, respond: () => Promise<Response>) => {
    const others = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => (url.endsWith(path) ? respond() : others(url, init)));
  };

  it('lists the graphs saved on the server', async () => {
    await create();
    const rows = [...el().querySelectorAll('tbody tr')].map((r) => r.textContent);
    expect(rows.length).toBe(1);
    expect(rows[0]).toContain('Accel');
  });

  it('saves the shown graph to the server under the typed name', async () => {
    await create(() => graph);
    const name = el().querySelector<HTMLInputElement>('#saved-graph-name')!;
    name.value = 'Accel after';
    name.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    buttons('Save')[0].click();
    await settle(fixture);

    expect(JSON.parse(saveCalls()[0][1].body)).toEqual({ name: 'Accel after', graph });
  });

  it('saves the graph on screen when Save is pressed, not when the dialog opened', async () => {
    let shown: SavedGraphFormat | null = null;
    await create(() => shown);
    shown = graph;
    await typeName('Accel after');

    buttons('Save')[0].click();
    await settle(fixture);

    expect(JSON.parse(saveCalls()[0][1].body)).toEqual({ name: 'Accel after', graph });
  });

  it('says to load a graph when Save finds none to save', async () => {
    await create();
    await typeName('Accel after');
    expect(el().textContent).not.toContain('Load a Run or time range');

    buttons('Save')[0].click();
    await settle(fixture);

    expect(saveCalls()).toEqual([]);
    expect(el().textContent).toContain('Load a Run or time range to save its graph');
  });

  it('closes with the loaded graph on Open', async () => {
    await create();
    buttons('Open')[0].click();
    await settle(fixture);
    expect(close).toHaveBeenCalledWith(accel);
  });

  it('uploads an exported file to the server as a new saved graph', async () => {
    await create();
    const file = new File([JSON.stringify(accel)], 'accel.json', { type: 'application/json' });
    const input = el().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file] });

    await fixture.componentInstance.onFileSelected({ target: input } as unknown as Event);

    expect(JSON.parse(saveCalls()[0][1].body)).toEqual({ name: 'Accel', graph });
  });

  it('refuses a file that is not a saved graph', async () => {
    await create();
    const file = new File(['{"name":"Pack","topicNames":["a"]}'], 'pack.json');
    const input = el().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file] });

    await fixture.componentInstance.onFileSelected({ target: input } as unknown as Event);

    expect(saveCalls()).toEqual([]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('deletes a graph once confirmed, then lists what is left', async () => {
    await create();
    buttons('Delete')[0].click();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/delete/'))).toBe(false);

    answer('/graphs', () => json([]));
    await confirm.mock.calls[0][0].accept();
    await settle(fixture);

    expect(fetchMock.mock.calls.some(([url, init]) => url.endsWith('/graphs/delete/4') && init.method === 'POST')).toBe(
      true
    );
    expect(rows()).toEqual([]);
  });

  it('keeps the list and the typed name when the save fails', async () => {
    await create(() => graph);
    answer('/graphs/add', () => Promise.resolve(new Response('The argos database is unavailable', { status: 503 })));
    await typeName('Accel after');

    buttons('Save')[0].click();
    await settle(fixture);

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', detail: 'The argos database is unavailable' })
    );
    expect(rows().length).toBe(1);
    expect(nameInput().value).toBe('Accel after');
  });

  it('saves once when Save is pressed again while saving', async () => {
    await create(() => graph);
    const saving = later();
    answer('/graphs/add', () => saving.response);
    await typeName('Accel after');

    buttons('Save')[0].click();
    await fixture.whenStable();
    expect(buttons('Save')[0].disabled).toBe(true);
    nameInput().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
    saving.answer({ id: 5, name: 'Accel after', savedAt: accel.savedAt });
    await settle(fixture);

    expect(saveCalls().length).toBe(1);
  });

  it('shows the latest list when an earlier one answers after it', async () => {
    const first = later();
    let lists = 0;
    await create(() => graph);
    // the dialog's first list is answered already; start over with one that answers late
    answer('/graphs', () =>
      ++lists === 1 ? first.response : json([{ id: 5, name: 'Accel after', savedAt: accel.savedAt }, summary(accel)])
    );
    fixture.componentInstance.ngOnInit();
    await typeName('Accel after');

    buttons('Save')[0].click();
    await settle(fixture);
    first.answer([summary(accel)]);
    await settle(fixture);

    expect(rows().map((r) => r?.includes('Accel after'))).toEqual([true, false]);
  });
});
