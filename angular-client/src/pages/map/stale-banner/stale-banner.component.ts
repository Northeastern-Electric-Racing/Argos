import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { tw } from 'src/ui/recipes/tw';
import { MapPageService } from '../map-page.service';

// How long the live region holds the announcement, as long as a toast stays up: it then clears, so it isn't left saying
// GPS is gone once GPS is back.
const ANNOUNCEMENT_MS = 3_000;

/**
 * The banner over the sidebar's tabs while GPS is stale: for how long, and that the live lap's Δ best is paused. It's on
 * both tabs, as the map is then old whichever is open, and the car turning gray is easy to miss.
 */
@Component({
  selector: 'map-stale-banner',
  templateUrl: './stale-banner.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [UiIconComponent]
})
export default class StaleBannerComponent {
  protected page = inject(MapPageService);
  private announcer = inject(LiveAnnouncer);
  /** What's missing, so the engineer checks the right thing: the car's GPS, or their own connection to scylla */
  protected missing = computed(() => (this.page.connected() ? 'No GPS' : 'No connection'));
  /** How long it has been, in whole seconds, then in minutes, as between runs with the car off */
  protected missingFor = computed(() => {
    const seconds = Math.floor(this.page.gpsStaleForMs() / 1000);
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
  });
  // With a divider that sets it apart from what's under it
  protected readonly row = tw('border-b border-solid border-border px-5.5 pt-3 pb-0.5');
  // In the warn toast's tint and edge: how long GPS has been gone on the left, what that pauses on the right
  protected readonly banner = tw(
    'm-0 flex items-center gap-2 rounded-sm border border-solid border-warn/45 bg-warn/10 px-2 py-1.5 text-ctrl-sm text-fg-label'
  );

  constructor() {
    // Screen readers hear GPS go stale once, through the CDK's live region, as toasts are: a live region on the banner
    // would be read out every second it counts.
    effect(() => {
      if (this.page.gpsStale())
        this.announcer.announce(this.missing() + (untracked(this.page.live) ? ', Δ best paused' : ''), ANNOUNCEMENT_MS);
    });
  }
}
