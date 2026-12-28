import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { tw } from 'src/ui/recipes/tw';
import { TickedLap } from '../map-page.service';

/**
 * A ticked lap's name, heading its column in Compare and the hover readout: its line in small, solid for the focus and
 * dashed for the ghost as the map draws them, then "Lap N", and the live lap's red dot, which screen readers hear as
 * "(live)"
 */
@Component({
  selector: 'map-lap-label',
  templateUrl: './lap-label.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // align-top, as on the baseline the swatch sets the name a pixel lower than the other headings
  host: { class: 'inline-flex items-center gap-1 align-top' }
})
export default class LapLabelComponent {
  ticked = input.required<TickedLap>();
  swatch = input.required<'focus' | 'ghost'>();
  protected readonly swatchClass = {
    focus: tw('h-1.25 w-3.5 rounded-full bg-fg'),
    ghost: tw('w-3.5 border-t-2 border-dashed border-fg')
  };
  protected readonly liveDotClass = tw('size-1.5 rounded-full bg-accent');
}
