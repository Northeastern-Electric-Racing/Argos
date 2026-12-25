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
import { getAllDatatypes } from 'src/api/datatype.api';
import { DataValue } from 'src/utils/socket.utils';
import GraphPageComponent from './graph-page.component';
import CustomGraphComponent from './graph/graph.component';
import { toPoints } from './saved-graphs/graph-levels.utils';
import { fakeIndexedDb } from './saved-graphs/indexed-db.testing';
import { createSavedGraphDb } from './saved-graphs/saved-graph-db';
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

describe('GraphPageComponent — saved graphs on this browser', () => {
  const speed: DataType = { name: 'VCU/Speed', unit: 'mph' };
  const run: Run = { id: 7, locationName: 'Track', driverName: 'Demo', notes: '', time: new Date(0) };
  const RECORDED = 1_766_600_000_000;
  const DAY = 86_400_000;

  let fixture: ComponentFixture<GraphPageComponent>;
  let saved: SavedGraphsService;
  /** What each request for data types was answered with, in order; the page asks again on Try Again. */
  let dataTypes: ReturnType<typeof response<DataType[]>>[];
  let runData: ReturnType<typeof response<DataValue[]>>;

  const response = <T>() => ({
    isLoading: new BehaviorSubject<boolean>(true),
    data: new BehaviorSubject<T | null>(null),
    isError: new BehaviorSubject<boolean>(false),
    error: new BehaviorSubject<Error | null>(null)
  });
  const seconds = (start: number, count: number): DataValue[] =>
    Array.from({ length: count }, (_, i) => ({ time: String(start + i * 1000), values: [String(i / 3)], unit: 'mph' }));

  /** Renders the page in a tab whose browser has a graph saved, a day before the Run on the server. */
  async function mount(withSaved = true) {
    const disk = fakeIndexedDb();
    vi.stubGlobal('indexedDB', disk.indexedDB);
    vi.stubGlobal('IDBKeyRange', disk.IDBKeyRange);
    sessionStorage.clear();
    if (withSaved) {
      const points = toPoints(Array.from({ length: 61 }, (_, i) => ({ x: RECORDED + i * 1000, y: i })));
      const lines = [{ topic: speed.name, unit: 'mph', index: 0, points }];
      await createSavedGraphDb().add({ name: 'Yesterday', source: 'Run #6', lines });
    }
    dataTypes = [];
    runData = response<DataValue[]>();
    const query = (apiCall: unknown, options?: { queryKey?: string[] }) => {
      if (apiCall === getAllDatatypes) {
        dataTypes.push(response<DataType[]>());
        return dataTypes.at(-1);
      }
      return options?.queryKey ? response<Run[]>() : runData;
    };
    const params = convertToParamMap({});
    TestBed.configureTestingModule({
      imports: [GraphPageComponent],
      providers: [
        fakeViewport(1024).provider,
        { provide: APIService, useValue: { query } },
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap: new BehaviorSubject(params), snapshot: { queryParamMap: params } }
        },
        { provide: Router, useValue: { url: '/graph', navigate: vi.fn() } }
      ]
    });
    fixture = TestBed.createComponent(GraphPageComponent);
    saved = fixture.debugElement.injector.get(SavedGraphsService);
    await settle();
  }
  async function settle() {
    for (let i = 0; i < 4; i++) {
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  const text = () => (fixture.nativeElement as HTMLElement).textContent!;
  const button = (label: string) =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent!.trim() === label);
  const graph = () =>
    fixture.debugElement.query(By.directive(CustomGraphComponent))?.componentInstance as CustomGraphComponent;
  const answer = <T>({ data, isLoading }: ReturnType<typeof response<T>>, value: T) => {
    data.next(value);
    isLoading.next(false);
  };
  const unreachable = ({ isError, error }: ReturnType<typeof response<DataType[]>>) => {
    isError.next(true);
    error.next(new Error('Failed to fetch'));
  };

  afterEach(() => {
    fixture.destroy();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('opens saved graphs when the server cannot be reached', async () => {
    await mount();
    unreachable(dataTypes[0]);
    await settle();

    expect(text()).toContain("Can't reach scylla-server");
    expect(button('Select Run')).toBeUndefined();
    await saved.openGraphs([saved.graphs()[0].id]);
    await settle();

    expect(graph().hasData()).toBe(true);
    expect(graph().xWindow()).toEqual({ min: RECORDED, max: RECORDED + 60_000 });
  });

  it('shows Runs at their own times without the server too, when asked', async () => {
    await mount();
    const lines = [{ topic: 'A', unit: '', index: 0, points: toPoints([{ x: RECORDED + DAY, y: 1 }]) }];
    await saved.save({ name: 'Today', source: '', lines });
    unreachable(dataTypes[0]);
    await saved.openGraphs(saved.graphs().map(({ id }) => id));
    await settle();
    expect(graph().xWindow()!.max - graph().xWindow()!.min).toBe(60_000);

    button('Line Up Starts')!.click();
    await settle();

    expect(graph().xWindow()).toEqual({ min: RECORDED, max: RECORDED + DAY });
  });

  it('is still the error page with no saved graph to show', async () => {
    await mount(false);
    unreachable(dataTypes[0]);
    await settle();

    expect(graph()).toBeUndefined();
    expect(text()).toContain('Failed to fetch');
  });

  it('is whole again once the server answers, without a reload', async () => {
    await mount();
    unreachable(dataTypes[0]);
    await settle();
    await saved.openGraphs([saved.graphs()[0].id]);
    await settle();

    button('Try Again')!.click();
    await settle();
    expect(text()).toContain('Waiting for scylla-server');
    answer(dataTypes[1], [speed]);
    await settle();

    expect(text()).not.toContain('scylla-server');
    expect(button('Select Run')).toBeDefined();
    expect(saved.open().length).toBe(1);
  });

  it('need not wait for a server that never answers', async () => {
    await mount();

    button('Open Saved Graphs Without the Server')!.click();
    await settle();

    expect(graph()).toBeDefined();
  });

  describe('with the server', () => {
    beforeEach(async () => {
      await mount();
      answer(dataTypes[0], [speed]);
      TestBed.inject(TopicSelectionService).setSelectedDataTypes([speed]);
      await settle();
    });

    it('saves the Run on screen with every value as the server sent it, not as the graph rounds it', async () => {
      fixture.componentInstance.onRunSelected(run);
      answer(runData, seconds(RECORDED + DAY, 121));
      await settle();

      button('Saved Graphs')!.click();
      await settle();
      const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (b) => b.textContent!.trim() === 'Save'
      )!;
      save.click();
      await settle();

      const [graph] = saved.graphs();
      expect(graph).toMatchObject({ name: 'Run #7', source: 'Run #7', points: 121, startMs: RECORDED + DAY });
      const [line] = JSON.parse(await (await saved.toFile(graph))!.text()).graph.series[0].lines;
      expect(line[100]).toEqual([RECORDED + DAY + 100_000, 100 / 3]);
    });

    it('starts open graphs with the Run on screen, and shows all of both', async () => {
      await saved.openGraphs([saved.graphs()[0].id]);
      fixture.componentInstance.onRunSelected(run);
      answer(runData, seconds(RECORDED + DAY, 121));
      await settle();

      expect(graph().xWindow()).toEqual({ min: RECORDED + DAY, max: RECORDED + DAY + 120_000 });
      expect(saved.lines()[0].extent({ min: RECORDED + DAY, max: RECORDED + DAY + 60_000, canvasWidth: 500 })).toEqual({
        min: 0,
        max: 60
      });
    });

    it('starts them with the first live value after one is opened, and again on Restart from Now', async () => {
      const storage = TestBed.inject(Storage);
      const live = (time: number) => storage.addValue(speed.name, { time: String(time), values: ['1'], unit: 'mph' });
      const now = RECORDED + DAY;
      live(now - 5_000);
      await saved.openGraphs([saved.graphs()[0].id]);

      live(now);
      live(now + 1_000);
      await settle();
      expect(graph().xWindow()).toEqual({ min: now, max: now + 60_000 });
      // Live lines are never drawn beside a graph's own, long gone, times
      saved.liningUp.set(false);
      expect(saved.window()).toEqual({ min: now, max: now + 60_000 });
      expect(button('Restart from Now')).toBeDefined();

      button('Restart from Now')!.click();
      await settle();
      live(now + 9_000);
      await settle();
      expect(graph().xWindow()).toEqual({ min: now + 9_000, max: now + 69_000 });
      expect(
        graph()
          .data.get(`${speed.name} 0`)!
          .map(({ x }) => x)
      ).toEqual([now + 9_000]);
    });

    it('goes back to the usual live window once they are closed', async () => {
      await saved.openGraphs([saved.graphs()[0].id]);
      await settle();
      expect(fixture.nativeElement.querySelector('#graph-range-value')).toBeNull();

      saved.closeGraph(saved.graphs()[0].id);
      await settle();

      expect(graph().xWindow()).toBeUndefined();
      expect(fixture.nativeElement.querySelector('#graph-range-value')).not.toBeNull();
    });
  });
});
