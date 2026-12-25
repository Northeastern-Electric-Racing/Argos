import { ToastService } from 'src/ui/toast/toast.service';
import {
  ChangeDetectorRef,
  Component,
  computed,
  effect,
  OnDestroy,
  OnInit,
  signal,
  inject,
  viewChild,
  DestroyRef,
  ChangeDetectionStrategy,
  untracked
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Router } from '@angular/router';
import { BehaviorSubject, Subject, takeUntil } from 'rxjs';
import { getDataByDatatTypeNameAndTiming, getDataByDataTypeNameAndRunId } from 'src/api/data.api';
import { getAllDatatypes } from 'src/api/datatype.api';
import { getAllRuns } from 'src/api/run.api';
import { viewSavedLines } from 'src/api/saved-graph.api';
import { appRoutes } from 'src/app/app-routes';
import APIService from 'src/services/api.service';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { TopicSelectionService } from 'src/services/topic-selection.service';
import { RecordedGraph } from 'src/utils/saved-graph.utils';
import { DataValue } from 'src/utils/socket.utils';
import { DataType, FaultData, GraphData, ObservableGraphInfo, Run } from 'src/utils/types.utils';
import { ButtonComponent } from '../../components/argos-button/argos-button.component';
import { FaultButtonsComponent } from './graph-caption/fault-buttons/fault-buttons.component';
import { GeneralButtonsComponent, RangePreset } from './graph-caption/general-buttons/general-buttons.component';
import GraphSidebarComponent from './graph-sidebar/graph-sidebar.component';
import CustomGraphComponent from './graph/graph.component';
import LiveValueStripComponent from './live-value-strip/live-value-strip.component';
import SavedComparisonComponent from './saved-graphs/saved-comparison/saved-comparison.component';
import {
  SavedGraphsDialogComponent,
  SavedGraphsDialogData
} from './saved-graphs/saved-graphs-dialog/saved-graphs-dialog.component';
import { createSavedOverlay } from './saved-graphs/saved-overlay';
import LoadingPageComponent from 'src/components/loading-page/loading-page.component';
import SidebarToggleComponent from 'src/components/sidebar-toggle/sidebar-toggle.component';
import ErrorPageComponent from 'src/components/error-page/error-page.component';
import { numberInputClass } from 'src/ui/recipes/number-input';
import { injectIsMobile } from 'src/ui/layout/mobile';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { FormsModule, NgModel } from '@angular/forms';
import { DialogRef } from '@angular/cdk/dialog';

@Component({
  selector: 'graph-page',
  templateUrl: './graph-page.component.html',
  // 60px is the app nav bar.
  host: { class: 'block h-[calc(100vh-60px)]' },
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    LoadingPageComponent,
    SidebarToggleComponent,
    ErrorPageComponent,
    ButtonComponent,
    FaultButtonsComponent,
    GeneralButtonsComponent,
    GraphSidebarComponent,
    CustomGraphComponent,
    LiveValueStripComponent,
    SavedComparisonComponent,
    UiInputDirective,
    FormsModule
  ]
})
export default class GraphPageComponent implements OnInit, OnDestroy {
  private destroyRef = inject(DestroyRef);
  protected readonly rangeInputClass = numberInputClass('sm');
  protected readonly yAxisInputClass = numberInputClass('xs');
  private serverService = inject(APIService);
  private storage = inject(Storage);
  private toastService = inject(ToastService);
  private faultService = inject(FaultService);
  private topicSelectionService = inject(TopicSelectionService);
  private router = inject(Router); // for fault page navigation
  private route = inject(ActivatedRoute);
  private dialogService = inject(UiDialogService);
  private savedGraphsDialogRef?: DialogRef<void>;
  // Required: forces CD when the isLoading BehaviorSubject transitions during the initial CD cycle
  // (removing this re-introduces NG0100 on the loading→content branch flip). See PR #550 review thread.
  private cdr = inject(ChangeDetectorRef);

  // Emits when the selection is cleared, ending the subscriptions made for the previous data types.
  // Everything else lives until the page is destroyed.
  private dataTypeChange$ = new Subject<void>();

  // the local tracking of selected data types
  selectedDataTypes: DataType[] = [];

  // available data types queried from the server
  dataTypes: DataType[] = [];
  dataTypesIsLoading = true;
  dataTypesIsError = false;
  dataTypesError?: Error;

  // all Runs queried from the server
  allRuns: Run[] = [];
  runsIsLoading = true;

  // UI state variables
  // Picks which sidebar is rendered, so only one exists (and subscribes to live values) at a time. Topic selection
  // lives in TopicSelectionService, so it survives the switch.
  protected readonly isMobile = injectIsMobile();
  showSideBar = true;
  toggleSideBar = () => {
    this.showSideBar = !this.showSideBar;
  };
  selectedFault?: FaultData;
  onFaultPage: boolean = false;
  renderFaultPage = false;
  rightHeader: string = '';

  // GRAPH State variables
  realTime: boolean = true;
  run?: Run;
  // Historical-range state. Exactly one of these is set when the user is in historical mode.
  // Signals so derived computeds and downstream OnPush children update reliably even if
  // graph-page itself is later switched to OnPush change detection.
  selectedPresetMinutes = signal<number | undefined>(undefined);
  customLastXMinutes = signal<number | undefined>(undefined);
  customDateRange = signal<{ startMs: number; endMs: number } | undefined>(undefined);
  showMultiYaxis = false;
  toggleMultiYaxis = () => {
    this.showMultiYaxis = !this.showMultiYaxis;
  };
  isPaused = false;
  togglePause = () => {
    this.isPaused = !this.isPaused;
  };

  /** The saved graphs drawn under the graph, to compare with it and with each other. */
  protected readonly savedOverlay = createSavedOverlay({
    fetchView: viewSavedLines,
    onGone: ({ name }) =>
      this.toastService.add({ severity: 'warn', summary: 'Saved Graph Closed', detail: `"${name}" is no longer saved` })
  });
  // When the live data being compared with saved graphs began, and when the historical data on the page does
  private comparedLiveFrom?: number;
  private loadedFrom?: number;

  constructor() {
    effect(() => {
      this.savedOverlay.graphs();
      untracked(() => this.lineUpSavedGraphs());
    });
    this.destroyRef.onDestroy(() => {
      this.savedGraphsDialogRef?.close();
      this.savedOverlay.destroy();
    });
  }

  openSavedGraphsDialog = () => {
    this.savedGraphsDialogRef = this.dialogService.open<void, SavedGraphsDialogData>(SavedGraphsDialogComponent, {
      header: 'Saved Graphs',
      width: '820px',
      draggable: true,
      data: { overlay: this.savedOverlay, recorded: () => this.recordedOnPage() }
    });
  };

  /**
   * The recorded data on the page, for the server to save from its own database, or null with none (live values arrive
   * a point at a time). A Run goes by its id, not its points here: a long one is sent averaged down.
   */
  recordedOnPage(): RecordedGraph | null {
    if (this.realTime) return null;
    const loaded = this.selectedDataTypeValuesSubject.filter(({ updates }) => updates.value.some((line) => line.length > 0));
    if (loaded.length === 0) return null;
    const lines = loaded.flatMap(({ updates }) => updates.value.filter((line) => line.length > 0));
    return {
      source: this.rightHeader,
      topics: loaded.map(({ label }) => label),
      span: this.run
        ? { runId: this.run.id }
        : { fromMs: Math.min(...lines.map((line) => line[0].x)), toMs: Math.max(...lines.map((line) => line.at(-1)!.x)) }
    };
  }

  private graph = viewChild(CustomGraphComponent);

  /** Draws the saved graphs from now, in view from their start, so they line up with the car as it sets off. */
  startSavedGraphsNow = () => {
    const window = this.savedOverlay.xWindow();
    if (window) this.graph()?.showFrom(window.min);
    this.comparedLiveFrom = undefined;
    this.lineUpSavedGraphs();
  };

  /**
   * Lines the saved graphs' starts up with what they are compared to: live data from when they were first plotted
   * together, a Run or range from its start, or, with only saved graphs on the page, the first one's own times.
   */
  private lineUpSavedGraphs(): void {
    const live = this.realTime && this.selectedDataTypes.length > 0 && this.savedOverlay.graphs().length > 0;
    this.comparedLiveFrom = live ? this.comparedLiveFrom ?? Date.now() : undefined;
    this.savedOverlay.lineUpAt(live ? this.comparedLiveFrom : this.loadedFrom);
  }

  onClearGraph = () => {
    this.clearDataType();
    this.savedOverlay.closeAll();
  };

  rangePresets: RangePreset[] = [
    { label: '1 minute', minutes: 1 },
    { label: '2 minutes', minutes: 2 },
    { label: '5 minutes', minutes: 5 },
    { label: '10 minutes', minutes: 10 },
    { label: '15 minutes', minutes: 15 },
    { label: '30 minutes', minutes: 30 },
    { label: '1 hour', minutes: 60 },
    { label: '2 hours', minutes: 120 },
    { label: '4 hours', minutes: 240 },
    { label: '8 hours', minutes: 480 },
    { label: '24 hours', minutes: 1440 }
  ];

  historicalRangeActive = computed<boolean>(
    () =>
      this.selectedPresetMinutes() !== undefined ||
      this.customLastXMinutes() !== undefined ||
      this.customDateRange() !== undefined
  );

  customRangeActive = computed<boolean>(
    () => this.customLastXMinutes() !== undefined || this.customDateRange() !== undefined
  );

  customRangeCaption = computed<string | null>(() => {
    const lastX = this.customLastXMinutes();
    if (lastX !== undefined) return `Last ${this.formatMinutes(lastX)}`;
    const range = this.customDateRange();
    if (range !== undefined) return this.formatDateRange(range.startMs, range.endMs);
    return null;
  });

  // store the values for each selected data type.
  // When we are in live mode the data  is constantly udpated.
  // The Behvaorial subject is update just a single time when querying for data.
  // these should always be reset when switching between modes.
  selectedDataTypeValuesSubject: ObservableGraphInfo[] = [];
  selectedDataTypeValuesIsLoading = false; // specifically used for querying updates.
  selectedDataTypeValuesIsError = false;
  selectedDataTypeValuesError?: Error;
  dataPoints: number = 100;
  dataPointsChanged = false;
  yAxisMin: number | null = null;
  yAxisMax: number | null = null;
  // Range mode: 'time' for time-based range, 'points' for data point-based range
  rangeMode: 'time' | 'points' = 'time'; // Default to time-based
  timeRangeSeconds: number = 30; // Default to 30 seconds
  graphConfig = {
    maxPoints: this.dataPoints,
    yMin: this.yAxisMin,
    yMax: this.yAxisMax,
    rangeMode: this.rangeMode,
    timeRangeMs: this.timeRangeSeconds * 1000
  };
  onGraphConfigChange = () => {
    if (this.realTime) {
      this.onSetRealtime();
    }
    this.graphConfig = {
      maxPoints: this.dataPoints,
      yMin: this.yAxisMin,
      yMax: this.yAxisMax,
      rangeMode: this.rangeMode,
      timeRangeMs: this.timeRangeSeconds * 1000
    };
  };
  // Getter/setter to allow same function input for ngModel in template.
  get rangeValue(): number {
    return this.rangeMode === 'time' ? this.timeRangeSeconds : this.dataPoints;
  }
  set rangeValue(val: number) {
    if (this.rangeMode === 'time') {
      this.timeRangeSeconds = val;
    } else {
      this.dataPoints = val;
    }
  }

  /**
   * Keeps the range at 1 or more, in the field too, as develop's p-inputnumber [min]="1" did; native min only
   * marks the field invalid. The value is set on the form control, so a field already at 1 isn't left invalid.
   * An empty field (null) passes through.
   */
  protected onRangeValueChange(typed: number | null, field: NgModel) {
    const value = typed === null ? typed : Math.max(1, typed);
    if (value !== typed) field.control.setValue(value, { emitViewToModelChange: false });
    this.rangeValue = value as number;
    this.onGraphConfigChange();
  }

  toggleRangeMode = () => {
    this.rangeMode = this.rangeMode === 'time' ? 'points' : 'time';
    this.onGraphConfigChange();
  };

  // Run when page starts up
  ngOnInit(): void {
    this.queryDataTypes();
    this.run = undefined;

    // Subscribe to the topic selection service (persistent - should not be cleared)
    this.topicSelectionService
      .getSelectedDataTypes()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((dataTypes) => {
        // Only process if we have data types AND they're different from current selection
        if (dataTypes.length > 0 || this.selectedDataTypes.length > 0) {
          this.processDataTypeSelection(dataTypes);
        }
        this.updateUrl(dataTypes);
      });

    // Subscribe to URL changes to sync back to service
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.syncUrlToService(params);
    });

    this.onFaultPage = this.router.url.includes(appRoutes.faultsRoute());
    if (this.onFaultPage) this.initFaultPage();
    else this.initGeneralPage();
  }

  // All memory in use should be discarded here.
  ngOnDestroy(): void {
    this.selectedDataTypeValuesSubject.forEach((item) => {
      item.updates.complete();
    });
    this.selectedDataTypeValuesSubject = [];
    this.selectedDataTypeValuesSubject.length = 0;
  }

  // INITIALIZE PAGES (NgOninit options)
  private initGeneralPage = () => {
    // init
    this.realTime = true;
    this.selectedFault = undefined;
    this.renderFaultPage = false;
    this.clearHistoricalRangeState();
    this.rightHeader = `Real Time`;

    const runsQueryResponse = this.serverService.query<Run[]>(() => getAllRuns(), { queryKey: ['runs'] });
    runsQueryResponse.isLoading.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((isLoading: boolean) => {
      this.runsIsLoading = isLoading;
    });
    runsQueryResponse.error.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((error) => {
      if (error) {
        this.toastService.add({ severity: 'error', summary: 'Error', detail: error.message });
      }
    });
    runsQueryResponse.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((data) => {
      if (data) {
        this.allRuns = data;
      }
    });
  };
  private initFaultPage = () => {
    this.renderFaultPage = true;
    this.clearHistoricalRangeState();

    const selectedFaultSubscription = this.faultService.getSelectedFault();
    this.selectedFault = selectedFaultSubscription.value;
    if (!this.selectedFault) {
      this.router.navigate([appRoutes.faultsRoute()]);
    }
    selectedFaultSubscription.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((fault) => (this.selectedFault = fault));
    this.rightHeader = `Fault: ${this.selectedFault?.name}`;
  };

  private clearHistoricalRangeState() {
    this.selectedPresetMinutes.set(undefined);
    this.customLastXMinutes.set(undefined);
    this.customDateRange.set(undefined);
  }

  // Reset graph state and switch into Run mode when a run is selected.
  onRunSelected = (run: Run) => {
    this.isPaused = false;

    // Clear existing state first
    this.clearDataType();

    this.run = run;
    this.realTime = false;
    this.clearHistoricalRangeState();
    this.selectedDataTypeValuesSubject = [];
    this.selectedDataTypeValuesIsLoading = false;
    this.selectedDataTypeValuesIsError = false;
    this.selectedDataTypeValuesError = undefined;
    this.rightHeader = 'Run #' + run.id;

    // Re-apply current selection from service to trigger data load for this run
    const currentSelection = this.topicSelectionService.getSelectedDataTypes().value;
    this.processDataTypeSelection(currentSelection);
  };

  private startHistoricalQuery() {
    this.isPaused = false;
    this.run = undefined;
    this.realTime = false;
    this.selectedDataTypeValuesIsLoading = false;
    this.selectedDataTypeValuesIsError = false;
    this.selectedDataTypeValuesError = undefined;
    this.rightHeader = 'Historical';

    // Re-apply current selection from service to trigger data load for this time range
    const currentSelection = this.topicSelectionService.getSelectedDataTypes().value;
    this.processDataTypeSelection(currentSelection);
  }

  onSelectPreset = (minutes: number) => {
    this.clearDataType();
    this.clearHistoricalRangeState();
    this.selectedPresetMinutes.set(minutes);
    this.startHistoricalQuery();
  };

  onApplyCustomLastX = (totalMinutes: number) => {
    this.clearDataType();
    this.clearHistoricalRangeState();
    this.customLastXMinutes.set(totalMinutes);
    this.startHistoricalQuery();
  };

  onApplyCustomDateRange = (startMs: number, endMs: number) => {
    this.clearDataType();
    this.clearHistoricalRangeState();
    this.customDateRange.set({ startMs, endMs });
    this.startHistoricalQuery();
  };

  private formatMinutes(mins: number): string {
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
  }

  private formatDateRange(startMs: number, endMs: number): string {
    const start = new Date(startMs);
    const end = new Date(endMs);
    const sameDay =
      start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth() && start.getDate() === end.getDate();
    const dateOpts: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric' };
    const timeOpts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false };
    const startStr = `${start.toLocaleDateString('en-US', dateOpts)} ${start.toLocaleTimeString('en-US', timeOpts)}`;
    const endStr = sameDay
      ? end.toLocaleTimeString('en-US', timeOpts)
      : `${end.toLocaleDateString('en-US', dateOpts)} ${end.toLocaleTimeString('en-US', timeOpts)}`;
    return `${startStr} → ${endStr}`;
  }

  // get real time ready
  onSetRealtime = () => {
    // Clear existing state first
    this.clearDataType();

    this.run = undefined;
    this.realTime = true;
    // Clear pause explicitly: today the only path back to RT is via the historical-mode
    // Realtime button (which goes through startHistoricalQuery — also clears pause), but
    // making the reset explicit here keeps the invariant local to the transition itself.
    this.isPaused = false;
    this.clearHistoricalRangeState();
    this.selectedDataTypeValuesSubject = [];
    this.selectedDataTypeValuesIsLoading = false;
    this.selectedDataTypeValuesIsError = false;
    this.selectedDataTypeValuesError = undefined;
    this.rightHeader = 'Real Time';

    // Re-apply current selection from service to trigger real-time data subscription
    const currentSelection = this.topicSelectionService.getSelectedDataTypes().value;
    this.processDataTypeSelection(currentSelection);
  };

  /**
   * Queries the datatypes from the server.
   */
  private queryDataTypes() {
    const dataTypesQueryResponse = this.serverService.query<DataType[]>(getAllDatatypes);
    dataTypesQueryResponse.isLoading.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((isLoading: boolean) => {
      this.dataTypesIsLoading = isLoading;
      this.cdr.detectChanges();
    });
    dataTypesQueryResponse.error.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((error) => {
      if (error) {
        this.dataTypesIsError = true;
        this.dataTypesError = error;
      }
    });
    dataTypesQueryResponse.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((data) => {
      if (data) {
        this.dataTypes = data;
        // Once the datatypes are actually loaded, sync to url
        this.syncUrlToService(this.route.snapshot.queryParamMap);
        this.updateUrl(this.topicSelectionService.getSelectedDataTypes().value);
      }
    });
  }

  private syncUrlToService(params: ParamMap) {
    if (this.dataTypes.length === 0) return;

    const topicsParam = params.get('topics');
    if (!topicsParam) return;

    // URL → service is additive only. The service is source of truth; the URL is a view of
    // it (kept in sync by updateUrl). When URL and service diverge, we only add what the URL
    // contributes (deep-link hydration) — never remove. Removals come from explicit UI actions.
    const topicNames = new Set(topicsParam.split(','));
    const topicsFromUrl = this.dataTypes.filter((dt) => topicNames.has(dt.name));
    this.topicSelectionService.addDataTypes(topicsFromUrl);
  }

  private updateUrl(selectedDataTypes: DataType[]) {
    if (this.dataTypes.length === 0) return;

    const topics = selectedDataTypes.map((dt) => dt.name).join(',') || null;

    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { topics },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  private processRealTimeDataTypeSelection = (dataTypes: DataType[]) => {
    dataTypes.forEach((dataType) => {
      const key = dataType.name;
      const target = this.selectedDataTypeValuesSubject.find((s) => s.label === key);
      const valuesSubject = this.storage.get(key);

      if (target !== undefined) {
        valuesSubject
          .pipe(takeUntil(this.dataTypeChange$), takeUntilDestroyed(this.destroyRef))
          .subscribe((value: DataValue) => {
            // Skip processing if paused
            if (this.isPaused) {
              return;
            }

            const newPoints: GraphData[][] = value.values.map((val) => {
              return [{ x: +value.time, y: +val }];
            });

            target.updates.next(newPoints);
          });
      }
    });
  };

  private processHistoricalDataTypeSelection = (dataTypes: DataType[]) => {
    this.selectedDataTypeValuesIsLoading = true;
    this.selectedDataTypeValuesIsError = false;
    this.selectedDataTypeValuesError = undefined;
    dataTypes.forEach((dataType) => {
      let queryFn: () => Promise<Response>;
      if (this.run !== undefined) {
        queryFn = () => getDataByDataTypeNameAndRunId(dataType.name, this.run!.id);
      } else if (this.customDateRange() !== undefined) {
        // Anchor the lookback at endMs and treat the span as `before` minutes. The backend's
        // Timing payload is minute-granularity, so we ceil; this can return up to ~60s of
        // extra data on the start side relative to the picker (which exposes seconds), which
        // is preferable to losing data — a "5:00:30 → 5:05:15" pick fetches "5:00:15 → 5:05:15".
        const { startMs, endMs } = this.customDateRange()!;
        const beforeMinutes = Math.max(1, Math.ceil((endMs - startMs) / 60000));
        queryFn = () =>
          getDataByDatatTypeNameAndTiming(dataType.name, {
            time: endMs,
            before: beforeMinutes,
            after: 0
          });
      } else if (this.selectedPresetMinutes() !== undefined || this.customLastXMinutes() !== undefined) {
        const minutes = (this.selectedPresetMinutes() ?? this.customLastXMinutes())!;
        queryFn = () =>
          getDataByDatatTypeNameAndTiming(dataType.name, {
            time: new Date().getTime(),
            before: minutes,
            after: 0
          });
      } else {
        queryFn = () => {
          return getDataByDatatTypeNameAndTiming(dataType.name, {
            time: this.selectedFault?.lastSeen.getTime() ?? 0,
            before: 2,
            after: 2
          });
        };
      }

      const dataQueryResponse = this.serverService.query<DataValue[]>(queryFn);

      dataQueryResponse.error
        .pipe(takeUntil(this.dataTypeChange$), takeUntilDestroyed(this.destroyRef))
        .subscribe((error) => {
          if (error) {
            this.selectedDataTypeValuesIsError = true;
            this.selectedDataTypeValuesError = error;
          }
        });

      dataQueryResponse.isLoading
        .pipe(takeUntil(this.dataTypeChange$), takeUntilDestroyed(this.destroyRef))
        .subscribe((isLoading: boolean) => {
          this.selectedDataTypeValuesIsLoading = isLoading;
        });

      dataQueryResponse.data.pipe(takeUntil(this.dataTypeChange$), takeUntilDestroyed(this.destroyRef)).subscribe((data) => {
        if (data) {
          const graphData: GraphData[][] = [];
          data.forEach((dataValue) => {
            dataValue.values.forEach((val, i) => {
              if (graphData[i]) {
                graphData[i].push({ x: +dataValue.time, y: +val });
              } else {
                graphData[i] = [{ x: +dataValue.time, y: +val }];
              }
            });
          });

          let target = this.selectedDataTypeValuesSubject.find((s) => s.label === dataType.name);

          if (!target) {
            // (shouldn't normally happen, but keep it safe)
            target = { label: dataType.name, updates: new BehaviorSubject<GraphData[][]>([]) };
            this.selectedDataTypeValuesSubject.push(target);
          }

          target.updates.next(graphData);
          const starts = graphData.flatMap((line) => line.slice(0, 1).map(({ x }) => x));
          this.loadedFrom = Math.min(this.loadedFrom ?? Infinity, ...starts);
          if (this.loadedFrom === Infinity) this.loadedFrom = undefined;
          this.lineUpSavedGraphs();
        }
      });
    });
  };

  /**
   * Processes data type selection changes from the service.
   * This is called when the service emits a new selection.
   * @param dataTypes The new array of selected data types
   */
  private processDataTypeSelection = (dataTypes: DataType[]) => {
    this.clearDataType();
    this.selectedDataTypes = dataTypes;

    this.selectedDataTypeValuesSubject = dataTypes.map((dt) => ({
      label: dt.name,
      updates: new BehaviorSubject<GraphData[][]>([])
    }));

    if (this.realTime) {
      this.processRealTimeDataTypeSelection(dataTypes);
    } else if (this.run !== undefined || this.selectedFault !== undefined || this.historicalRangeActive()) {
      this.processHistoricalDataTypeSelection(dataTypes); // ← pass whole array
    } else {
      this.toastService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'No run selected. Please select a run or choose "Real Time".'
      });
    }
    this.lineUpSavedGraphs();
  };

  clearGraph = 0;

  clearDataType: () => void = () => {
    // End the subscriptions made for the previous data types
    this.dataTypeChange$.next();

    // Clear and complete existing subjects to prevent memory leaks
    this.selectedDataTypeValuesSubject.forEach((item) => {
      item.updates.complete();
    });
    this.selectedDataTypeValuesSubject = []; // More explicit reset
    this.loadedFrom = undefined;

    // Reset loading states
    this.selectedDataTypeValuesIsLoading = false;
    this.selectedDataTypeValuesIsError = false;
    this.selectedDataTypeValuesError = undefined;
    this.clearGraph++;
  };
}
