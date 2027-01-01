import { DialogRef } from '@angular/cdk/dialog';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import { ChangeDetectionStrategy, Component, OnDestroy, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { TopicTreeComponent } from '../topic-tree/topic-tree.component';
import { UiDrawerComponent } from 'src/ui/drawer/drawer.component';
import { UiSwitchComponent } from 'src/ui/switch/switch.component';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { take } from 'rxjs';
import {
  DropdownOption,
  SelectDropdownComponent,
  SelectorConfig
} from 'src/components/select-dropdown/select-dropdown.component';
import { GraphPresetService, Preset } from 'src/services/graph-preset.service';
import { dataTypesToNodes } from 'src/utils/dataTypes.utils';
import {
  mapNodesToTreeNodes,
  findSelectedTreeNodes,
  flattenTreeNodes,
  filterSelectedNodes,
  sameTopics,
  TreeNode,
  TreeNodeData
} from 'src/utils/tree.utils';
import { DataType } from 'src/utils/types.utils';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import { ButtonComponent } from '../../../../components/argos-button/argos-button.component';
import { PresetDialogComponent } from '../../preset-dialog/preset-dialog.component';

@Component({
  selector: 'graph-sidebar-mobile',
  templateUrl: './graph-sidebar-mobile.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    UiDrawerComponent,
    TopicTreeComponent,
    ButtonComponent,
    UiSwitchComponent,
    UiButtonDirective,
    FormsModule,
    SelectDropdownComponent
  ]
})
export default class GraphSidebarMobileComponent implements OnDestroy {
  dataTypes = input.required<DataType[]>();

  private topicSelectionService = inject(TopicSelectionService);
  private presetService = inject(GraphPresetService);
  private dialogService = inject(UiDialogService);
  private presetDialogRef?: DialogRef<DataType[] | null> | null;

  sidebarVisible = signal(false);
  /** Holds no live values: each leaf row subscribes to its topic only while it is rendered, i.e. while its parents are expanded. */
  treeNodes = computed(() => mapNodesToTreeNodes(dataTypesToNodes(this.dataTypes())));
  flatNodes = computed(() => flattenTreeNodes(this.treeNodes()));
  private selectedDataTypesSig = toSignal(this.topicSelectionService.getSelectedDataTypes(), { initialValue: [] });
  private selectedFlatNodes = computed(() => filterSelectedNodes(this.flatNodes(), this.selectedDataTypesSig()));
  // Re-derived when the tree is rebuilt or the selection changes outside it (a reopened graph, the URL), expanding the
  // selected topics' parents. A row click sets its node before the service, so it re-expands no branch the user collapsed.
  selectedNodes = linkedSignal({
    source: () => ({ tree: this.treeNodes(), selected: this.selectedFlatNodes() }),
    computation: ({ tree, selected }, previous): TreeNode<TreeNodeData>[] | undefined =>
      previous?.source.tree === tree && sameTopics(previous.value ?? [], selected)
        ? previous.value
        : findSelectedTreeNodes(tree, this.topicSelectionService)
  });
  selectedKeys = computed(() => (this.selectedNodes() ?? []).map((n) => n.key ?? ''));
  /** Leaf nodes by topic key; flat leaves share keys and data with their tree originals. */
  leafByKey = computed(() => new Map(this.flatNodes().map((n) => [n.key ?? '', n])));
  flattenMode = signal(false);
  selectedOnly = signal(false);
  activeNodes = computed(() => {
    if (this.selectedOnly()) return this.selectedFlatNodes();
    return this.flattenMode() ? this.flatNodes() : this.treeNodes();
  });

  private presets = toSignal(this.presetService.getPresets(), { initialValue: [] as Preset[] });
  presetSelectorConfig = computed<SelectorConfig>(() => ({
    placeholder: 'Apply Preset…',
    options: this.presets().map(
      (p): DropdownOption => ({
        name: p.name,
        function: () => this.applyPreset(p)
      })
    )
  }));
  activePresetName = toSignal(this.presetService.getActivePresetName(), { initialValue: undefined });

  toggleSidebar = () => {
    this.sidebarVisible.update((v) => !v);
  };

  toggleFlattenMode(value: boolean) {
    this.flattenMode.set(value);
    if (this.selectedOnly()) return;
    const active = value ? this.flatNodes() : this.treeNodes();
    this.selectedNodes.set(findSelectedTreeNodes(active, this.topicSelectionService));
  }

  toggleSelectedOnly(value: boolean) {
    this.selectedOnly.set(value);
    this.selectedNodes.set(findSelectedTreeNodes(this.activeNodes(), this.topicSelectionService));
  }

  clearSelections = () => {
    this.treeNodes().forEach((n) => (n.expanded = false));
    this.topicSelectionService.clearSelection();
    this.selectedNodes.set(undefined);
  };

  openPresetsDialog = () => {
    this.presetDialogRef = this.dialogService.open<DataType[] | null>(PresetDialogComponent, {
      header: 'Topic Presets',
      width: '90vw',
      draggable: true,
      data: {
        dataTypes: this.dataTypes()
      }
    });
    // eslint-disable-next-line rxjs-angular-x/prefer-takeuntil -- one-shot dialog result; take(1) ends it, and tying it to destroy could drop the result
    this.presetDialogRef?.closed.pipe(take(1)).subscribe((matched) => {
      if (matched) {
        this.applyMatched(matched);
      }
    });
  };

  ngOnDestroy(): void {
    if (this.presetDialogRef) {
      this.presetDialogRef.close();
    }
  }

  nodeSelect(key: string) {
    const node = this.leafByKey().get(key);
    const dt = node?.data?.dataType;
    if (node && dt) {
      this.selectedNodes.update((nodes) => [...(nodes ?? []), node]);
      this.topicSelectionService.addDataType(dt);
    }
  }

  onNodeUnselect(key: string) {
    const dt = this.leafByKey().get(key)?.data?.dataType;
    if (dt) {
      this.selectedNodes.update((nodes) => (nodes ?? []).filter((n) => n.key !== key));
      this.topicSelectionService.removeDataType(dt);
    }
  }

  private applyPreset(preset: Preset) {
    const matched = this.presetService.resolvePresetTopics(preset, this.dataTypes());
    this.applyMatched(matched);
  }

  private applyMatched(matched: DataType[]) {
    if (matched.length === 0) return; // unknown topics warn toast
    this.topicSelectionService.setSelectedDataTypes(matched);
    this.selectedNodes.set(findSelectedTreeNodes(this.activeNodes(), this.topicSelectionService));
  }
}
