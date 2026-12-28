import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { tw } from 'src/ui/recipes/tw';
import LapsTableComponent from '../laps-table/laps-table.component';
import { MapPageService } from '../map-page.service';

/**
 * The Laps tab's body: what to do until the selected track has a start line, then its laps, which fill the rest of the
 * sidebar and scroll inside it; on a narrow screen they run on, and the sidebar scrolls
 */
@Component({
  selector: 'map-laps-panel',
  templateUrl: './laps-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LapsTableComponent],
  host: { class: 'flex min-h-0 flex-1 flex-col' }
})
export default class LapsPanelComponent {
  protected page = inject(MapPageService);
  protected readonly emptyLine = tw('m-0 px-5.5 pt-1.5 text-ctrl-sm text-fg-label');
  // The laps scroll inside the body: down, and sideways once the Topics menu adds more columns than fit. It takes focus
  // so the keyboard can scroll it. contain-size sizes it apart from its laps, so a long run can't stretch it past the
  // sidebar's foot; on a narrow screen it grows with them, so there's one scroll, the tab's. relative, so the table's
  // sr-only text scrolls with it: positioned from further out, a lap far down the list would stretch the page past the
  // screen. While they scroll sideways its scrollbars show, unlike Argos's others: a mouse has no other way to, and a
  // column that's cut off looks missing.
  protected readonly lapsBody = tw(
    'relative min-h-40 flex-1 scrollbar-thumb-fg/35 scrollbar-track-transparent overflow-auto px-5 pt-1.5 contain-size focus-visible:focus-ring focus-visible:-outline-offset-2 data-scrolls:scrollbar-thin max-md:min-h-0 max-md:contain-none'
  );
}
