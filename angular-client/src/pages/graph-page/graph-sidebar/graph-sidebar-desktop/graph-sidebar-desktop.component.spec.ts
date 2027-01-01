import { ToastService } from 'src/ui/toast/toast.service';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TreeHarness } from '@angular/aria/tree/testing';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import { DataType } from 'src/utils/types.utils';
import GraphSidebarDesktopComponent from './graph-sidebar-desktop.component';

describe('GraphSidebarDesktopComponent', () => {
  let fixture: ComponentFixture<GraphSidebarDesktopComponent>;
  let component: GraphSidebarDesktopComponent;
  let topicService: TopicSelectionService;

  const soc: DataType = { name: 'BMS/Pack/SoC', unit: '%' };
  const speed: DataType = { name: 'MPU/State/Speed', unit: 'mph' };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GraphSidebarDesktopComponent],
      providers: [ToastService, UiDialogService]
    }).compileComponents();

    topicService = TestBed.inject(TopicSelectionService);
    fixture = TestBed.createComponent(GraphSidebarDesktopComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('dataTypes', [soc]);
    fixture.detectChanges();
  });

  it('builds the tree from dataTypes', () => {
    expect(component.treeNodes().map((n) => n.label)).toEqual(['BMS']);
    expect(component.flatNodes().map((n) => n.data?.dataType.name)).toEqual(['BMS/Pack/SoC']);
  });

  it('rebuilds the tree and selection when dataTypes changes', () => {
    topicService.addDataType(speed);
    fixture.componentRef.setInput('dataTypes', [soc, speed]);
    fixture.detectChanges();

    expect(component.treeNodes().map((n) => n.label)).toEqual(['BMS', 'MPU']);
    expect(component.flatNodes().length).toBe(2);
    expect(component.selectedNodes()?.map((n) => n.data?.dataType.name)).toEqual(['MPU/State/Speed']);
  });

  describe('with the tree rendered', () => {
    const selectedTopics = () => (component.selectedNodes() ?? []).map((n) => n.data?.dataType.name);
    const row = async (text: RegExp) =>
      (await (await TestbedHarnessEnvironment.loader(fixture).getHarness(TreeHarness)).getItems({ text }))[0];

    beforeEach(async () => {
      Element.prototype.scrollIntoView ??= () => undefined;
      fixture.componentRef.setInput('dataTypes', [soc, speed]);
      fixture.autoDetectChanges();
      await fixture.whenStable();
    });

    it('highlights topics selected and removed outside the tree, as by a reopened graph or the URL', async () => {
      topicService.setSelectedDataTypes([soc]);
      await fixture.whenStable();
      expect(selectedTopics()).toEqual([soc.name]);
      expect(await (await row(/SoC/)).isSelected()).toBe(true);

      topicService.addDataTypes([speed]);
      await fixture.whenStable();
      expect(selectedTopics()).toEqual([soc.name, speed.name]);
      expect(await (await row(/Speed/)).isSelected()).toBe(true);

      topicService.setSelectedDataTypes([speed]);
      await fixture.whenStable();
      expect(selectedTopics()).toEqual([speed.name]);
      expect(await (await row(/SoC/)).isSelected()).toBe(false);
      expect(await (await row(/Speed/)).isSelected()).toBe(true);
    });

    it('selects and unselects a clicked row once, leaving a branch the user collapsed collapsed', async () => {
      const changes: DataType[][] = [];
      topicService.getSelectedDataTypes().subscribe((dts) => changes.push(dts));
      for (const text of [/BMS/, /Pack/, /SoC/, /BMS/, /MPU/, /State/, /Speed/]) await (await row(text)).click();

      expect(changes).toEqual([[], [soc], [soc, speed]]);
      expect(selectedTopics()).toEqual([soc.name, speed.name]);
      expect(await (await row(/BMS/)).isExpanded()).toBe(false);

      await (await row(/Speed/)).click();
      expect(changes.at(-1)).toEqual([soc]);
      expect(changes.length).toBe(4);
      expect(selectedTopics()).toEqual([soc.name]);
    });
  });

  it('collapses the tree on Clear Topics, even when the selection was already empty', async () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    fixture.autoDetectChanges();
    const clear = () => {
      const button = [...fixture.nativeElement.querySelectorAll('button')].find(
        (b: HTMLButtonElement) => b.textContent?.trim() === 'Clear Topics'
      ) as HTMLButtonElement;
      button.click();
      return fixture.whenStable();
    };
    const bms = async () =>
      (await (await TestbedHarnessEnvironment.loader(fixture).getHarness(TreeHarness)).getItems({ text: /BMS/ }))[0];

    await clear();
    await (await bms()).click();
    expect(await (await bms()).isExpanded()).toBe(true);
    // Nothing is selected, so no input of the topic tree changes: only the tree's own re-check collapses it.
    await clear();
    expect(await (await bms()).isExpanded()).toBe(false);
  });
});
