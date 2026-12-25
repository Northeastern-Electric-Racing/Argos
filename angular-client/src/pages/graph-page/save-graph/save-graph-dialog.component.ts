import { DIALOG_DATA } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FeatureHintComponent } from 'src/components/feature-options/feature-hint.component';
import { FeatureSwitchComponent } from 'src/components/feature-options/feature-switch.component';
import { FeatureOptionsService } from 'src/services/feature-options.service';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { GraphOnScreen, SAVE_GRAPH, Saved, SaveOptionId } from './save-graph.feature';

/** How an option's last save went. */
type Result = Saved & { saving?: boolean; failed?: boolean };

/** Saves the graph on screen, one row per way to save that is switched on. */
@Component({
  selector: 'save-graph-dialog',
  templateUrl: './save-graph-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FeatureHintComponent, FeatureSwitchComponent, UiButtonDirective, UiInputDirective]
})
export class SaveGraphDialogComponent {
  private screen = inject<GraphOnScreen>(DIALOG_DATA);
  private features = inject(FeatureOptionsService);

  protected readonly feature = SAVE_GRAPH;
  private results = signal<Partial<Record<SaveOptionId, Result>>>({});
  protected rows = computed(() =>
    this.features.shown(SAVE_GRAPH).map((option) => ({ ...option, result: this.results()[option.id] }))
  );
  protected showsDefault = computed(() => this.features.showsDefault(SAVE_GRAPH));

  protected async save(option: SaveOptionId): Promise<void> {
    // The button stays enabled while saving, since disabling it would drop its focus
    if (this.results()[option]?.saving) return;
    this.report(option, { saving: true, message: 'Saving…' });
    try {
      this.report(option, await SAVE_GRAPH.options[option].save(this.screen));
    } catch (error) {
      this.report(option, { failed: true, message: `Not saved. ${(error as Error).message}` });
    }
  }

  private report(option: SaveOptionId, result: Result): void {
    this.results.update((results) => ({ ...results, [option]: result }));
  }
}
