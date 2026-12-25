import { computed, effect, Injectable, Signal, signal, untracked, WritableSignal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject, defer, finalize, interval, Observable, ReplaySubject, share, Subject } from 'rxjs';
import { DataValue, TimerData, TimerStorageMap } from 'src/utils/socket.utils';
import { RunLaps, Track } from 'src/utils/types.utils';

/** How often topics nothing reads any more leave the list the server sends this client. */
export const TOPIC_SWEEP_MS = 2500;

/**
 * A topic's latest value as a signal, undefined until one arrives. It carries the topic it reads, so a widget's graph
 * link can list the same topics it shows.
 */
export type WatchedTopic<T> = Signal<T | undefined> & {
  /** The topic read now; undefined reads nothing. */
  topic: Signal<string | undefined>;
  /** False for a topic the graph page cannot show (mock or unstored): it gets no graph link. */
  graphable?: boolean;
};

type Topic = {
  /** Fed by addValue. */
  values: Subject<DataValue>;
  /** What get() returns: shared by its readers, replaying the latest value while any remain. */
  stream: Observable<DataValue>;
};

/**
 * Service for interacting with the storage
 */
@Injectable({ providedIn: 'root' })
export default class Storage {
  private topicStreams = new Map<string, Topic>();
  /** What watch() reads: each topic's latest value, kept while it has readers. */
  private latest = new Map<string, WritableSignal<DataValue | undefined>>();
  /** How many readers each topic has: one per watch(), plus one for get()'s stream while it has subscribers. */
  private readers = new Map<string, number>();
  /** The topics with at least one reader. */
  private read = new Set<string>();
  /** The topics whose last reader left since the last sweep. The server still sends them, so a topic read again before the sweep never leaves its list. */
  private released = new Set<string>();
  private onTopicsChange: (topics: string[]) => void = () => undefined;
  private publishScheduled = false;

  private timerStorage: TimerStorageMap = new Map<string, Subject<TimerData>>();

  private currentRunId = new BehaviorSubject<number | undefined>(undefined);
  private tracks = new BehaviorSubject<Track[]>([]);
  private liveLaps = new BehaviorSubject<RunLaps | undefined>(undefined);

  private resolution: number = 100;

  constructor() {
    interval(TOPIC_SWEEP_MS)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.sweep());
  }

  /**
   * Live values of one topic, replaying the latest to late subscribers. The first subscriber
   * adds the topic to the list the server sends at once; after the last leaves, the next sweep
   * removes it.
   */
  public get = (key: string): Observable<DataValue> => {
    let topic = this.topicStreams.get(key);
    if (!topic) {
      const values = new Subject<DataValue>();
      const stream = defer(() => {
        this.addReader(key);
        return values;
      }).pipe(
        finalize(() => this.removeReader(key)),
        share({ connector: () => new ReplaySubject<DataValue>(1) })
      );
      topic = { values, stream };
      this.topicStreams.set(key, topic);
    }
    return topic.stream;
  };

  /**
   * The latest value of a topic as a signal, undefined until one arrives: the whole value, or its first field parsed
   * with `parse`. The topic may read signals, such as a component's inputs: the value follows it, and an undefined
   * topic reads nothing. Call it in an injection context (a component's field or constructor); the topic stays on the
   * server's list while that component lives, and an old topic leaves it at the next sweep once nothing reads it.
   */
  public watch(topic: () => string | undefined): WatchedTopic<DataValue>;
  public watch<T>(
    topic: () => string | undefined,
    parse: (raw: string) => T,
    options?: { graphable?: boolean }
  ): WatchedTopic<T>;
  public watch<T>(
    topic: () => string | undefined,
    parse?: (raw: string) => T,
    options: { graphable?: boolean } = {}
  ): WatchedTopic<DataValue | T> {
    const current = computed(topic);
    effect((onCleanup) => {
      const key = current();
      if (key === undefined) return;
      untracked(() => this.addReader(key));
      onCleanup(() => this.removeReader(key));
    });
    const latest = computed(() => {
      const key = current();
      if (key === undefined) return undefined;
      // Make the topic's signal outside tracking, then track reading it
      const value = untracked(() => this.latestOf(key));
      return value();
    });
    const value: Signal<DataValue | T | undefined> = parse
      ? computed(() => {
          const raw = latest();
          return raw === undefined ? undefined : parse(raw.values[0]);
        })
      : latest;
    return Object.assign(value, { topic: current, graphable: options.graphable });
  }

  /** Delivers a value to the topic's readers; a topic nothing reads drops it. */
  public addValue = (key: string, value: DataValue): void => {
    this.topicStreams.get(key)?.values.next(value);
    if (this.readers.has(key)) this.latestOf(key).set(value);
  };

  private latestOf = (key: string): WritableSignal<DataValue | undefined> => {
    let latest = this.latest.get(key);
    if (!latest) {
      latest = signal<DataValue | undefined>(undefined);
      this.latest.set(key, latest);
    }
    return latest;
  };

  /** Counts a reader: a watch(), or get()'s stream while it has subscribers. */
  private addReader = (key: string): void => {
    const count = this.readers.get(key) ?? 0;
    this.readers.set(key, count + 1);
    if (count === 0) this.setRead(key, true);
  };

  private removeReader = (key: string): void => {
    const count = (this.readers.get(key) ?? 0) - 1;
    if (count > 0) {
      this.readers.set(key, count);
      return;
    }
    this.readers.delete(key);
    // Like get()'s replay, the latest value goes with the last reader
    this.latest.get(key)?.set(undefined);
    this.setRead(key, false);
  };

  /** The topics the server sends this client: those read now, plus those released since the last sweep. */
  public getTopics = (): string[] => {
    return [...new Set([...this.read, ...this.released])];
  };

  /** Calls listener with the full topic list each time it changes: when a topic is first read, and at a sweep after releases. */
  public setTopicsListener = (listener: (topics: string[]) => void): void => {
    this.onTopicsChange = listener;
  };

  private setRead = (key: string, reading: boolean): void => {
    if (!reading) {
      this.read.delete(key);
      this.released.add(key);
      return;
    }
    this.read.add(key);
    // A released topic is still on the server's list
    if (!this.released.has(key)) this.schedulePublish();
  };

  /** Drops the released topics; those read again since are in read, so they stay on the list. */
  private sweep = (): void => {
    if (this.released.size === 0) return;
    this.released.clear();
    this.publish();
  };

  /** Publishes at the end of the task, so a page's many get()s add their topics in one list. */
  private schedulePublish = (): void => {
    if (this.publishScheduled) return;
    this.publishScheduled = true;
    queueMicrotask(() => {
      this.publishScheduled = false;
      this.publish();
    });
  };

  private publish = (): void => {
    this.onTopicsChange(this.getTopics());
  };

  public getCurrentRunId = () => {
    return this.currentRunId;
  };

  public setCurrentRunId = (runId?: number) => {
    this.currentRunId.next(runId);
  };

  public getTracks = () => {
    return this.tracks;
  };

  public setTracks = (tracks: Track[]) => {
    this.tracks.next(tracks);
  };

  public getLiveLaps = () => {
    return this.liveLaps;
  };

  public setLiveLaps = (laps: RunLaps) => {
    this.liveLaps.next(laps);
  };

  public setResolution = (resolution: number) => {
    this.resolution = resolution;
  };

  public getResolution = (): number => {
    return this.resolution;
  };

  public getTimerData = (key: string): Subject<TimerData> => {
    const subject = this.timerStorage.get(key);
    if (!subject) {
      const subject = new Subject<TimerData>();
      this.timerStorage.set(key, subject);
      return subject;
    }
    return subject;
  };

  public addTimerValue = (key: string, value: TimerData) => {
    const subject = this.getTimerData(key);
    subject.next(value);
  };
}
