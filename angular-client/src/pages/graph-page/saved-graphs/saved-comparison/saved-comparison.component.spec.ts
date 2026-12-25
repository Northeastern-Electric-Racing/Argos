import { ComponentFixture, TestBed } from '@angular/core/testing';
import { createSavedOverlay, SavedOverlay } from '../saved-overlay';
import { fakeServer, pointsOf, savedGraph } from '../saved-view.testing';
import SavedComparisonComponent from './saved-comparison.component';

describe('SavedComparisonComponent', () => {
  let fixture: ComponentFixture<SavedComparisonComponent>;
  let overlay: SavedOverlay;

  const before = savedGraph(1, 1_000_000, {
    'MPU/State/Speed': pointsOf([
      [0, 10.123456],
      [1000, 20]
    ]),
    'BMS/Pack/Voltage': pointsOf([
      [0, 400],
      [1000, 390]
    ])
  });
  const after = savedGraph(2, 9_000_000, {
    'MPU/State/Speed': pointsOf([
      [0, 11],
      [1000, 22]
    ])
  });
  const server = fakeServer([before, after]);

  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await fixture.whenStable();
  };

  beforeEach(async () => {
    overlay = createSavedOverlay({ fetchView: server.fetchView, onGone: () => undefined });
    overlay.open(before.graph);
    overlay.open(after.graph);
    overlay.look({ min: 1_000_000, max: 1_001_000, width: 500 });
    fixture = TestBed.createComponent(SavedComparisonComponent);
    fixture.componentRef.setInput('overlay', overlay);
    fixture.autoDetectChanges();
    await settle();
  });

  afterEach(() => overlay.destroy());

  const el = (): HTMLElement => fixture.nativeElement;
  const button = (name: string) =>
    [...el().querySelectorAll('button')].find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent!.trim()).startsWith(name)
    )!;
  /** Each row's name and values, blank ones as ''. */
  const rows = () =>
    [...el().querySelectorAll('tbody tr')].map((row) => [
      row.querySelector('th span span:not([style])')!.textContent,
      ...[...row.querySelectorAll('td:not(:has(input))')].map((cell) => cell.textContent)
    ]);
  const status = () => el().querySelector('p')!.textContent!.trim();

  it('has a row per graph and a column per topic, by its last part and unit', () => {
    const heads = [...el().querySelectorAll('thead th')].map((th) => th.textContent!.replace(/\s+/g, ' ').trim());
    expect(heads).toEqual(['Graph', 'Shift (s)', 'Speed V', 'Voltage V']);
    expect(rows()).toEqual([
      ['Graph 1', '', ''],
      ['Graph 2', '', '—']
    ]);
  });

  it('reads each line’s saved value under the pointer, and its own time', async () => {
    overlay.hover(1_000_100);
    await fixture.whenStable();

    expect(rows()).toEqual([
      ['Graph 1', '10.1235', '400'],
      ['Graph 2', '11', '—']
    ]);
    const [, cell] = el().querySelectorAll('tbody tr:nth-child(2) td');
    expect((cell as HTMLElement).title).toBe(new Date(9_000_000).toLocaleString('en-US'));
  });

  it('hides a topic in every graph from its header, and all or none of them at once', async () => {
    const speed = el().querySelector<HTMLButtonElement>('button[title="Hide MPU/State/Speed"]')!;
    speed.click();
    await fixture.whenStable();
    expect(speed.getAttribute('aria-pressed')).toBe('false');
    expect(speed.title).toBe('Show MPU/State/Speed');
    expect(overlay.lines().map(({ key }) => key)).toEqual(['BMS/Pack/Voltage 0']);

    button('Show Topics').click();
    await fixture.whenStable();
    expect(overlay.lines().length).toBe(3);
    button('Hide Topics').click();
    await fixture.whenStable();
    expect(overlay.lines().length).toBe(0);
    expect(status()).toBe('Every topic is hidden');
  });

  it('shifts a graph by seconds, and back when the field is emptied', () => {
    const field = el().querySelector<HTMLInputElement>('input[aria-label="Shift Graph 2 by seconds"]')!;
    const type = (value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('change'));
    };

    type('1.25');
    expect(overlay.graphs().map(({ nudgeMs }) => nudgeMs)).toEqual([0, 1250]);
    type('');
    expect(overlay.graphs()[1].nudgeMs).toBe(0);
  });

  it('colors the rows by graph or the columns by topic', async () => {
    const swatches = (within: string) => el().querySelectorAll(`${within} span[style*="background"]`).length;
    expect([swatches('tbody'), swatches('thead')]).toEqual([2, 0]);

    button('Topic').click();
    await fixture.whenStable();

    expect(overlay.colorBy()).toBe('topic');
    expect([swatches('tbody'), swatches('thead')]).toEqual([0, 2]);
  });

  it('closes a graph, moving focus to the next one’s button', async () => {
    button('Close Graph 1').focus();
    button('Close Graph 1').click();
    await fixture.whenStable();

    expect(rows().map(([name]) => name)).toEqual(['Graph 2']);
    expect(document.activeElement).toBe(button('Close Graph 2'));
  });

  it('says whether every saved point in view is drawn, and how many are loaded', () => {
    expect(status()).toBe('Every saved point in view · 6 of 6 points loaded');
  });

  it('says it is loading only once that has taken a while, and why detail is missing', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    let answer!: (response: Response) => void;
    const slow = createSavedOverlay({
      fetchView: () => new Promise((resolve) => (answer = resolve)),
      onGone: () => undefined
    });
    onTestFinished(slow.destroy);
    slow.open(before.graph);
    fixture.componentRef.setInput('overlay', slow);
    slow.look({ min: 1_000_000, max: 1_001_000, width: 500 });
    await vi.advanceTimersByTimeAsync(200);
    expect(status()).not.toContain('Loading');
    await vi.advanceTimersByTimeAsync(100);
    expect(status()).toBe('Loading detail… · 0 of 4 points loaded');

    answer(new Response('The argos database is unavailable', { status: 503 }));
    await vi.advanceTimersByTimeAsync(1);

    expect(status()).toBe('Showing less detail: The argos database is unavailable. Trying again…');
    expect(el().querySelector('p')!.getAttribute('role')).toBe('alert');
  });

  it('offers to start the graphs now only with live data', async () => {
    const startNow = vi.fn();
    fixture.componentInstance.startNow.subscribe(startNow);
    expect(button('Start at Now')).toBeUndefined();

    fixture.componentRef.setInput('live', true);
    await fixture.whenStable();
    button('Start at Now').click();

    expect(startNow).toHaveBeenCalledOnce();
  });
});
