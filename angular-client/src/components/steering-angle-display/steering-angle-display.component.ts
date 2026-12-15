import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import { InfoBackgroundComponent } from '../info-background/info-background.component';
import TypographyComponent from '../typography/typography.component';

/**
 * Component that displays a percentage using a ring that is colored
 * a percentage of the way according to what percentage is passed
 */

@Component({
  selector: 'steering-angle-display',
  templateUrl: './steering-angle-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, TypographyComponent]
})
export class SteeringAngleDisplayComponent {
  private storage = inject(Storage);
  private readonly steeringAngleTopic = this.storage.watch(() => topics.steeringAngle(), floatPipe);
  readonly steeringAngle = computed(() => this.steeringAngleTopic() ?? 0);
}
