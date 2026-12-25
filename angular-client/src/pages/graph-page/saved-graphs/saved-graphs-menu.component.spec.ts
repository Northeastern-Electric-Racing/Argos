import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConfirmOptions, ConfirmService } from 'src/ui/confirm/confirm.service';
import { toPoints } from './graph-levels.utils';
import { fakeIndexedDb } from './indexed-db.testing';
import { GraphToSave, parseSavedGraphFile, savedGraphFileParts } from './saved-graph.utils';
import { SavedGraphsMenuComponent } from './saved-graphs-menu.component';
import { SavedGraphsService } from './saved-graphs.service';

const T0 = new Date(2026, 10, 14, 10, 4).getTime();
const graph = (name: string): GraphToSave => ({
  name,
  source: 'Run #12',
  lines: [
    {
      topic: 'BMS/Volts',
      unit: 'V',
      index: 0,
      points: toPoints([
        { x: T0, y: 1.5 },
        { x: T0 + 10, y: 2.5 }
      ])
    }
  ]
});

describe('SavedGraphsMenuComponent', () => {
  let fixture: ComponentFixture<SavedGraphsMenuComponent>;
  let service: SavedGraphsService;
  let onScreen: Omit<GraphToSave, 'name'> | null;

  beforeEach(() => {
    const disk = fakeIndexedDb();
    vi.stubGlobal('indexedDB', disk.indexedDB);
    vi.stubGlobal('IDBKeyRange', disk.IDBKeyRange);
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [SavedGraphsService] });
    service = TestBed.inject(SavedGraphsService);
    onScreen = null;
  });
  afterEach(() => {
    fixture?.destroy();
    vi.unstubAllGlobals();
  });

  async function openMenu(): Promise<void> {
    fixture = TestBed.createComponent(SavedGraphsMenuComponent);
    fixture.componentRef.setInput('snapshot', () => onScreen);
    fixture.detectChanges();
    trigger().click();
    await settle();
  }
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fixture.detectChanges();
  }
  const trigger = () => (fixture.nativeElement as HTMLElement).querySelector('button')!;
  const panel = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const button = (name: string) =>
    [...panel().querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name
    )!;
  const rows = () => [...panel().querySelectorAll('li')].map((row) => row.textContent!.replace(/\s+/g, ' ').trim());

  it('saves the graph on screen under its own name unless given another, and lists it', async () => {
    onScreen = graph('');
    await openMenu();
    const name = panel().querySelector<HTMLInputElement>('#saved-graph-name')!;
    expect(name.value).toBe('Run #12');

    name.value = 'Endurance';
    name.dispatchEvent(new Event('input'));
    button('Save').click();
    await settle();

    expect(rows().length).toBe(1);
    expect(rows()[0]).toMatch(/^Endurance ?Nov 14, 2026, 10:04 AM · 1 topic · 2 points · 1 KB/);
  });

  it('says what to do when there is nothing to save', async () => {
    await openMenu();

    expect(button('Save').disabled).toBe(true);
    const name = panel().querySelector('#saved-graph-name')!;
    expect(panel().querySelector(`#${name.getAttribute('aria-describedby')}`)!.textContent).toContain('Load a Run');
  });

  it('opens and closes a graph with its switch', async () => {
    await service.save(graph('Run A'));
    await openMenu();

    button('Show Run A').click();
    await settle();
    expect(service.open().map((open) => open.graph.name)).toEqual(['Run A']);
    expect(button('Show Run A').getAttribute('aria-checked')).toBe('true');

    button('Show Run A').click();
    await settle();
    expect(service.open()).toEqual([]);
  });

  it('deletes a graph only once confirmed, then keeps the focus in the menu', async () => {
    await service.save(graph('Run A'));
    let asked: ConfirmOptions | undefined;
    vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockImplementation((options) => (asked = options));
    await openMenu();

    button('Delete Run A').click();
    expect(asked?.message).toContain('"Run A"');
    expect(service.graphs().length).toBe(1);

    asked!.accept!();
    await settle();
    expect(service.graphs()).toEqual([]);
    expect(document.activeElement).toBe(button('Import File'));
  });

  it("imports one of #861's exported files", async () => {
    await openMenu();
    const input = panel().querySelector<HTMLInputElement>('input[type="file"]')!;
    const text = savedGraphFileParts({ id: 9, savedAt: 1, ...graph('From another laptop') }).join('');
    Object.defineProperty(input, 'files', { value: [{ text: async () => text }] });

    input.dispatchEvent(new Event('change'));
    await settle();

    expect(rows()[0]).toMatch(/^From another laptop/);
    const [{ points }] = (await fileLines())!;
    expect([...points.values]).toEqual([1.5, 2.5]);
  });

  /** The first saved graph's lines, read back from disk through its export. */
  async function fileLines() {
    const blobs: Blob[] = [];
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = (blob: Blob) => (blobs.push(blob), 'blob:graph');
        static override revokeObjectURL = vi.fn();
      }
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    button('Export From another laptop').click();
    await settle();
    return parseSavedGraphFile(await blobs[0].text())?.lines;
  }
});
