import { ToastService } from 'src/ui/toast/toast.service';
import type { Mock } from 'vitest';
import { DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, ParamMap, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';
import APIService from 'src/services/api.service';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import { fakeViewport } from 'src/ui/layout/viewport.testing';
import { QueryResponse } from 'src/utils/api.utils';
import { SavedGraph, SavedGraphFormat } from 'src/utils/saved-graph.utils';
import { DataType, Run } from 'src/utils/types.utils';
import GraphPageComponent from './graph-page.component';
import GraphSidebarDesktopComponent from './graph-sidebar/graph-sidebar-desktop/graph-sidebar-desktop.component';

describe('GraphPageComponent — URL/topic-selection sync', () => {
  let fixture: ComponentFixture<GraphPageComponent>;
  let topicService: TopicSelectionService;
  let routerNavigate: Mock;

  const dataTypeA: DataType = { name: 'BMS/Pack/SoC', unit: '%' };
  const dataTypeB: DataType = { name: 'MPU/State/Speed', unit: 'mph' };
  const dataTypeC: DataType = { name: 'BMS/Pack/Voltage', unit: 'V' };
  const allDataTypes: DataType[] = [dataTypeA, dataTypeB, dataTypeC];

  let dataTypesData: BehaviorSubject<DataType[] | null>;
  let queryParamMap: BehaviorSubject<ParamMap>;
  let viewport: ReturnType<typeof fakeViewport>;

  beforeEach(async () => {
    dataTypesData = new BehaviorSubject<DataType[] | null>(null);
    const runsData = new BehaviorSubject<Run[] | null>(null);

    // First query() call comes from queryDataTypes; subsequent from initGeneralPage (runs).
    let queryCalls = 0;
    const apiServiceMock: Pick<APIService, 'query'> = {
      query: <T>() => {
        queryCalls += 1;
        const response =
          queryCalls === 1
            ? {
                isLoading: new BehaviorSubject<boolean>(true),
                data: dataTypesData,
                isError: new BehaviorSubject<boolean>(false),
                error: new BehaviorSubject<Error | null>(null)
              }
            : {
                isLoading: new BehaviorSubject<boolean>(true),
                data: runsData,
                isError: new BehaviorSubject<boolean>(false),
                error: new BehaviorSubject<Error | null>(null)
              };
        return response as unknown as QueryResponse<T>;
      }
    };

    queryParamMap = new BehaviorSubject<ParamMap>(convertToParamMap({}));
    const routeMock = {
      queryParamMap: queryParamMap.asObservable(),
      snapshot: {
        get queryParamMap() {
          return queryParamMap.value;
        }
      }
    };
    routerNavigate = vi.fn().mockName('navigate').mockResolvedValue(true);
    const routerMock = {
      url: '/graph',
      navigate: routerNavigate
    };

    viewport = fakeViewport(1024);
    await TestBed.configureTestingModule({
      imports: [GraphPageComponent],
      providers: [
        viewport.provider,
        TopicSelectionService,
        FaultService,
        Storage,
        ToastService,
        { provide: APIService, useValue: apiServiceMock },
        { provide: ActivatedRoute, useValue: routeMock },
        { provide: Router, useValue: routerMock }
      ]
    }).compileComponents();

    topicService = TestBed.inject(TopicSelectionService);
  });

  // dataTypesIsLoading stays true so the template keeps showing loading-page; this avoids
  // booting child components whose deps aren't wired up in this test bed. The data-subscription
  // path (and therefore syncUrlToService) still runs because we emit on `data` directly.
  function mountAndLoadDataTypes() {
    fixture = TestBed.createComponent(GraphPageComponent);
    fixture.detectChanges();
    dataTypesData.next(allDataTypes);
  }

  it('preserves non-empty service state when URL has no topics param (regression for #622)', () => {
    topicService.setSelectedDataTypes([dataTypeA, dataTypeB]);
    mountAndLoadDataTypes();

    expect(topicService.getSelectedDataTypes().value).toEqual([dataTypeA, dataTypeB]);
  });

  it('hydrates service from URL deep link when service is empty', () => {
    queryParamMap.next(convertToParamMap({ topics: `${dataTypeA.name},${dataTypeB.name}` }));
    mountAndLoadDataTypes();

    const names = topicService
      .getSelectedDataTypes()
      .value.map((d) => d.name)
      .sort();
    expect(names).toEqual([dataTypeA.name, dataTypeB.name].sort());
  });

  it('merges URL topics into service additively (no removals driven by URL)', () => {
    topicService.setSelectedDataTypes([dataTypeA]);
    queryParamMap.next(convertToParamMap({ topics: dataTypeC.name }));
    mountAndLoadDataTypes();

    const names = topicService
      .getSelectedDataTypes()
      .value.map((d) => d.name)
      .sort();
    expect(names).toEqual([dataTypeA.name, dataTypeC.name].sort());
  });

  /** Renders the page past the loading page, as it is once the data types have loaded. */
  async function mountLoaded() {
    mountAndLoadDataTypes();
    fixture.componentInstance.dataTypesIsLoading = false;
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('clears service and topics URL param when selection is explicitly cleared', () => {
    topicService.setSelectedDataTypes([dataTypeA]);
    mountAndLoadDataTypes();

    topicService.clearSelection();

    expect(topicService.getSelectedDataTypes().value).toEqual([]);
    const lastNav = routerNavigate.mock.lastCall!;
    expect(lastNav[1].queryParams.topics).toBeNull();
  });

  describe('range input', () => {
    /** Renders the real-time toolbar (past the loading page) and returns its X range field. */
    async function rangeField(): Promise<HTMLInputElement> {
      await mountLoaded();
      return fixture.nativeElement.querySelector('#graph-range-value');
    }
    const type = async (field: HTMLInputElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await fixture.whenStable();
    };

    it.each(['0', '-5'])('clamps %s up to 1, in the field too, as develop\'s p-inputnumber [min]="1" did', async (typed) => {
      const field = await rangeField();
      await type(field, typed);
      expect(field.value).toBe('1');
      expect(fixture.componentInstance.timeRangeSeconds).toBe(1);
      expect(fixture.componentInstance.graphConfig.timeRangeMs).toBe(1000);
    });

    it('leaves the range valid when clamped again at its limit', async () => {
      const field = await rangeField();
      await type(field, '0');
      await type(field, '-5');
      expect(field.value).toBe('1');
      expect(fixture.componentInstance.timeRangeSeconds).toBe(1);
      expect(field.classList).toContain('ng-valid');
    });

    it('clamps the point range too', async () => {
      const field = await rangeField();
      fixture.componentInstance.toggleRangeMode();
      fixture.detectChanges();
      await fixture.whenStable();
      await type(field, '0');
      expect(field.value).toBe('1');
      expect(fixture.componentInstance.graphConfig.maxPoints).toBe(1);
    });

    it('keeps a value of 1 or more as typed', async () => {
      const field = await rangeField();
      await type(field, '45');
      expect(field.value).toBe('45');
      expect(fixture.componentInstance.graphConfig.timeRangeMs).toBe(45000);
    });
  });

  describe('saved graphs', () => {
    const accel: SavedGraph = {
      id: 4,
      name: 'Accel',
      savedAt: 1,
      graph: { version: 1, source: 'Run #3', series: [{ topic: dataTypeB.name, unit: 'mph', lines: [[[1000, 12.5]]] }] }
    };
    const shown = () => fixture.componentInstance.selectedDataTypeValuesSubject.map((v) => [v.label, v.updates.value]);

    it('opens a saved graph with its data, named in the header', () => {
      mountAndLoadDataTypes();

      fixture.componentInstance.onSavedGraphOpened(accel);

      expect(shown()).toEqual([[dataTypeB.name, [[{ x: 1000, y: 12.5 }]]]]);
      expect(fixture.componentInstance.realTime).toBe(false);
      expect(fixture.componentInstance.rightHeader).toBe('Saved: Accel');
    });

    const pack: SavedGraph = {
      id: 5,
      name: 'Pack',
      savedAt: 2,
      graph: {
        version: 1,
        source: 'Run #3',
        series: [
          { topic: dataTypeB.name, unit: 'mph', lines: [[[1000, 12.5]]] },
          { topic: 'Old/Topic', unit: 'kW', lines: [[[1000, 40]], [[1500, 41]]] }
        ]
      }
    };
    const selectedTopics = () => topicService.getSelectedDataTypes().value.map((dt) => dt.name);

    it('selects the topics of the saved graph in place of those selected before, in the sidebar and the URL', () => {
      topicService.setSelectedDataTypes([dataTypeA]);
      mountAndLoadDataTypes();

      fixture.componentInstance.onSavedGraphOpened(pack);

      expect(selectedTopics()).toEqual([dataTypeB.name, 'Old/Topic']);
      expect(routerNavigate.mock.lastCall![1].queryParams.topics).toBe(`${dataTypeB.name},Old/Topic`);
      expect(shown()).toEqual([
        [dataTypeB.name, [[{ x: 1000, y: 12.5 }]]],
        ['Old/Topic', [[{ x: 1000, y: 40 }], [{ x: 1500, y: 41 }]]]
      ]);
    });

    it('removes the line of a topic deselected in the sidebar, keeping the rest of the saved graph', () => {
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      page.onSavedGraphOpened(pack);
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

      topicService.removeDataType(dataTypeB);

      expect(shown()).toEqual([['Old/Topic', [[{ x: 1000, y: 40 }], [{ x: 1500, y: 41 }]]]]);
      expect(page.rightHeader).toBe('Saved: Pack');
      expect(toast).not.toHaveBeenCalled();
    });

    it('adds an empty line for a selected topic the saved graph lacks', () => {
      mountAndLoadDataTypes();
      fixture.componentInstance.onSavedGraphOpened(accel);
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

      topicService.addDataType(dataTypeA);

      expect(shown()).toEqual([
        [dataTypeB.name, [[{ x: 1000, y: 12.5 }]]],
        [dataTypeA.name, []]
      ]);
      expect(toast).not.toHaveBeenCalled();
    });

    it('draws a saved graph whose topics are already the ones selected', () => {
      topicService.setSelectedDataTypes([dataTypeB]);
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      page.onRunSelected({ id: 3 } as Run);
      page.onClearGraph();

      page.onSavedGraphOpened(accel);

      expect(shown()).toEqual([[dataTypeB.name, [[{ x: 1000, y: 12.5 }]]]]);
    });

    it.each([
      ['a Run', (page: GraphPageComponent) => page.onRunSelected({ id: 3 } as Run), 'Run #3', 1],
      ['a range', (page: GraphPageComponent) => page.onSelectPreset(5), 'Historical', 1],
      ['Real Time', (page: GraphPageComponent) => page.onSetRealtime(), 'Real Time', 0]
    ])('leaves the saved graph for %s, graphing its selected topics from there', (_, pick, header, queries) => {
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      page.onSavedGraphOpened(accel);
      const query = vi.spyOn(TestBed.inject(APIService), 'query');

      pick(page);

      expect(page.openedGraph).toBeUndefined();
      expect(page.rightHeader).toBe(header);
      expect(shown()).toEqual([[dataTypeB.name, []]]);
      expect(query).toHaveBeenCalledTimes(queries);
    });

    it('goes back to an empty real-time graph when Clear Graph clears a saved graph', () => {
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
      page.onSavedGraphOpened(accel);

      page.onClearGraph();

      expect(shown()).toEqual([]);
      expect(page.realTime).toBe(true);
      expect(page.rightHeader).toBe('Real Time');
      topicService.setSelectedDataTypes([dataTypeA]);
      expect(toast).not.toHaveBeenCalledWith(
        expect.objectContaining({ detail: expect.stringContaining('No run selected') })
      );
      expect(shown()).toEqual([[dataTypeA.name, []]]);
    });

    it('has nothing to save in real time', () => {
      mountAndLoadDataTypes();
      expect(fixture.componentInstance.savedGraphSnapshot()).toBeNull();
    });

    it('snapshots a loaded Run to save, named by the header', () => {
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      page.onRunSelected({ id: 3 } as Run);
      page.selectedDataTypeValuesSubject = [
        { label: dataTypeB.name, updates: new BehaviorSubject([[{ x: 1000, y: 12.5 }]]) }
      ];

      expect(page.savedGraphSnapshot()).toEqual(accel.graph);
    });

    it('saves what a reopened graph shows, from its own source and units', () => {
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      page.onSavedGraphOpened(pack);

      topicService.removeDataType(dataTypeB);

      expect(page.savedGraphSnapshot()).toEqual({ ...pack.graph, series: [pack.graph.series[1]] });
    });

    it('gives Saved Graphs the graph on screen as it is when it saves, not as it was when it opened', () => {
      mountAndLoadDataTypes();
      const page = fixture.componentInstance;
      const open = vi
        .spyOn(TestBed.inject(UiDialogService), 'open')
        .mockReturnValue({ closed: new Subject(), close: vi.fn() } as unknown as DialogRef);
      page.onRunSelected({ id: 3 } as Run);

      page.openSavedGraphsDialog();
      page.selectedDataTypeValuesSubject = [
        { label: dataTypeB.name, updates: new BehaviorSubject([[{ x: 1000, y: 12.5 }]]) }
      ];

      const { snapshot } = open.mock.calls[0][1]!.data as { snapshot: () => SavedGraphFormat | null };
      expect(snapshot()).toEqual(accel.graph);
    });
  });

  describe('topic sidebar', () => {
    const sidebars = () => [...fixture.nativeElement.querySelectorAll('graph-sidebar')] as HTMLElement[];
    /** Each rendered sidebar's variant, in page order. */
    const shown = () =>
      sidebars().map((el) =>
        el.querySelector('graph-sidebar-mobile') ? 'mobile' : el.querySelector('graph-sidebar-desktop') ? 'desktop' : 'none'
      );
    const resize = async (width: number) => {
      viewport.resize(width);
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
      await fixture.whenStable();
    };

    // Tailwind's max-md is < 768px, so 768px itself is desktop.
    it.each([
      [1024, 'desktop'],
      [768, 'desktop'],
      [767, 'mobile'],
      [375, 'mobile']
    ])('renders only the %ipx sidebar (%s)', async (width, expected) => {
      viewport.resize(width);
      await mountLoaded();
      expect(shown()).toEqual([expected]);
    });

    it('hides the desktop sidebar with Tog Sidebar, leaving none', async () => {
      await mountLoaded();
      fixture.componentInstance.toggleSideBar();
      fixture.detectChanges();
      expect(sidebars()).toEqual([]);
    });

    it('keeps the mobile sidebar when Tog Sidebar has hidden the desktop one', async () => {
      viewport.resize(375);
      await mountLoaded();
      fixture.componentInstance.toggleSideBar();
      fixture.detectChanges();
      expect(shown()).toEqual(['mobile']);
    });

    it('switches sidebars across 768px and keeps the selected topics', async () => {
      topicService.setSelectedDataTypes([dataTypeA, dataTypeB]);
      await mountLoaded();
      /** The topics each rendered sidebar shows as selected. */
      const selected = () =>
        fixture.debugElement
          .queryAll(By.css('graph-sidebar-desktop, graph-sidebar-mobile'))
          .map((el) =>
            ((el.componentInstance as GraphSidebarDesktopComponent).selectedNodes() ?? [])
              .map((node) => node.data?.dataType.name)
              .sort()
          );
      const both = [dataTypeA.name, dataTypeB.name].sort();
      expect(selected()).toEqual([both]);

      await resize(767);
      expect(shown()).toEqual(['mobile']);
      expect(selected()).toEqual([both]);

      await resize(768);
      expect(shown()).toEqual(['desktop']);
      expect(selected()).toEqual([both]);
      expect(topicService.getSelectedDataTypes().value).toEqual([dataTypeA, dataTypeB]);
    });
  });
});

// #847 removed the landing page, which was where mobile users found the nav drawer's toggle.
// The graph page is the new landing spot, so it carries the toggle now; CSS hides it on desktop.
describe('GraphPageComponent — mobile nav toggle', () => {
  beforeEach(async () => {
    const neverLoads = {
      isLoading: new BehaviorSubject<boolean>(true),
      data: new BehaviorSubject<unknown>(null),
      isError: new BehaviorSubject<boolean>(false),
      error: new BehaviorSubject<Error | null>(null)
    };
    const apiServiceMock: Pick<APIService, 'query'> = {
      query: <T>() => neverLoads as unknown as QueryResponse<T>
    };
    const routeMock = {
      queryParamMap: new BehaviorSubject<ParamMap>(convertToParamMap({})).asObservable(),
      snapshot: { queryParamMap: convertToParamMap({}) }
    };

    await TestBed.configureTestingModule({
      imports: [GraphPageComponent],
      providers: [
        TopicSelectionService,
        FaultService,
        Storage,
        ToastService,
        { provide: APIService, useValue: apiServiceMock },
        { provide: ActivatedRoute, useValue: routeMock },
        { provide: Router, useValue: { url: '/graph', navigate: vi.fn() } }
      ]
    }).compileComponents();
  });

  // Rendered outside the loading/error branches so the drawer stays reachable in every state.
  it('renders the sidebar toggle while the page is still loading', () => {
    const fixture = TestBed.createComponent(GraphPageComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('sidebar-toggle')).toBeTruthy();
  });
});
