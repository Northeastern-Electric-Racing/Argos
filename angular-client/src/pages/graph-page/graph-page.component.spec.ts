import { ToastService } from 'src/ui/toast/toast.service';
import type { Mock } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideLocationMocks } from '@angular/common/testing';
import { ActivatedRoute, ParamMap, Router, convertToParamMap, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BehaviorSubject } from 'rxjs';
import APIService from 'src/services/api.service';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import { fakeViewport } from 'src/ui/layout/viewport.testing';
import { QueryResponse } from 'src/utils/api.utils';
import { DataType, Run } from 'src/utils/types.utils';
import { encodeGraphSnapshot, GraphSnapshot } from 'src/utils/graph-snapshot.utils';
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
  let fragment: BehaviorSubject<string | null>;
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
    fragment = new BehaviorSubject<string | null>(null);
    const routeMock = {
      queryParamMap: queryParamMap.asObservable(),
      fragment: fragment.asObservable(),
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

  describe('saved graph', () => {
    const snapshot: GraphSnapshot = {
      title: 'Run #12',
      savedAt: 1765700000000,
      series: [
        { topic: 'VCU/IMU/Accelerometer', index: 0, points: [{ x: 0, y: 0.1 }] },
        { topic: 'VCU/IMU/Accelerometer', index: 1, points: [{ x: 0, y: -0.2 }] },
        { topic: dataTypeA.name, index: 0, points: [{ x: 700, y: 87 }] }
      ]
    };
    const page = () => fixture.componentInstance;
    const shownLines = () => page().selectedDataTypeValuesSubject.map(({ label, updates }) => [label, updates.value]);

    it('draws the graph a link carries, its topics selected in place of those before', async () => {
      topicService.setSelectedDataTypes([dataTypeB]);
      mountAndLoadDataTypes();

      fragment.next(`graph=${await encodeGraphSnapshot(snapshot)}`);

      await vi.waitFor(() => expect(page().rightHeader).toBe('Saved: Run #12'));
      expect(page().realTime).toBe(false);
      expect(shownLines()).toEqual([
        ['VCU/IMU/Accelerometer', [[{ x: 0, y: 0.1 }], [{ x: 0, y: -0.2 }]]],
        [dataTypeA.name, [[{ x: 700, y: 87 }]]]
      ]);
    });

    it('says so when a link is broken, and leaves the graph alone', async () => {
      const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
      mountAndLoadDataTypes();

      fragment.next('graph=not-a-graph');

      await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' })));
      expect(page().realTime).toBe(true);
    });

    it('keeps drawing the saved graph as topics are deselected and selected', () => {
      mountAndLoadDataTypes();
      page().showSavedGraph(snapshot);

      topicService.removeDataType({ name: 'VCU/IMU/Accelerometer', unit: '' });
      topicService.addDataType(dataTypeB);

      expect(shownLines()).toEqual([
        [dataTypeA.name, [[{ x: 700, y: 87 }]]],
        [dataTypeB.name, []]
      ]);
    });

    it.each([
      ['a Run', (p: GraphPageComponent) => p.onRunSelected({ id: 3 } as Run)],
      ['a range', (p: GraphPageComponent) => p.onSelectPreset(5)],
      ['Real Time', (p: GraphPageComponent) => p.onSetRealtime()]
    ])('leaves the saved graph for %s', (_, pick) => {
      mountAndLoadDataTypes();
      page().showSavedGraph(snapshot);

      pick(page());

      expect(page().savedGraph).toBeUndefined();
      expect(shownLines()).toEqual([
        ['VCU/IMU/Accelerometer', []],
        [dataTypeA.name, []]
      ]);
    });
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

// With the real Router: opening a link navigates twice, once to take #graph= off the URL and once to put its topics in
describe('GraphPageComponent — graph link URL', () => {
  it.each([
    ['in a fresh tab, where the data types load after the link is read', false],
    ['in a tab already on the page', true]
  ])("ends on the link's topics and no #graph=, %s", async (_, loadedFirst) => {
    const dataTypes = new BehaviorSubject<DataType[] | null>(null);
    let queryCalls = 0;
    const apiServiceMock: Pick<APIService, 'query'> = {
      // The first query is the data types; the rest (runs) never answer
      query: <T>() =>
        ({
          isLoading: new BehaviorSubject<boolean>(true),
          data: ++queryCalls === 1 ? dataTypes : new BehaviorSubject(null),
          isError: new BehaviorSubject<boolean>(false),
          error: new BehaviorSubject<Error | null>(null)
        }) as unknown as QueryResponse<T>
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: APIService, useValue: apiServiceMock },
        provideRouter([{ path: 'graph', component: GraphPageComponent }]),
        provideLocationMocks()
      ]
    });
    const encoded = await encodeGraphSnapshot({
      title: 'Run #12',
      savedAt: 1765700000000,
      series: [{ topic: 'BMS/Pack/SoC', index: 0, points: [{ x: 700, y: 87 }] }]
    });
    const loaded = [{ name: 'BMS/Pack/SoC', unit: '%' }];
    const harness = await RouterTestingHarness.create('/graph');
    if (loadedFirst) dataTypes.next(loaded);

    await harness.navigateByUrl(`/graph#graph=${encoded}`);
    await vi.waitFor(() => expect(TestBed.inject(TopicSelectionService).getSelectionCount()).toBe(1));
    dataTypes.next(loaded);

    await vi.waitFor(() => expect(decodeURIComponent(TestBed.inject(Router).url)).toBe('/graph?topics=BMS/Pack/SoC'));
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
      fragment: new BehaviorSubject<string | null>(null).asObservable(),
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
