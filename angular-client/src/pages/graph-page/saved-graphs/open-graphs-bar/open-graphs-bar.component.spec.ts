import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GRAPH_STORE } from '../graph-store';
import { memoryGraphStore } from '../memory-graph-store.testing';
import { SavedGraphsService } from '../saved-graphs.service';
import { OpenGraphsBarComponent } from './open-graphs-bar.component';

describe('OpenGraphsBarComponent', () => {
  let fixture: ComponentFixture<OpenGraphsBarComponent>;
  let service: SavedGraphsService;

  async function create(names: string[]) {
    TestBed.configureTestingModule({ providers: [{ provide: GRAPH_STORE, useValue: memoryGraphStore() }] });
    service = TestBed.inject(SavedGraphsService);
    const line = { topic: 'Speed', unit: '', index: 0, times: Float64Array.from([0, 1]), values: Float64Array.from([0, 1]) };
    for (const name of names) await service.openGraph((await service.save(name, { source: '', lines: [line] })).id);
    fixture = TestBed.createComponent(OpenGraphsBarComponent);
    await fixture.whenStable();
  }

  const el = (): HTMLElement => fixture.nativeElement;
  const button = (name: string) =>
    [...el().querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!;
  const detail = async (drawn: number, saved: number) => {
    fixture.componentRef.setInput('draw', { totalMs: 0, chartMs: 0, drawn, saved });
    await fixture.whenStable();
    return el().querySelector('[data-detail]')!.textContent!.trim();
  };

  it('hides a graph, and shows it again, from its name', async () => {
    await create(['A', 'B']);

    button('A').click();
    await fixture.whenStable();
    expect(button('A').getAttribute('aria-pressed')).toBe('false');
    expect(service.open()[0].hidden).toBe(true);

    button('A').click();
    await fixture.whenStable();
    expect(button('A').getAttribute('aria-pressed')).toBe('true');
  });

  it('closes a graph', async () => {
    await create(['A', 'B']);

    button('Close A').click();
    await fixture.whenStable();

    expect(service.open().map(({ name }) => name)).toEqual(['B']);
    expect(button('A')).toBeUndefined();
  });

  it("shows each graph's color when its lines are drawn in it", async () => {
    await create(['A', 'B']);
    const swatches = () => el().querySelectorAll('span[aria-hidden]').length;
    expect(swatches()).toBe(0);

    fixture.componentRef.setInput('colored', true);
    await fixture.whenStable();

    expect(swatches()).toBe(2);
  });

  it('says how much of the saved data is on screen', async () => {
    await create(['A']);

    expect(await detail(5_000, 260_000)).toBe('About 1 in 52 points shown, peaks kept. Zoom in for all.');
    expect(await detail(900, 1_000)).toBe('About 1 in 2 points shown, peaks kept. Zoom in for all.');
    expect(await detail(1_000, 1_000)).toBe('Every saved point shown');

    button('A').click();
    expect(await detail(1_000, 1_000)).toBe('');
  });

  it('offers to start from now only for live data', async () => {
    await create(['A']);
    const started = vi.fn();
    fixture.componentInstance.startFromNow.subscribe(started);
    expect(button('Start From Now')).toBeUndefined();

    fixture.componentRef.setInput('live', true);
    await fixture.whenStable();
    button('Start From Now').click();

    expect(started).toHaveBeenCalledTimes(1);
  });
});
