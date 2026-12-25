import { ToastService } from 'src/ui/toast/toast.service';
import type { Mock } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, ParamMap, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import APIService from 'src/services/api.service';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import { fakeViewport } from 'src/ui/layout/viewport.testing';
import { QueryResponse } from 'src/utils/api.utils';
import { DataType, Run } from 'src/utils/types.utils';
import GraphPageComponent from './graph-page.component';
import CustomGraphComponent from './graph/graph.component';
import { GRAPH_STORE } from './saved-graphs/graph-store';
import { GraphSnapshot } from './saved-graphs/graph-snapshot.utils';
import { memoryGraphStore } from './saved-graphs/memory-graph-store.testing';
import { SavedGraphsService } from './saved-graphs/saved-graphs.service';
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
        { provide: GRAPH_STORE, useValue: memoryGraphStore() },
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
    const DAY_MS = 86_400_000;
    /** A graph of two topics, a minute long, saved from the start given. */
    const run = (start: number, topics = [dataTypeA, dataTypeB]): GraphSnapshot => ({
      source: 'Run #3',
      lines: topics.map(({ name, unit }) => ({
        topic: name,
        unit,
        index: 0,
        times: Float64Array.from([start, start + 60_000]),
        values: Float64Array.from([1, 2])
      }))
    });
    const page = () => fixture.componentInstance;
    const save = async (snapshot: GraphSnapshot) => (await TestBed.inject(SavedGraphsService).save('Run', snapshot)).id;
    const open = async (...snapshots: GraphSnapshot[]) => {
      for (const snapshot of snapshots) await page().openSavedGraph(await save(snapshot));
      fixture.detectChanges();
      await fixture.whenStable();
    };
    const graph = () =>
      fixture.debugElement.query(By.directive(CustomGraphComponent)).componentInstance as CustomGraphComponent;
    /** Each open graph's lines as the graph draws them, by the time their first sample is drawn at. */
    const drawn = () =>
      graph()
        .savedLayers()
        .map((layer) =>
          layer
            .series({ min: -Infinity, max: Infinity, width: 100 })
            .map(({ key, times, shiftMs = 0 }) => [key, times[0] + shiftMs])
        );
    const selected = () => topicService.getSelectedDataTypes().value.map(({ name }) => name);
    const live = (time: number) =>
      TestBed.inject(Storage).addValue(dataTypeA.name, { values: ['5'], time: String(time), unit: '' });
    const settle = async () => {
      fixture.componentRef.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      await fixture.whenStable();
    };

    it("selects a graph's topics when none is selected, even one this server lacks, and draws them", async () => {
      await mountLoaded();

      await open(run(1_000, [dataTypeA, { name: 'Old/Topic', unit: 'kW' }]));

      expect(selected()).toEqual([dataTypeA.name, 'Old/Topic']);
      expect(drawn()).toEqual([
        [
          [`${dataTypeA.name} 0`, 1_000],
          ['Old/Topic 0', 1_000]
        ]
      ]);
    });

    it('draws only the selected topics of each graph', async () => {
      topicService.setSelectedDataTypes([dataTypeB, dataTypeC]);
      await mountLoaded();

      await open(run(1_000), run(1_000 + DAY_MS));

      expect(selected()).toEqual([dataTypeB.name, dataTypeC.name]);
      expect(drawn()).toEqual([[[`${dataTypeB.name} 0`, 1_000]], [[`${dataTypeB.name} 0`, 1_000]]]);
      expect(graph().xWindow()).toEqual({ min: 1_000, max: 61_000 });
    });

    it('lines the starts up with the next live point, and again on Start From Now', async () => {
      await mountLoaded();
      await open(run(1_000));

      live(500_000);
      live(500_010);
      await settle();
      expect(graph().xWindow()).toEqual({ min: 500_000, max: 560_000 });

      page().startFromNow();
      live(700_000);
      await settle();
      expect(graph().xWindow()).toEqual({ min: 700_000, max: 760_000 });
      expect(drawn()[0][0][1]).toBe(700_000);
    });

    it('keeps a live Run lined up when a y limit or the topics change', async () => {
      await mountLoaded();
      await open(run(1_000));
      live(500_000);

      page().yAxisMin = 0;
      page().onGraphConfigChange();
      topicService.addDataType(dataTypeC);
      live(510_000);
      await settle();

      expect(graph().xWindow()).toEqual({ min: 500_000, max: 560_000 });
    });

    it('goes back to the graph as it was once every saved graph is closed', async () => {
      await mountLoaded();
      await open(run(1_000));

      page().onClearGraph();
      await settle();

      expect(TestBed.inject(SavedGraphsService).open()).toEqual([]);
      expect(graph().savedLayers()).toEqual([]);
      expect(graph().xWindow()).toBeUndefined();
    });

    it('saves a loaded Run with every point, named by the header, and nothing in real time', async () => {
      await mountLoaded();
      expect(page().savedGraphSnapshot()).toBeNull();

      page().onRunSelected({ id: 3 } as Run);
      page().selectedDataTypeValuesSubject = [
        { label: dataTypeB.name, updates: new BehaviorSubject([[{ x: 1_000, y: 12.5 }]]) }
      ];

      expect(page().savedGraphSnapshot()).toEqual({
        source: 'Run #3',
        lines: [
          {
            topic: dataTypeB.name,
            unit: dataTypeB.unit,
            index: 0,
            times: Float64Array.from([1_000]),
            values: Float64Array.from([12.5])
          }
        ]
      });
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
