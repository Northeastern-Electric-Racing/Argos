import { Menu, MenuItem, MenuTrigger } from '@angular/aria/menu';
import { ConnectedPosition, OverlayModule } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, inject, viewChild } from '@angular/core';
import { UiIconButtonDirective } from 'src/ui/button/button.directive';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { menuChoiceItemClass, menuItemClass, menuPanelClass, menuSeparatorClass } from 'src/ui/recipes/menu';
import { checkboxClass } from 'src/ui/recipes/table';
import { cx, tw } from 'src/ui/recipes/tw';
import { MEASURES } from '../color-by';
import { sectionLabelClass } from '../map.classes';
import { ColorBy, MapPageService } from '../map-page.service';

/**
 * View options, at the right end of the sidebar's header: a button opening a menu of what the map draws. Fault pins
 * shows or hides the fault pins; while a lap is ticked, Color by over it picks what the focus lap's line is colored by
 * (color-by.ts). An Angular Aria menu in a CDK overlay, as Argos's other menus are, so it has the menu keys, closes on
 * Escape or a click outside, and gives focus back to its button.
 */
@Component({
  selector: 'map-view-options',
  templateUrl: './view-options.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Menu, MenuItem, MenuTrigger, OverlayModule, UiIconComponent, UiIconButtonDirective],
  host: { class: 'flex' }
})
export default class ViewOptionsComponent {
  protected page = inject(MapPageService);
  protected menu = viewChild<Menu<string>>('viewMenu');
  protected readonly panelClass = menuPanelClass;
  protected readonly itemClass = menuItemClass;
  protected readonly checkboxClass = checkboxClass;
  protected readonly colorBys: { value: ColorBy; label: string }[] = [
    { value: 'off', label: 'Off' },
    ...(['speed', 'hv'] as const).map((value) => ({ value, label: MEASURES[value].title }))
  ];
  protected readonly groupLabelClass = cx(sectionLabelClass, tw('px-3 pt-1.5 pb-0.5'));
  // The chosen one is tinted and checked, as the track menu's selected track is
  protected readonly radioClass = menuChoiceItemClass;
  protected readonly separatorClass = menuSeparatorClass;
  /** Under its button, right edges in line, or above it when there's no room below */
  protected readonly menuPositions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -4 }
  ];

  /** Fault pins toggles; one of Color by's choices picks it */
  protected select(value: string) {
    if (value === 'fault-pins') this.page.faultPins.set(!this.page.faultPins());
    else this.page.colorBy.set(value as ColorBy);
  }
}
