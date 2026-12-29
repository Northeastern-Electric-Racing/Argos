import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  untracked,
  viewChild
} from '@angular/core';
import { AccordionContent, AccordionGroup, AccordionPanel, AccordionTrigger } from '@angular/aria/accordion';
import { UiAccordionBodyDirective } from 'src/ui/accordion/accordion-body.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { tw } from 'src/ui/recipes/tw';
import CompareComponent from '../compare/compare.component';
import LapsTableComponent from '../laps-table/laps-table.component';
import { MapPageService } from '../map-page.service';

/**
 * The Laps tab's body: what to do until the selected track has a start line, then two sections that open and close
 * independently, Compare over Laps. Laps fills the rest of the sidebar and its laps scroll inside it; on a narrow
 * screen they run on, and the sidebar scrolls. The sections are Angular Aria's accordion, as the Faults page's are, for
 * its keys and ARIA.
 */
@Component({
  selector: 'map-laps-panel',
  templateUrl: './laps-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AccordionGroup,
    AccordionTrigger,
    AccordionPanel,
    AccordionContent,
    UiAccordionBodyDirective,
    UiIconComponent,
    CompareComponent,
    LapsTableComponent
  ],
  host: { class: 'flex flex-1 flex-col' }
})
export default class LapsPanelComponent {
  protected page = inject(MapPageService);
  /**
   * Compare needs a completed lap of this run that can be ticked. It stays while a line is placed from the map's right-click menu, which
   * leaves this tab open, so the laps don't jump.
   */
  protected compareShown = computed(() => this.page.laps().some((lap) => !lap.untimed));
  private focusAfterRender = injectFocusAfterRender();
  private compareHeading = viewChild('compareHeading', { read: ElementRef });
  private comparePanel = viewChild('comparePanel', { read: ElementRef });
  private lapsTrigger = viewChild('lapsTrigger', { read: ElementRef });
  protected readonly emptyLine = tw('m-0 px-5.5 pt-1.5 text-ctrl-sm text-fg-label');
  protected readonly section = {
    // The chevron, pointing down while the section is open, then the name
    heading: tw('m-0 border-b border-solid border-border text-ctrl-sm font-bold'),
    trigger: tw(
      'group/trigger flex h-8.75 cursor-pointer items-center gap-2 px-5.5 text-fg select-none hover:bg-fg/4 focus-visible:focus-ring focus-visible:-outline-offset-2 active:bg-fg/8'
    ),
    chevron: tw('transition-transform duration-150 group-aria-expanded/trigger:rotate-90'),
    comparePanel: tw('border-b border-solid border-border inert:hidden'),
    // The sections' content lines up with their headers, 22px in from each side: 2 more than the accordion body's
    // padding. The laps' 2 are padding, not margin, so a table scrolled across keeps them at its end.
    // Compare stays as wide as in a normal sidebar, so its values stay by their names.
    compareContent: tw('mx-0.5 -mb-0.75 max-w-79'),
    lapsContent: tw('px-0.5'),
    // Laps takes the height Compare leaves, at least a few laps'. contain-size sizes it apart from its laps, so a long
    // run can't stretch it past the sidebar's foot. On a narrow screen it grows with its laps instead, so there's one
    // scroll, the tab's.
    lapsPanel: tw('min-h-40 flex-1 contain-size inert:hidden max-md:min-h-0 max-md:contain-none'),
    // The laps scroll inside the body: down, and sideways once the Topics menu adds more columns than fit. It takes
    // focus so the keyboard can scroll it (it keeps the arrow keys from the accordion), on a narrow screen too, where
    // it still scrolls sideways. relative, so the table's sr-only text scrolls with it: positioned from further out, a
    // lap far down the list would stretch the page past the screen. A box taking focus scrolls clear of the table's
    // titles, which stay at the top. While they scroll sideways its scrollbars show, unlike Argos's others: a mouse has
    // no other way to, and a column that's cut off looks missing.
    lapsBody: tw(
      'relative h-full scroll-pt-8 scrollbar-thumb-fg/35 scrollbar-track-transparent overflow-auto pt-1.5 focus-visible:focus-ring focus-visible:-outline-offset-2 data-scrolls:scrollbar-thin max-md:h-auto'
    )
  };

  constructor() {
    // Compare hides when the run's laps go (a new run). Focus in it moves to the Laps header instead of dropping to
    // <body>; this runs before Compare goes, while focus is still in it.
    effect(() => {
      if (this.compareShown()) return;
      const focused = document.activeElement;
      if (
        untracked(() => [this.compareHeading(), this.comparePanel()].some((part) => part?.nativeElement.contains(focused)))
      )
        this.focusAfterRender(() => this.lapsTrigger()?.nativeElement);
    });
  }
}
