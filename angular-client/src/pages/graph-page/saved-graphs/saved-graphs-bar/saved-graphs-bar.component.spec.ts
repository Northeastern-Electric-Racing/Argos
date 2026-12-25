import { ComponentFixture, TestBed } from '@angular/core/testing';
import { syntheticRun } from 'src/pages/overlay-bench/synthetic-run.utils';
import { createOpenSavedGraphs } from '../open-saved-graphs';
import { timeColumn, valueColumn } from '../packed-columns.utils';
import { SavedGraph } from '../saved-graph-file.utils';
import SavedGraphsBarComponent from './saved-graphs-bar.component';

const run = (id: number): SavedGraph => ({
  name: `Run ${id}`,
  source: `Run #${id}`,
  savedAt: 0,
  series: syntheticRun(id, 1_000)
    .slice(0, 2)
    .map(({ topic, unit, times, values }) => ({
      topic,
      unit,
      lines: [{ times: timeColumn(times), values: valueColumn(values) }]
    }))
});

describe('SavedGraphsBarComponent', () => {
  let fixture: ComponentFixture<SavedGraphsBarComponent>;
  const saved = () => fixture.componentInstance.saved();
  const host = () => fixture.nativeElement as HTMLElement;
  /** A button's accessible name: its label, or its text without its icons' ligatures. */
  const nameOf = (candidate: HTMLElement) => {
    const visible = candidate.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('[aria-hidden]').forEach((icon) => icon.remove());
    return candidate.getAttribute('aria-label') ?? visible.textContent.trim();
  };
  const button = (name: string) =>
    Array.from(host().querySelectorAll('button')).find((candidate) => nameOf(candidate) === name)!;
  const press = async (name: string) => {
    button(name).click();
    await fixture.whenStable();
  };
  const pressed = (name: string) => button(name).getAttribute('aria-pressed');
  const swatch = (name: string) => button(name).querySelector<HTMLElement>('[data-swatch]')?.style.backgroundColor ?? '';

  beforeEach(async () => {
    fixture = TestBed.createComponent(SavedGraphsBarComponent);
    document.body.appendChild(host());
    const open = createOpenSavedGraphs();
    open.add([1, 2, 3].map((id) => ({ graph: run(id), bytes: 1_500_000 })));
    fixture.componentRef.setInput('saved', open);
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  it('takes no room with no saved graph open', async () => {
    saved()
      .graphs()
      .forEach(({ id }) => saved().close(id));
    await fixture.whenStable();

    expect(host().querySelector('button')).toBeNull();
    expect(host().textContent.trim()).toBe('');
  });

  it('says how much is open', () => {
    expect(host().querySelector('[role="status"]')!.textContent.trim()).toBe('3 graphs, 600 points, 4.5 MB');
  });

  it('hides and shows a graph', async () => {
    expect(pressed('Run 2')).toBe('true');
    await press('Run 2');

    expect(pressed('Run 2')).toBe('false');
    expect(saved().series().length).toBe(2);
  });

  it('closes a graph, moving focus to the one that takes its place', async () => {
    await press('Close Run 2');
    expect(
      saved()
        .graphs()
        .map(({ name }) => name)
    ).toEqual(['Run 1', 'Run 3']);
    expect(document.activeElement).toBe(button('Close Run 3'));

    await press('Close Run 3');
    expect(document.activeElement).toBe(button('Close Run 1'));
  });

  it('closes them all, or the last, and asks for the focus to move on', async () => {
    const allClosed = vi.fn();
    fixture.componentInstance.allClosed.subscribe(allClosed);
    await press('Close All');
    expect(saved().graphs()).toEqual([]);
    expect(allClosed).toHaveBeenCalledTimes(1);

    saved().add([{ graph: run(4), bytes: 10 }]);
    await fixture.whenStable();
    expect(button('Close All')).toBeUndefined();
    await press('Close Run 4');
    expect(allClosed).toHaveBeenCalledTimes(2);
  });

  it("keys the graphs' colors while one topic shows, and the topics' once several do", async () => {
    const [first] = saved().graphs();
    const probe = document.createElement('i');
    probe.style.backgroundColor = first.color;
    expect(swatch('Run 1')).toBe(probe.style.backgroundColor);
    expect(swatch('Pack/Voltage')).toBe('');

    fixture.componentRef.setInput('topicColors', new Map([['BMS/Pack/Current 0', 'rgb(1, 2, 3)']]));
    await press('Pack/Current');

    expect(pressed('Pack/Current')).toBe('true');
    expect(swatch('Run 1')).toBe('');
    expect(swatch('Pack/Current')).toBe('rgb(1, 2, 3)');
  });

  it('shows all topics, then only the first', async () => {
    await press('All Topics');
    expect([...saved().shownTopics()]).toEqual(['BMS/Pack/Voltage', 'BMS/Pack/Current']);
    expect(pressed('All Topics')).toBe('true');

    await press('All Topics');
    expect([...saved().shownTopics()]).toEqual(['BMS/Pack/Voltage']);
  });

  it("switches between lined-up starts and the graphs' own times, except over live data, which restarts them", async () => {
    await press('Starts Lined Up');
    expect(saved().atOwnTimes()).toBe(true);
    expect(button('Own Times')).toBeTruthy();

    const restarted = vi.fn();
    fixture.componentInstance.restart.subscribe(restarted);
    fixture.componentRef.setInput('live', true);
    await fixture.whenStable();
    expect(button('Own Times')).toBeUndefined();
    await press('Restart From Now');
    expect(restarted).toHaveBeenCalledTimes(1);
  });
});
