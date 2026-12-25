import { ComponentFixture, TestBed } from '@angular/core/testing';
import { toPoints } from './graph-levels.utils';
import { fakeIndexedDb } from './indexed-db.testing';
import { OpenGraphsBarComponent } from './open-graphs-bar.component';
import { SavedGraphsService } from './saved-graphs.service';

const line = (topic: string, x: number) => ({ topic, unit: '', index: 0, points: toPoints([{ x, y: 1 }]) });

describe('OpenGraphsBarComponent', () => {
  let fixture: ComponentFixture<OpenGraphsBarComponent>;
  let service: SavedGraphsService;

  beforeEach(async () => {
    const disk = fakeIndexedDb();
    vi.stubGlobal('indexedDB', disk.indexedDB);
    vi.stubGlobal('IDBKeyRange', disk.IDBKeyRange);
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [SavedGraphsService] });
    service = TestBed.inject(SavedGraphsService);
    for (const name of ['Run A', 'Run B']) {
      await service.save({ name, source: name, lines: [line('Speed', 1_000), line('Volts', 1_000)] });
    }
    fixture = TestBed.createComponent(OpenGraphsBarComponent);
  });
  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  const idOf = (name: string) => service.graphs().find((graph) => graph.name === name)!.id;
  const open = async (...names: string[]) => {
    await service.openGraphs(names.map(idOf));
    // Twice: ngModel hands the select its value after the first render
    for (let i = 0; i < 2; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
    }
  };
  const host = () => fixture.nativeElement as HTMLElement;
  const button = (name: string) =>
    [...host().querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name
    );
  const click = (name: string) => {
    button(name)!.click();
    fixture.detectChanges();
  };

  it('shows whose color is whose, once there are several graphs to tell apart', async () => {
    await open('Run A');
    expect(host().querySelector('li [aria-hidden="true"][style]')).toBeNull();
    expect(button('Color by Graph')).toBeUndefined();

    await open('Run B');

    const colors = [...host().querySelectorAll<HTMLElement>('li span[style]')].map((swatch) => swatch.style.backgroundColor);
    expect(new Set(colors).size).toBe(2);

    click('Color by Graph');
    expect(host().querySelectorAll('li span[style]').length).toBe(0);
    expect(button('Color by Graph')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('highlights a graph and closes one', async () => {
    await open('Run A', 'Run B');

    click('Run B');
    expect(service.highlighted()).toBe(idOf('Run B'));
    expect(button('Run B')!.getAttribute('aria-pressed')).toBe('true');

    click('Close Run B');
    expect(service.open().map(({ graph }) => graph.name)).toEqual(['Run A']);
  });

  it("says whose times the axis shows when the graphs' own differ", async () => {
    await open('Run B', 'Run A');
    const status = () => host().querySelector('[role="status"]')!.textContent!.trim();
    expect(status()).toBe("Times are Run B's");

    click('Line Up Starts');

    expect(status()).toBe('');
    expect(service.liningUp()).toBe(false);
  });

  it('offers to restart live lines, not to line up, in real time', async () => {
    const restart = vi.fn();
    fixture.componentRef.setInput('restartLive', restart);
    await open('Run A', 'Run B');

    expect(button('Line Up Starts')).toBeUndefined();
    click('Restart from Now');

    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('compares one topic, picked from those the open graphs have', async () => {
    await open('Run A', 'Run B');
    const select = host().querySelector<HTMLElement>('[role="combobox"]')!;
    expect(select.getAttribute('aria-label')).toBe('Topic to compare');
    expect(select.textContent).toContain('All Topics');

    select.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((option) => option.textContent!.replace('check', '').trim())).toEqual([
      'All Topics',
      'Speed',
      'Volts'
    ]);
    options[2].click();
    await fixture.whenStable();

    expect(service.lines().map(({ key }) => key)).toEqual(['Volts 0', 'Volts 0']);
  });
});
