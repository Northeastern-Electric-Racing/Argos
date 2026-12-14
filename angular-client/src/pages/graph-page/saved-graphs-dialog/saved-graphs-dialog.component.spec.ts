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

  const create = async (snapshot: SavedGraphFormat | null) => {
    close = vi.fn();
    toast = vi.fn();
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/graphs')) return json([{ id: accel.id, name: accel.name, savedAt: accel.savedAt }]);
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
        { provide: ConfirmService, useValue: { confirm: vi.fn() } }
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

  it('lists the graphs saved on the server', async () => {
    await create(null);
    const rows = [...el().querySelectorAll('tbody tr')].map((r) => r.textContent);
    expect(rows.length).toBe(1);
    expect(rows[0]).toContain('Accel');
  });

  it('saves the shown graph to the server under the typed name', async () => {
    await create(graph);
    const name = el().querySelector<HTMLInputElement>('#saved-graph-name')!;
    name.value = 'Accel after';
    name.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    buttons('Save')[0].click();
    await settle(fixture);

    expect(JSON.parse(saveCalls()[0][1].body)).toEqual({ name: 'Accel after', graph });
  });

  it('cannot save when there is no graph to save', async () => {
    await create(null);
    expect(buttons('Save')[0].disabled).toBe(true);
  });

  it('closes with the loaded graph on Open', async () => {
    await create(null);
    buttons('Open')[0].click();
    await settle(fixture);
    expect(close).toHaveBeenCalledWith(accel);
  });

  it('uploads an exported file to the server as a new saved graph', async () => {
    await create(null);
    const file = new File([JSON.stringify(accel)], 'accel.json', { type: 'application/json' });
    const input = el().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file] });

    await fixture.componentInstance.onFileSelected({ target: input } as unknown as Event);

    expect(JSON.parse(saveCalls()[0][1].body)).toEqual({ name: 'Accel', graph });
  });

  it('refuses a file that is not a saved graph', async () => {
    await create(null);
    const file = new File(['{"name":"Pack","topicNames":["a"]}'], 'pack.json');
    const input = el().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file] });

    await fixture.componentInstance.onFileSelected({ target: input } as unknown as Event);

    expect(saveCalls()).toEqual([]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });
});
