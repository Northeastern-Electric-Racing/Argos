import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { GraphSnapshot } from '../graph-snapshot.utils';
import { GRAPH_STORE, GraphStore } from '../graph-store';
import { memoryGraphStore } from '../memory-graph-store.testing';
import { SavedGraphsService } from '../saved-graphs.service';
import { SavedGraphsDialogComponent } from './saved-graphs-dialog.component';

const graph: GraphSnapshot = {
  source: 'Run #3',
  lines: [
    { topic: 'Speed', unit: 'm/s', index: 0, times: Float64Array.from([1_000, 2_000]), values: Float64Array.from([1, 2]) }
  ]
};

describe('SavedGraphsDialogComponent', () => {
  let fixture: ComponentFixture<SavedGraphsDialogComponent>;
  let service: SavedGraphsService;
  let store: GraphStore;
  let toast: Mock;
  let confirm: Mock;

  /** Opens the dialog over graphs already saved under the names given. */
  async function create({ saved = [] as string[], snapshot = (): GraphSnapshot | null => graph } = {}) {
    toast = vi.fn();
    confirm = vi.fn();
    store = memoryGraphStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: GRAPH_STORE, useValue: store },
        { provide: DialogRef, useValue: { close: vi.fn() } },
        { provide: DIALOG_DATA, useFactory: () => ({ snapshot, open: (id: number) => service.openGraph(id) }) },
        { provide: ToastService, useValue: { add: toast } },
        { provide: ConfirmService, useValue: { confirm } }
      ]
    });
    service = TestBed.inject(SavedGraphsService);
    for (const name of saved) await service.save(name, graph);
    fixture = TestBed.createComponent(SavedGraphsDialogComponent);
    fixture.autoDetectChanges();
    await settle();
  }

  /** Lets saves and reads finish, which whenStable alone doesn't wait for. */
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fixture.whenStable();
  }

  const el = (): HTMLElement => fixture.nativeElement;
  const button = (name: string) =>
    [...el().querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!;
  const names = () => [...el().querySelectorAll('tbody td:first-child')].map((cell) => cell.textContent?.trim());
  const nameInput = () => el().querySelector<HTMLInputElement>('#saved-graph-name')!;
  const typeName = async (name: string) => {
    nameInput().value = name;
    nameInput().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const choose = async (file: File) => {
    const input = el().querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    await settle();
  };

  it('saves the graph on screen under the typed name, as it is when Save is pressed', async () => {
    let shown: GraphSnapshot | null = null;
    await create({ snapshot: () => shown });
    expect(el().textContent).toContain('No saved graphs in this browser');
    shown = graph;

    await typeName(' Accel ');
    button('Save').click();
    await settle();

    expect(names()).toEqual(['Accel']);
    expect(nameInput().value).toBe('');
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success', detail: 'Accel' }));
  });

  it('says to load a graph when there is none to save', async () => {
    await create({ snapshot: () => null });
    await typeName('Accel');

    button('Save').click();
    await settle();

    expect(names()).toEqual([]);
    expect(el().textContent).toContain('Load a Run or time range to save its graph');
  });

  it('saves once when Enter is pressed again while saving', async () => {
    await create();
    await typeName('Accel');

    for (let i = 0; i < 2; i++) nameInput().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
    await settle();

    expect(names()).toEqual(['Accel']);
  });

  it('opens several graphs in a row, showing which are open, and closes one pressed again', async () => {
    await create({ saved: ['A', 'B'] });

    button('Open A').click();
    button('Open B').click();
    await settle();

    expect(service.open().map(({ name }) => name)).toEqual(['A', 'B']);
    expect(button('Open A').getAttribute('aria-pressed')).toBe('true');

    button('Open A').click();
    await settle();

    expect(service.open().map(({ name }) => name)).toEqual(['B']);
    expect(button('Open A').getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the list and says why when a graph cannot be opened', async () => {
    await create({ saved: ['A'] });
    vi.spyOn(store, 'file').mockRejectedValue(new Error('Disk error'));

    button('Open A').click();
    await settle();

    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'Disk error' }));
    expect(names()).toEqual(['A']);
  });

  it('deletes a graph once confirmed', async () => {
    await create({ saved: ['A', 'B'] });

    button('Delete A').click();
    expect(names()).toEqual(['B', 'A']);
    confirm.mock.calls[0][0].accept();
    await settle();

    expect(names()).toEqual(['B']);
  });

  it('exports a file that imports as the same graph', async () => {
    await create({ saved: ['A/B'] });
    const urls = vi.fn<(file: Blob) => string>(() => 'blob:graph');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: urls, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    button('Export A/B').click();
    await settle();

    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('A_B.argosgraph');
    vi.unstubAllGlobals();

    await choose(new File([urls.mock.calls[0][0]], 'A_B.argosgraph'));

    expect(names()).toEqual(['A/B', 'A/B']);
  });

  it('refuses a file that is not a saved graph', async () => {
    await create();

    await choose(new File(['{"name":"Pack","topicNames":["a"]}'], 'pack.json'));

    expect(names()).toEqual([]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', summary: 'Import Failed' }));
  });
});
