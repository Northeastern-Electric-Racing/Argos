import {
  ChangeDetectionStrategy,
  Component,
  computed,
  EnvironmentInjector,
  inject,
  input,
  runInInjectionContext
} from '@angular/core';
import { Feature, FeatureOptionsService } from 'src/services/feature-options.service';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiSwitchComponent } from 'src/ui/switch/switch.component';
import { switchId, switchOnId } from './feature-option-ids';

/** The switch that goes beside one of a feature's options. Switched off, the option moves to the feature-hint. */
@Component({
  selector: 'feature-switch',
  templateUrl: './feature-switch.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  imports: [UiSwitchComponent]
})
export class FeatureSwitchComponent<Id extends string> {
  private features = inject(FeatureOptionsService);
  // From the app's injector: this switch goes away with its option, and would take a pending focus move with it
  private focusAfterRender = runInInjectionContext(inject(EnvironmentInjector), () => injectFocusAfterRender());

  feature = input.required<Feature<Id>>();
  option = input.required<Id>();

  protected on = computed(() => this.features.isOn(this.feature(), this.option()));
  protected label = computed(() => this.feature().options[this.option()].label);
  protected id = computed(() => switchId(this.feature(), this.option()));

  protected set(on: boolean): void {
    const button = switchOnId(this.feature(), this.option());
    this.features.set(this.feature(), this.option(), on);
    // The default stays when it is the last one switched off: it has no such button, and focus stays on its switch
    if (!on) this.focusAfterRender(() => document.getElementById(button));
  }
}
