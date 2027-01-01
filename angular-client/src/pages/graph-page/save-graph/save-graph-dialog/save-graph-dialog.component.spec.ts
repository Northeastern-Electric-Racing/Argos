import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { signal } from '@angular/core';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { FeatureFlag, FeatureFlagService } from 'src/services/feature-flag.service';
import type { GraphSource } from '../saved-graph.utils';
import { SaveGraphDialogComponent } from './save-graph-dialog.component';

const OPTIONS: FeatureFlag[] = ['save-link', 'save-file', 'save-image', 'save-server'];

const hasData = signal(true);
const graph: GraphSource = {
  hasData,
  toSavedGraph: () => ({
    source: 'Run #3',
    multipleYAxes: false,
    yMin: null,
    yMax: null,
    series: [{ topic: 'V', index: 0, points: [{ x: 0, y: 1 }] }]
  }),
  toImage: async () => undefined
};

describe('SaveGraphDialogComponent', () => {
  let fixture: ComponentFixture<SaveGraphDialogComponent>;
  let flags: FeatureFlagService;
  let close: Mock;
  let fetchMock: Mock;

  async function open(off: FeatureFlag[] = [], deferBlockBehavior = DeferBlockBehavior.Playthrough) {
    localStorage.setItem('argos.flagsOff', JSON.stringify(off));
    close = vi.fn();
    fetchMock = vi.fn(() => Promise.resolve(new Response('[]')));
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({
      deferBlockBehavior,
      providers: [
        { provide: DialogRef, useValue: { close } },
        { provide: DIALOG_DATA, useValue: { graph } }
      ]
    });
    flags = TestBed.inject(FeatureFlagService);
    fixture = TestBed.createComponent(SaveGraphDialogComponent);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const el = (): HTMLElement => fixture.nativeElement;
  /** The options built, by selector (which is each one's flag), in page order. */
  const built = () =>
    [...el().querySelectorAll(OPTIONS.join())].map((option) => option.tagName.toLowerCase()) as FeatureFlag[];
  /** Waits until these options, and no others, are built: a @defer block's option comes a moment after its flag. */
  const showsOnly = (options: FeatureFlag[]) => vi.waitFor(() => expect(built()).toEqual(options));
  const button = (label: string) =>
    [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
  const switchFor = (name: string) => {
    const label = [...el().querySelectorAll('label')].find((l) => l.textContent?.trim() === name)!;
    return el().querySelector<HTMLButtonElement>(`[role=switch]#${label.htmlFor}`)!;
  };
  const text = () => el().textContent!.replace(/\s+/g, ' ');

  it('builds every option while all are on', async () => {
    await open();

    await showsOnly(OPTIONS);
    expect(text()).toContain('All 4 ways to save are on');
  });

  it('never loads or builds a switched-off option', async () => {
    await open(['save-image', 'save-server'], DeferBlockBehavior.Manual);

    // A block exists, to load its option, only for the two still on
    expect(await fixture.getDeferBlocks()).toHaveLength(2);
    expect(built()).toEqual([]);
    expect(text()).toContain('2 of 4 ways to save are on');
  });

  it('asks scylla-server for nothing while its option is off', async () => {
    await open(['save-server']);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows an option once it is switched on, and removes it once it is switched off again', async () => {
    await open(['save-link']);
    await showsOnly(['save-file', 'save-image', 'save-server']);
    button('Choose Options').click();
    await fixture.whenStable();
    expect(switchFor('Link').getAttribute('aria-checked')).toBe('false');

    switchFor('Link').click();
    await showsOnly(OPTIONS);
    expect(flags.isOn('save-link')).toBe(true);

    switchFor('Link').click();
    await showsOnly(['save-file', 'save-image', 'save-server']);
    expect(flags.isOn('save-link')).toBe(false);
  });

  it('opens on the switches, and says what to do, when every option is off', async () => {
    await open(OPTIONS);

    expect(built()).toEqual([]);
    expect(text()).toContain('Every way to save is switched off');
    expect(button('Choose Options').getAttribute('aria-expanded')).toBe('true');

    switchFor('File').click();
    await showsOnly(['save-file']);
    expect(text()).not.toContain('Every way to save is switched off');
  });

  it('says why saving is not possible while the graph is empty', async () => {
    hasData.set(false);
    await open();
    expect(text()).toContain('no data on the graph to save');

    hasData.set(true);
    await fixture.whenStable();
    expect(text()).not.toContain('no data on the graph to save');
  });

  it('says when the browser cannot keep the choices', async () => {
    await open();
    button('Choose Options').click();
    await fixture.whenStable();
    expect(text()).not.toContain("can't keep these choices");
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    switchFor('Link').click();

    await showsOnly(['save-file', 'save-image', 'save-server']);
    expect(text()).toContain("can't keep these choices");
  });

  it("says an option is loading, then that it couldn't, leaving the others usable", async () => {
    await open(['save-link', 'save-image', 'save-server'], DeferBlockBehavior.Manual);
    const [file] = await fixture.getDeferBlocks();

    await file.render(DeferBlockState.Loading);
    expect(el().querySelector('save-option[role=status]')!.textContent).toMatch(/File.*Loading…/s);

    await file.render(DeferBlockState.Error);
    expect(el().querySelector('[role=alert]')!.textContent).toContain("couldn't load");
    expect(button('Reload Page')).toBeDefined();
    expect(button('Choose Options').disabled).toBe(false);
  });

  it('reloads the page to try a failed option again, but not while the server cannot be reached', async () => {
    await open(['save-link', 'save-image', 'save-server'], DeferBlockBehavior.Manual);
    const reload = vi.spyOn(fixture.componentInstance as unknown as { reloadPage: () => void }, 'reloadPage');
    reload.mockImplementation(() => undefined);
    const [file] = await fixture.getDeferBlocks();
    await file.render(DeferBlockState.Error);

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    button('Reload Page').click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await fixture.whenStable();
    expect(reload).not.toHaveBeenCalled();

    button('Reload Page').click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('closes with the graph an option opened', async () => {
    await open(['save-link', 'save-image', 'save-server']);
    await showsOnly(['save-file']);
    const input = el().querySelector<HTMLInputElement>('save-file input[type=file]')!;
    const saved = JSON.stringify({ format: 'argos-graph', version: 1, source: 'Run #9', series: [] });
    Object.defineProperty(input, 'files', { value: [new File([saved], 'run-9.json')] });

    input.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(close).toHaveBeenCalledWith(expect.objectContaining({ source: 'Run #9' })));
  });
});
