import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Feature, FeatureOptionsService } from 'src/services/feature-options.service';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { switchId, switchOnId } from './feature-option-ids';

/**
 * Names a feature's switched-off options, each a button that switches it back on, and says so when they are all off
 * and the default is standing in. Goes after the options; empty while they are all on.
 */
@Component({
  selector: 'feature-hint',
  templateUrl: './feature-hint.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  imports: [UiButtonDirective, UiIconComponent]
})
export class FeatureHintComponent<Id extends string> {
  protected features = inject(FeatureOptionsService);
  private focusAfterRender = injectFocusAfterRender();

  feature = input.required<Feature<Id>>();

  protected showsDefault = computed(() => this.features.showsDefault(this.feature()));
  protected defaultLabel = computed(() => this.feature().options[this.feature().defaultOption].label);
  protected hidden = computed(() => this.features.hidden(this.feature()));
  protected buttonId = (option: Id) => switchOnId(this.feature(), option);

  protected switchOn(option: Id): void {
    this.features.set(this.feature(), option, true);
    this.focusAfterRender(() => document.getElementById(switchId(this.feature(), option)));
  }
}
