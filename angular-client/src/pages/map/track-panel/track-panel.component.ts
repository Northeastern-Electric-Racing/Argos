import { Menu, MenuItem, MenuTrigger } from '@angular/aria/menu';
import { ConnectedPosition, OverlayModule } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { menuChoiceItemClass, menuPanelClass, menuSeparatorClass } from 'src/ui/recipes/menu';
import { selectArrowClass, selectTriggerClass } from 'src/ui/recipes/select';
import { cx, tw } from 'src/ui/recipes/tw';
import { LINES, LINE_ENDS } from 'src/utils/map.utils';
import { Track } from 'src/utils/types.utils';
import { sectionLabelClass } from '../map.classes';
import { MapPageService } from '../map-page.service';

type TrackChoice = Track | 'new' | 'delete';

/**
 * The Track tab's body: the track menu, then the selected track's timing lines, to place, clear or move by their
 * coordinates. The track menu looks like a select but is an Angular Aria menu, because it holds New track and Delete as
 * well as the tracks, and a select's listbox can only hold options. New track opens a name field in the menu's place;
 * Delete asks first. The writes and their toasts are MapPageService's.
 */
@Component({
  selector: 'map-track-panel',
  templateUrl: './track-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Menu,
    MenuItem,
    MenuTrigger,
    OverlayModule,
    ReactiveFormsModule,
    UiButtonDirective,
    UiIconComponent,
    UiInputDirective
  ],
  host: { class: 'flex flex-col gap-2 pt-3 pr-5 pb-3.5 pl-5.5' }
})
export default class TrackPanelComponent {
  protected page = inject(MapPageService);
  private focusAfterRender = injectFocusAfterRender();
  protected readonly lineEnds = LINE_ENDS;
  protected lineRows = computed(() =>
    LINES.map((spec) => ({ spec, line: this.page.selectedTrack()?.[spec.field] ?? null }))
  );
  protected readonly label = sectionLabelClass;
  protected readonly triggerClass = selectTriggerClass('sm');
  protected readonly arrowClass = selectArrowClass;
  // As wide as the trigger, as a select's list is
  protected readonly menuClass = cx(menuPanelClass, tw('w-full'));
  // The selected track is tinted and checked, as a select's option is
  protected readonly itemClass = menuChoiceItemClass;
  protected readonly separator = menuSeparatorClass;
  // 4px under the trigger, or over it when there's no room below
  protected readonly menuPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 }
  ];
  protected menu = viewChild<Menu<TrackChoice>>('trackMenu');
  private trigger = viewChild('origin', { read: ElementRef });
  private nameField = viewChild('nameField', { read: ElementRef });

  /** Whether the new track's name field shows, in the menu's place */
  protected naming = signal(false);
  // A FormControl updates the input immediately; a reset signal only reaches it on the next render.
  protected newTrackName = new FormControl('', { nonNullable: true });
  private newTrackNameValue = toSignal(this.newTrackName.valueChanges, { initialValue: '' });
  protected canCreateTrack = computed(() => !!this.newTrackNameValue().trim());

  protected choose(choice: TrackChoice) {
    if (choice === 'new') {
      this.naming.set(true);
      this.focusAfterRender(() => this.nameField()?.nativeElement);
    } else if (choice === 'delete') {
      const track = this.page.selectedTrack();
      if (track) this.page.confirmDelete(track);
    } else this.page.selectTrack(choice);
  }

  /**
   * Creates the named track, which selects it, closes the field and gives focus back to the menu. The field stays, with
   * its name, if the create fails; an empty name just closes it.
   */
  protected async create() {
    const name = this.newTrackName.value.trim();
    if (!name || (await this.page.createTrack(name))) this.closeNaming(true);
  }

  /**
   * Focus leaving the field and its button closes it only while it's empty. A typed name stays until Enter, New track
   * or Esc: a track is saved in the database, so a click elsewhere, such as on the Laps tab, never creates one.
   */
  protected leave(event: FocusEvent) {
    const left = !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null);
    if (left && !this.newTrackName.value.trim()) this.closeNaming(false);
  }

  protected closeNaming(refocus: boolean) {
    this.naming.set(false);
    this.newTrackName.reset();
    if (refocus) this.focusAfterRender(() => this.trigger()?.nativeElement);
  }
}
