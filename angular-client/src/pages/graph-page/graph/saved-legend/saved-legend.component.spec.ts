import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SavedGraph } from '../saved-chart.utils';
import { SavedLegendComponent } from './saved-legend.component';

const graph = (id: string, name: string): SavedGraph => ({ id, name, series: [] });
const GRAPHS = [graph('a', 'Soft springs'), graph('b', 'Stiff springs')];

describe('SavedLegendComponent', () => {
  let fixture: ComponentFixture<SavedLegendComponent>;
  const buttons = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));

  beforeEach(() => {
    fixture = TestBed.createComponent(SavedLegendComponent);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    fixture.componentRef.setInput('graphs', GRAPHS);
    fixture.componentRef.setInput('hidden', new Set(['b']));
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('has a toggle per saved graph, with its letter and name, pressed while the graph is shown', () => {
    expect(buttons().map((button) => button.querySelector('text')?.textContent?.trim())).toEqual(['A', 'B']);
    expect(buttons().map((button) => button.querySelector('span')?.textContent)).toEqual(['Soft springs', 'Stiff springs']);
    expect(buttons().map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
  });

  it('asks to toggle the saved graph clicked', () => {
    const toggled = vi.fn();
    fixture.componentInstance.toggled.subscribe(toggled);

    buttons()[1].click();

    expect(toggled.mock.calls).toEqual([['b']]);
  });

  it('brings a saved graph forward under the mouse, but not under a finger', () => {
    const spotlight = vi.fn();
    fixture.componentInstance.spotlight.subscribe(spotlight);

    buttons()[0].dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
    expect(spotlight).not.toHaveBeenCalled();

    buttons()[0].dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    buttons()[0].dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    expect(spotlight.mock.calls).toEqual([['a'], [undefined]]);
  });

  it('brings a saved graph forward on keyboard focus, until focus leaves it', () => {
    const spotlight = vi.fn();
    fixture.componentInstance.spotlight.subscribe(spotlight);
    const [first] = buttons();
    vi.spyOn(first, 'matches').mockImplementation((selector) => selector === ':focus-visible');

    first.focus();
    first.blur();

    expect(spotlight.mock.calls).toEqual([['a'], [undefined]]);
  });

  it('brings nothing forward on focus from a click', () => {
    const spotlight = vi.fn();
    fixture.componentInstance.spotlight.subscribe(spotlight);
    const [first] = buttons();
    vi.spyOn(first, 'matches').mockReturnValue(false);

    first.focus();

    expect(spotlight).not.toHaveBeenCalled();
  });
});
