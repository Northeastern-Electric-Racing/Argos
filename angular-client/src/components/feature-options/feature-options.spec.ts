import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { defineFeature, FeatureOptionsService } from 'src/services/feature-options.service';
import { FeatureHintComponent } from './feature-hint.component';
import { FeatureSwitchComponent } from './feature-switch.component';

/** A second feature, to show what one needs: its options and default, a switch beside each option, and the hint. */
const EXPORT = defineFeature({
  id: 'export',
  defaultOption: 'csv',
  options: { png: { label: 'PNG' }, csv: { label: 'CSV' }, pdf: { label: 'PDF' } }
});

@Component({
  selector: 'export-menu',
  template: `
    @for (option of features.shown(feature); track option.id) {
      <div class="option">{{ option.label }}<feature-switch [feature]="feature" [option]="option.id" /></div>
    }
    <feature-hint [feature]="feature" />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FeatureSwitchComponent, FeatureHintComponent]
})
class ExportMenuComponent {
  protected features = inject(FeatureOptionsService);
  protected feature = EXPORT;
}

describe('feature-switch and feature-hint', () => {
  let fixture: ComponentFixture<ExportMenuComponent>;

  beforeEach(async () => {
    localStorage.clear();
    fixture = TestBed.createComponent(ExportMenuComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  });
  // Spec files in one worker share window (Vitest runs with isolate: false): leave storage empty.
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const el = (): HTMLElement => fixture.nativeElement;
  const shown = () => [...el().querySelectorAll('.option')].map((option) => option.textContent?.trim());
  /** The hint's text; an icon's name is its text, so the buttons' add icons read "add". */
  const hint = () => el().querySelector('feature-hint')!.textContent!.replace(/\s+/g, ' ').replace(/ ?add/g, ' ').trim();
  const named = (name: string) =>
    [...el().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name);
  const press = async (name: string) => {
    named(name)!.focus();
    named(name)!.click();
    await fixture.whenStable();
  };

  it('says nothing while every option is on', () => {
    expect(shown()).toEqual(['PNG', 'CSV', 'PDF']);
    expect(hint()).toBe('');
  });

  it('names the options switched off, each a press away from coming back', async () => {
    await press('Show PNG');
    await press('Show PDF');
    expect(shown()).toEqual(['CSV']);
    expect(hint()).toBe('Switched off: PNG PDF');

    await press('Switch on PNG');
    expect(shown()).toEqual(['PNG', 'CSV']);
    expect(hint()).toBe('Switched off: PDF');
  });

  it('keeps the default, its switch off, and says why, once every option is off', async () => {
    for (const option of ['PNG', 'CSV', 'PDF']) await press(`Show ${option}`);
    expect(shown()).toEqual(['CSV']);
    expect(named('Show CSV')!.getAttribute('aria-checked')).toBe('false');
    expect(el().querySelector('[role=status]')!.textContent).toContain(
      'Every option is switched off, so you still get the default, CSV.'
    );
    expect(hint()).toContain('Switch any back on: PNG PDF');
  });

  it('can switch the default itself back on', async () => {
    for (const option of ['PNG', 'CSV', 'PDF']) await press(`Show ${option}`);
    await press('Show CSV');
    expect(shown()).toEqual(['CSV']);
    expect(hint()).toBe('Switched off: PNG PDF');
  });

  it('keeps focus on the option: from its switch to the button that brings it back, and back to its switch', async () => {
    await press('Show PNG');
    expect(document.activeElement).toBe(named('Switch on PNG'));
    await press('Switch on PNG');
    expect(document.activeElement).toBe(named('Show PNG'));
  });

  it('leaves focus on the switch of the default when that is the last one switched off', async () => {
    for (const option of ['PNG', 'PDF', 'CSV']) await press(`Show ${option}`);
    expect(document.activeElement).toBe(named('Show CSV'));
  });

  it('says so when the browser is not keeping the choices', async () => {
    vi.spyOn(globalThis.Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await press('Show PNG');
    expect(shown()).toEqual(['CSV', 'PDF']);
    expect(hint()).toContain("This browser isn't keeping your choices, so they last until you reload the page.");

    await press('Switch on PNG');
    expect(hint()).toBe('');
  });
});
