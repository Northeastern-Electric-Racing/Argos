import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { MapPageService } from '../map-page.service';
import { laps, pending, placed } from '../map.testing';
import ViewOptionsComponent from '../view-options/view-options.component';
import ColumnsMenuComponent from './columns-menu.component';

// The sidebar's header: Topics, then View options beside it
@Component({ template: '<map-columns-menu /><map-view-options />', imports: [ColumnsMenuComponent, ViewOptionsComponent] })
class HeaderComponent {}

describe('ColumnsMenuComponent', () => {
  /** The sidebar's header on a map page with track 7 selected, where run 1 has a completed lap, on the Laps tab */
  const setup = async () => {
    vi.spyOn(window, 'fetch').mockImplementation(() => pending);
    TestBed.configureTestingModule({ providers: [MapPageService] });
    const storage = TestBed.inject(Storage);
    storage.setCurrentRunId(1);
    storage.setTracks([placed]);
    const page = TestBed.inject(MapPageService);
    page.selectedTrackId.set(7);
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: {} });
    const fixture = TestBed.createComponent(HeaderComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const trigger = () => fixture.nativeElement.querySelector('button[aria-label="Topics"]') as HTMLButtonElement | null;
    const open = () => trigger()!.getAttribute('aria-expanded') === 'true';
    const panel = () => document.querySelector('[role="dialog"][aria-label="Topics"]');
    /** Opens the menu, unless it's open, and returns each checkbox's name and whether it's checked */
    const read = async () => {
      if (!open()) trigger()!.click();
      await fixture.whenStable();
      return [...panel()!.querySelectorAll('[role="checkbox"]')].map((box) => [
        box.textContent?.trim(),
        box.getAttribute('aria-checked') === 'true'
      ]);
    };
    /** Clicks the checkbox or button named `name`, by its text */
    const choose = async (name: string) => {
      await read();
      const choices = [...panel()!.querySelectorAll('button')];
      choices.find((choice) => choice.textContent?.trim() === name)!.click();
      await fixture.whenStable();
    };
    return { fixture, page, storage, trigger, open, panel, read, choose };
  };

  afterEach(() => document.querySelectorAll('.cdk-overlay-container').forEach((c) => (c.innerHTML = '')));

  it("is an icon button named Topics, with the browser's tooltip, that opens a popover of the same name", async () => {
    const { trigger, panel, read } = await setup();

    expect(trigger()!.title).toBe('Topics');
    expect(trigger()!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(panel()).toBeNull();

    await read();

    expect(panel()).not.toBeNull();
  });

  it('shows on the Laps tab, while Laps is open, once a lap has completed', async () => {
    const { fixture, page, storage, trigger } = await setup();

    page.selectTab('track');
    await fixture.whenStable();
    expect(trigger()).toBeNull();

    page.selectTab('laps');
    page.lapsOpen.set(false);
    await fixture.whenStable();
    expect(trigger()).toBeNull();

    page.lapsOpen.set(true);
    // the first lap of a new run
    storage.setCurrentRunId(2);
    await fixture.whenStable();
    expect(trigger()).toBeNull();
  });

  const names = ['Energy', 'Δ best', 'Wh/km', 'Avg kW', 'SoC at end', 'Max pack °C'];

  it("lists the table's optional columns, Energy and Δ best ticked", async () => {
    const { read } = await setup();

    expect(await read()).toEqual(names.map((name) => [name, name === 'Energy' || name === 'Δ best']));
  });

  it("shows a ticked column at once in its place in the table, whatever order they're ticked in, and hides an unticked one", async () => {
    const { page, choose } = await setup();

    await choose('Max pack °C');
    await choose('Wh/km');
    await choose('Energy');

    expect(page.shownColumns()).toEqual(['delta', 'whPerKm', 'maxPackTemp']);
  });

  it('keeps its order when a column moves in the table, and shows the column there again once hidden', async () => {
    const { page, read, choose } = await setup();
    page.moveColumn('delta', 'energy');

    expect((await read()).map(([name]) => name)).toEqual(names);

    await choose('Δ best');
    expect(page.shownColumns()).toEqual(['energy']);

    await choose('Δ best');
    expect(page.shownColumns()).toEqual(['delta', 'energy']);
  });

  it('stays open as columns are ticked, even as the page loses focus, until a click outside', async () => {
    const { fixture, open, panel, choose } = await setup();

    await choose('Max pack °C');
    await choose('Wh/km');
    expect(open()).toBe(true);

    // As the browser says it when another window takes the focus
    panel()!
      .querySelector('input')!
      .dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    await fixture.whenStable();
    expect(open()).toBe(true);

    document.body.click();
    await fixture.whenStable();
    expect(open()).toBe(false);
  });

  it('goes back to Energy and Δ best, in that order, on Reset to default, and closes', async () => {
    const { page, open, choose } = await setup();
    await choose('SoC at end');
    page.moveColumn('delta', 'energy');
    await choose('Δ best');

    await choose('Reset to default');

    expect(page.shownColumns()).toEqual(['energy', 'delta']);
    expect(open()).toBe(false);
  });

  it('puts the laps back in their default order when the column they are sorted by is hidden', async () => {
    const { page, choose } = await setup();
    page.lapSort.set({ column: 'time', direction: 'ascending' });

    await choose('Energy');

    expect(page.lapSort()).toEqual({ column: 'time', direction: 'ascending' });

    page.lapSort.set({ column: 'delta', direction: 'descending' });
    await choose('Δ best');

    expect(page.lapSort()).toBeNull();

    await choose('SoC at end');
    page.lapSort.set({ column: 'socEnd', direction: 'ascending' });
    await choose('SoC at end');

    expect(page.lapSort()).toBeNull();
  });

  it('moves focus to View options when it hides with focus on it or in its popover, not to the page', async () => {
    const { fixture, storage, trigger, read } = await setup();
    const focused = () => document.activeElement?.getAttribute('aria-label');
    trigger()!.focus();

    // the first lap of a new run
    storage.setCurrentRunId(2);
    await fixture.whenStable();
    expect(focused()).toBe('View options');

    storage.setCurrentRunId(1);
    await fixture.whenStable();
    await read();
    storage.setCurrentRunId(2);
    await fixture.whenStable();
    expect(focused()).toBe('View options');
  });
});
