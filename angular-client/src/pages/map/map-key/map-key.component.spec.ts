import { TestBed } from '@angular/core/testing';
import { lap1, lap2, lateBraking, setup, steady } from '../color-by.testing';
import { tick } from '../map.testing';
import MapKeyComponent from './map-key.component';

/** An element's words, each element's apart, as they read */
const words = (element: HTMLElement) => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const found: string[] = [];
  while (walker.nextNode()) found.push(walker.currentNode.textContent?.trim() ?? '');
  return found.filter(Boolean).join(' ') || null;
};

/** The key over the map page set up as `setup` has it */
const shown = async (options: Parameters<typeof setup>[0]) => {
  const page = await setup(options);
  const fixture = TestBed.createComponent(MapKeyComponent);
  await fixture.whenStable();
  const element: HTMLElement = fixture.nativeElement;
  return {
    page,
    fixture,
    text: () => words(element),
    bar: () => element.querySelector<HTMLElement>('[style*="linear-gradient"]')?.style.backgroundImage
  };
};

describe('MapKeyComponent', () => {
  it("shows one lap's Color by scale: its title, its bar and five ticks, the unit on the last", async () => {
    const { text, bar } = await shown({ ticked: [lap2.startMs] });

    expect(text()).toBe('Speed 0 25 50 75 100 km/h');
    expect(bar()).toBe(
      'linear-gradient(to right, rgb(140, 124, 230) 0%, rgb(78, 155, 214) 25%, rgb(45, 179, 154) 50%, rgb(134, 207, 78) 75%, rgb(253, 231, 37) 100%)'
    );
  });

  it('shows the difference scale while comparing, signed, its ends worded by the focus lap', async () => {
    const { text } = await shown({ ticked: [lap1.startMs, lap2.startMs] });

    expect(text()).toBe('Speed Δ -50 -25 0 +25 +50 km/h ← lap 2 slower lap 2 faster →');
  });

  it("marks the difference scale's ends as at most and at least, once some of the lap is past them", async () => {
    const { text } = await shown({ ticked: [steady.startMs, lateBraking.startMs], runLaps: [steady, lateBraking] });

    expect(text()).toContain('≤-1 -0.5 0 +0.5 ≥+1 km/h');
  });

  it('shows no scale while Color by is Off, and no key with nothing ticked', async () => {
    const { page, fixture, text } = await shown({ ticked: [lap2.startMs], colorBy: 'off' });

    expect(text()).toBeNull();

    page.colorBy.set('speed');
    tick(page, []);
    await fixture.whenStable();

    expect(text()).toBeNull();
  });
});
