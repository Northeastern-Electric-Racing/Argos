import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { GitInfoService } from 'src/services/git-info.service';
import { shortHash } from 'src/utils/git-info.utils';
import { InfoBackgroundComponent } from '../info-background/info-background.component';

/**
 * Card listing the firmware git hash and dirty state reported by each board.
 */
@Component({
  selector: 'firmware-git-info',
  templateUrl: './firmware-git-info.component.html',
  styleUrls: ['./firmware-git-info.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InfoBackgroundComponent]
})
export default class FirmwareGitInfoComponent {
  private gitInfoService = inject(GitInfoService);

  rows = computed(() =>
    this.gitInfoService.boards().map((info) => ({
      board: info.board,
      fullHash: info.gitHash ?? '',
      shortHash: info.gitHash ? shortHash(info.gitHash) : '—',
      dirtyLabel: info.gitDirty === undefined ? 'Unknown' : info.gitDirty ? 'Dirty' : 'Clean',
      dirtyClass: info.gitDirty === undefined ? 'unknown' : info.gitDirty ? 'dirty' : 'clean'
    }))
  );
}
