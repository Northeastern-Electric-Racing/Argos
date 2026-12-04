import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal, DestroyRef } from '@angular/core';
import HalfGaugeComponent from 'src/components/half-gauge/half-gauge.component';
import { InfoBackgroundComponent } from 'src/components/info-background/info-background.component';
import { GaugeStatComponent } from 'src/components/gauge-stat/gauge-stat.component';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import SessionsPanelComponent from './sessions-panel/sessions-panel.component';
import TimerHeroComponent from './timer-hero/timer-hero.component';
import SessionSummaryComponent from './session-summary/session-summary.component';
import LapsTableComponent from './laps-table/laps-table.component';
import { gridTileClass, tileGridClass } from 'src/ui/recipes/grid';

@Component({
  selector: 'lap-timer-page',
  templateUrl: './lap-timer-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    HalfGaugeComponent,
    InfoBackgroundComponent,
    GaugeStatComponent,
    SessionsPanelComponent,
    TimerHeroComponent,
    SessionSummaryComponent,
    LapsTableComponent
  ]
})
export default class LapTimerPageComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);

  protected readonly grid = tileGridClass();
  /** The grid's tiles (columns × rows), as mat-grid-tile drew them: the card centred, anything larger clipped. */
  protected readonly tiles = {
    sessions: gridTileClass(6, 8),
    hero: gridTileClass(3, 9),
    summary: gridTileClass(1, 9),
    speed: gridTileClass(2, 5),
    stat: gridTileClass(1, 4),
    laps: gridTileClass(6, 22)
  } as const;

  readonly liveSpeed = signal(0);
  readonly liveMotorTemp = signal(0);
  readonly liveSoc = signal(0);

  /** Every topic the page shows, listed once: its subscriptions and each gauge's graph link both come from these. */
  private readonly speedBinding: TopicBinding = {
    topic: topics.speed(),
    onValue: (v) => this.liveSpeed.set(parseFloat(v.values[0]) || 0)
  };
  private readonly socBinding: TopicBinding = {
    topic: topics.stateOfCharge(),
    onValue: (v) => this.liveSoc.set(parseFloat(v.values[0]) || 0)
  };
  private readonly motorTempBinding: TopicBinding = {
    topic: topics.motorTemp(),
    onValue: (v) => this.liveMotorTemp.set(parseFloat(v.values[0]) || 0)
  };

  readonly speedGraphTopics = graphTopicsOf([this.speedBinding]);
  readonly socGraphTopics = graphTopicsOf([this.socBinding]);
  readonly motorTempGraphTopics = graphTopicsOf([this.motorTempBinding]);

  readonly speedGaugeColor = signal('#1ae824');

  readonly socColor = computed(() => {
    const soc = this.liveSoc();
    if (soc >= 60) return 'var(--color-battery-high)';
    if (soc >= 30) return 'var(--color-battery-med)';
    return 'var(--color-battery-low)';
  });

  readonly motorTempColor = computed(() => {
    const t = this.liveMotorTemp();
    if (t < 60) return 'var(--color-fg)';
    if (t < 80) return 'var(--color-battery-med)';
    return 'var(--color-battery-low)';
  });

  ngOnInit(): void {
    const styles = getComputedStyle(document.documentElement);
    const high = styles.getPropertyValue('--color-battery-high').trim();
    if (high) this.speedGaugeColor.set(high);

    subscribeToBindings(this.storage, this.destroyRef, [this.speedBinding, this.motorTempBinding, this.socBinding]);
  }
}
