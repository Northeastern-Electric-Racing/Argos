import { ToastService } from 'src/ui/toast/toast.service';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import Storage from 'src/services/storage.service';
import { DataType } from 'src/utils/types.utils';
import GraphSidebarMobileComponent from './graph-sidebar-mobile.component';

describe('GraphSidebarMobileComponent', () => {
  let fixture: ComponentFixture<GraphSidebarMobileComponent>;
  let component: GraphSidebarMobileComponent;
  let topicService: TopicSelectionService;

  const soc: DataType = { name: 'BMS/Pack/SoC', unit: '%' };
  const speed: DataType = { name: 'MPU/State/Speed', unit: 'mph' };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GraphSidebarMobileComponent],
      providers: [ToastService, UiDialogService]
    }).compileComponents();

    topicService = TestBed.inject(TopicSelectionService);
    fixture = TestBed.createComponent(GraphSidebarMobileComponent);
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

  describe('with both topics in the tree', () => {
    const selectedTopics = () => (component.selectedNodes() ?? []).map((n) => n.data?.dataType.name);
    const key = (dt: DataType) => component.flatNodes().find((n) => n.data?.dataType.name === dt.name)?.key ?? '';

    beforeEach(() => {
      fixture.componentRef.setInput('dataTypes', [soc, speed]);
      fixture.detectChanges();
    });

    it('highlights topics selected and removed outside the tree, as by a reopened graph or the URL', () => {
      topicService.setSelectedDataTypes([soc]);
      expect(selectedTopics()).toEqual([soc.name]);

      topicService.addDataTypes([speed]);
      expect(selectedTopics()).toEqual([soc.name, speed.name]);

      topicService.setSelectedDataTypes([speed]);
      expect(selectedTopics()).toEqual([speed.name]);
    });

    it('selects and unselects a clicked row once, leaving a branch the user collapsed collapsed', () => {
      const changes: DataType[][] = [];
      topicService.getSelectedDataTypes().subscribe((dts) => changes.push(dts));
      const [bms] = component.treeNodes();
      expect(selectedTopics()).toEqual([]); // as the open drawer's tree has read it

      component.nodeSelect(key(soc));
      bms.expanded = false;
      component.nodeSelect(key(speed));
      expect(changes).toEqual([[], [soc], [soc, speed]]);
      expect(selectedTopics()).toEqual([soc.name, speed.name]);
      expect(bms.expanded).toBe(false);

      component.onNodeUnselect(key(speed));
      expect(changes.at(-1)).toEqual([soc]);
      expect(changes.length).toBe(4);
      expect(selectedTopics()).toEqual([soc.name]);
    });
  });

  it('reads no live values while the drawer is closed, and its rows once it opens', async () => {
    const storage = TestBed.inject(Storage);
    component.toggleFlattenMode(true); // every leaf row is rendered
    fixture.detectChanges();
    await fixture.whenStable();
    expect(storage.getTopics()).toEqual([]);

    component.toggleSidebar();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(storage.getTopics()).toEqual(['BMS/Pack/SoC']);
  });
});
