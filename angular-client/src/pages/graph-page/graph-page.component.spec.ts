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
import { DataValue } from 'src/utils/socket.utils';
import { DataType, Run } from 'src/utils/types.utils';
import GraphPageComponent from './graph-page.component';
import GraphSidebarDesktopComponent from './graph-sidebar/graph-sidebar-desktop/graph-sidebar-desktop.component';
import CustomGraphComponent from './graph/graph.component';
import { timeAt, timeColumn, valueAt, valueColumn } from './saved-graphs/packed-columns.utils';
import { packSavedGraph, unpackSavedGraph } from './saved-graphs/saved-graph-file.utils';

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
describe('GraphPageComponent — saved graphs', () => {
  const voltage: DataType = { name: 'BMS/Pack/Voltage', unit: 'V' };
  const speed: DataType = { name: 'MPU/State/Speed', unit: 'mph' };
  const START = 1_766_620_000_000;
  let fixture: ComponentFixture<GraphPageComponent>;
  let page: GraphPageComponent;
  let storage: Storage;
  let toasts: ToastService;
  const datapoint = (time: number, ...values: number[]) => ({ time, values }) as unknown as DataValue;

  beforeEach(async () => {
    // What scylla-server answers
    const answers: Record<string, unknown> = {
      '/datatypes': [voltage, speed],
      '/runs': [],
      [`/data/${encodeURIComponent(voltage.name)}/12`]: [
        datapoint(START, 401.3),
        datapoint(START + 10, 0.33333334),
        datapoint(START + 20, 401.123456)
      ],
      [`/data/${encodeURIComponent(speed.name)}/12`]: [datapoint(START + 5, 31, -2.5), datapoint(START + 15, 32, -2.25)]
    };
    vi.stubGlobal('fetch', async (url: string) => {
      const path = Object.keys(answers).find((ending) => url.endsWith(ending));
      return path ? Response.json(answers[path]) : new Response('Not found', { status: 404 });
    });

    await TestBed.configureTestingModule({
      imports: [GraphPageComponent],
      providers: [
        fakeViewport(1024).provider,
        {
          provide: ActivatedRoute,
          useValue: {
            queryParamMap: new BehaviorSubject(convertToParamMap({})),
            snapshot: { queryParamMap: convertToParamMap({}) }
          }
        },
        { provide: Router, useValue: { url: '/graph', navigate: vi.fn().mockResolvedValue(true) } }
      ]
    }).compileComponents();
    storage = TestBed.inject(Storage);
    toasts = TestBed.inject(ToastService);
    TestBed.inject(TopicSelectionService).setSelectedDataTypes([voltage, speed]);
    fixture = TestBed.createComponent(GraphPageComponent);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    page = fixture.componentInstance;
    await vi.waitFor(() => expect(button('Open Saved')).toBeTruthy());
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  const button = (label: string) =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      ({ textContent }) => textContent.trim() === label
    )!;
  const graph = () =>
    fixture.debugElement.query(By.directive(CustomGraphComponent)).componentInstance as CustomGraphComponent;
  const drawnFrom = () =>
    graph()
      .savedGraph()
      .map(({ times }) => timeAt(times, 0));

  async function selectRun() {
    page.onRunSelected({ id: 12 } as Run);
    fixture.componentRef.changeDetectorRef.markForCheck();
    await vi.waitFor(() =>
      expect(page.selectedDataTypeValuesSubject.every(({ updates }) => updates.value.length)).toBe(true)
    );
    await fixture.whenStable();
  }

  /** A saved graph's file, its one point at `time`. */
  const savedFile = async (name: string, time: number, topic = voltage.name) =>
    new File(
      [
        await packSavedGraph({
          name: 'Saved',
          source: 'Run #1',
          savedAt: 0,
          series: [
            {
              topic,
              unit: 'V',
              lines: [{ times: timeColumn(Float64Array.of(time)), values: valueColumn(Float64Array.of(400.5)) }]
            }
          ]
        })
      ],
      name
    );

  /** Picks files in the page's file input, as its Open Saved button's picker does. */
  async function open(...files: File[]) {
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    await vi.waitFor(() => expect(button('Open Saved')?.disabled).toBe(false));
    await fixture.whenStable();
  }

  it('saves every point of the Run on screen as scylla-server sent it, not as rounded for the graph', async () => {
    const blobs: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: (blob: Blob) => blobs.push(blob), revokeObjectURL: vi.fn() })
    );
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    expect(button('Save Graph').disabled).toBe(true);
    await selectRun();
    expect(button('Save Graph').disabled).toBe(false);

    button('Save Graph').click();
    await vi.waitFor(() => expect(blobs.length).toBe(1));

    const link = clicked.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(link.download).toBe('Run 12 2025-12-24 18.46.40.argosgraph');
    const saved = await unpackSavedGraph(new Uint8Array(await blobs[0].arrayBuffer()));
    expect(saved).toMatchObject({ name: 'Run 12 2025-12-24 18.46.40', source: 'Run #12' });
    expect(
      saved.series.map(({ topic, unit, lines }) => [
        topic,
        unit,
        ...lines.map(({ times, values }) => Array.from(times.raw, (_, i) => [timeAt(times, i), valueAt(values, i)]))
      ])
    ).toEqual([
      [
        voltage.name,
        'V',
        [
          [START, 401.3],
          [START + 10, 0.33333334],
          [START + 20, 401.123456]
        ]
      ],
      [
        speed.name,
        'mph',
        [
          [START + 5, 31],
          [START + 15, 32]
        ],
        [
          [START + 5, -2.5],
          [START + 15, -2.25]
        ]
      ]
    ]);
  });

  it("opens several files over the Run on screen, named by file and lined up with the Run's start", async () => {
    await selectRun();
    await open(await savedFile('Lap 1.argosgraph', 5_000), await savedFile('Lap 2.argosgraph', 90_000));

    expect(button('Lap 1').getAttribute('aria-pressed')).toBe('true');
    expect(button('Lap 2')).toBeTruthy();
    expect(drawnFrom()).toEqual([START, START]);
    // Wide enough for the Run too
    expect(graph().xWindow()).toEqual({ min: START, max: START + 20 });
  });

  it('goes back to the graph as it was once they are all closed, with focus on Open Saved', async () => {
    await selectRun();
    await open(await savedFile('Lap 1.argosgraph', 5_000), await savedFile('Lap 2.argosgraph', 90_000));
    button('Close All').click();
    await fixture.whenStable();

    expect([graph().savedGraph(), graph().xWindow()]).toEqual([[], undefined]);
    expect(document.activeElement).toBe(button('Open Saved'));
  });

  it('says which file it could not open, and opens the rest', async () => {
    await open(new File(['time,Voltage'], 'export.csv'), await savedFile('Lap 1.argosgraph', 5_000));

    expect(toasts.toasts().map(({ summary, detail }) => [summary, detail])).toEqual([
      ["Couldn't open export.csv", 'Not a saved graph']
    ]);
    expect(button('Lap 1')).toBeTruthy();
  });

  it('starts them where live data is, and from its latest point again on request', async () => {
    const live = (time: number) => storage.addValue(voltage.name, datapoint(time, 400));
    live(START);
    await open(await savedFile('Lap 1.argosgraph', 5_000));
    expect(drawnFrom()).toEqual([START]);

    live(START + 700);
    await fixture.whenStable();
    expect(drawnFrom()).toEqual([START]);
    button('Restart From Now').click();
    await fixture.whenStable();
    expect(drawnFrom()).toEqual([START + 700]);
  });

  it('shows them at their own times until live data arrives', async () => {
    await open(await savedFile('Lap 1.argosgraph', 5_000));
    expect(drawnFrom()).toEqual([5_000]);

    storage.addValue(voltage.name, datapoint(START, 400));
    await fixture.whenStable();
    expect(drawnFrom()).toEqual([START]);
  });
});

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
