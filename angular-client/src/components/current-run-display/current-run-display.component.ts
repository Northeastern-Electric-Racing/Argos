import { Component, inject, input, ChangeDetectionStrategy } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import Storage from 'src/services/storage.service';

import { InfoBackgroundComponent } from '../info-background/info-background.component';
import TypographyComponent from 'src/components/typography/typography.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'current-run-display',
  templateUrl: './current-run-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, TypographyComponent, HStackComponent]
})
export class CurrentRunDisplayComponent {
  private storage = inject(Storage);
  /** The latest run, kept through any update without one. */
  readonly currentRun = toSignal(this.storage.getCurrentRunId().pipe(filter((runId) => !!runId)), {
    initialValue: 0
  });
  navBarStyle = input<boolean>(false);
  small = input<boolean>(false);
}
