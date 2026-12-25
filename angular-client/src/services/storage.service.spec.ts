import {
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  inject,
  input,
  runInInjectionContext,
  signal
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import Storage, { TOPIC_SWEEP_MS } from './storage.service';
import { DataValue } from 'src/utils/socket.utils';

const value = (v: string): DataValue => ({ values: [v], time: '0', unit: 'x' });

/** Ends the task, which sends the topics added in it. */
const endTask = () => Promise.resolve();
/** Runs the next sweep, which removes the topics nothing reads any more. */
const sweep = () => vi.advanceTimersByTime(TOPIC_SWEEP_MS);
const sorted = (topics: string[]) => [...topics].sort();

describe('Storage (topic subscriptions)', () => {
  let storage: Storage;
  let changes: string[][];

  beforeEach(() => {
    vi.useFakeTimers();
    storage = TestBed.inject(Storage);
    changes = [];
    // Lists are sets: compare them sorted
    storage.setTopicsListener((topics) => changes.push([...topics].sort()));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads no topics before anything subscribes', async () => {
    await endTask();
    sweep();
    expect(storage.getTopics()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('does not read a topic that is only fetched, not subscribed', async () => {
    storage.get('A/B');
    await endTask();
    expect(storage.getTopics()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('adds every topic first read in a task in one change, without waiting for a sweep', async () => {
    ['E/F', 'A/B', 'C/D'].forEach((topic) => storage.get(topic).subscribe());
    expect(changes).toEqual([]);
    await endTask();
    expect(changes).toEqual([['A/B', 'C/D', 'E/F']]);
    expect(sorted(storage.getTopics())).toEqual(['A/B', 'C/D', 'E/F']);
  });

  it('counts readers of the same topic once', async () => {
    const first = storage.get('A/B').subscribe();
    storage.get('A/B').subscribe();
    await endTask();
    first.unsubscribe();
    sweep();
    expect(changes).toEqual([['A/B']]);
  });

  it('keeps a topic whose last reader left until the next sweep, then removes it', async () => {
    storage.get('A/B').subscribe();
    const leaving = storage.get('C/D').subscribe();
    await endTask();
    leaving.unsubscribe();
    await endTask();
    expect(sorted(storage.getTopics())).toEqual(['A/B', 'C/D']);
    sweep();
    expect(changes).toEqual([['A/B', 'C/D'], ['A/B']]);
  });

  it('removes every topic a page read in one change at the sweep after the page leaves', async () => {
    const page = ['A/B', 'C/D', 'E/F'].map((topic) => storage.get(topic).subscribe());
    storage.get('G/H').subscribe();
    await endTask();
    page.forEach((subscription) => subscription.unsubscribe());
    sweep();
    expect(changes).toEqual([['A/B', 'C/D', 'E/F', 'G/H'], ['G/H']]);
  });

  it('never removes a topic read again before the sweep, as on a page switch', async () => {
    const leaving = storage.get('A/B').subscribe();
    await endTask();
    leaving.unsubscribe();
    storage.get('A/B').subscribe();
    await endTask();
    sweep();
    sweep();
    // The sweep after a release sends the list again, unchanged
    expect(changes).toEqual([['A/B'], ['A/B']]);
  });

  it('sends nothing at a sweep when no topic was left', async () => {
    storage.get('A/B').subscribe();
    await endTask();
    sweep();
    sweep();
    expect(changes).toEqual([['A/B']]);
  });

  it('delivers values to subscribers of the topic', () => {
    const seen: string[] = [];
    storage.get('A/B').subscribe((v) => seen.push(v.values[0]));
    storage.addValue('A/B', value('1'));
    storage.addValue('C/D', value('2'));
    expect(seen).toEqual(['1']);
  });

  it('replays the latest value to a late subscriber', () => {
    storage.get('A/B').subscribe();
    storage.addValue('A/B', value('1'));
    storage.addValue('A/B', value('2'));
    const seen: string[] = [];
    storage.get('A/B').subscribe((v) => seen.push(v.values[0]));
    expect(seen).toEqual(['2']);
  });

  it('forgets the latest value as soon as nothing reads the topic, before the sweep', () => {
    const reader = storage.get('A/B').subscribe();
    storage.addValue('A/B', value('1'));
    reader.unsubscribe();
    const seen: string[] = [];
    storage.get('A/B').subscribe((v) => seen.push(v.values[0]));
    expect(seen).toEqual([]);
  });
});

describe('Storage.watch', () => {
  let storage: Storage;
  let changes: string[][];
  let injectors: EnvironmentInjector[];

  /** A reader with its own lifetime, like a component: destroying it ends its watch()es. */
  const reader = () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    injectors.push(injector);
    return injector;
  };
  /** Destroys a reader, as when its component leaves the page. */
  const leave = (injector: EnvironmentInjector) => {
    injector.destroy();
    injectors = injectors.filter((other) => other !== injector);
  };
  const watchIn = (injector: EnvironmentInjector, topic: () => string | undefined) =>
    runInInjectionContext(injector, () => storage.watch(topic));
  /** Runs pending effects, then ends the task. */
  const settle = async () => {
    TestBed.tick();
    await endTask();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    storage = TestBed.inject(Storage);
    changes = [];
    injectors = [];
    storage.setTopicsListener((topics) => changes.push([...topics].sort()));
  });

  afterEach(() => {
    injectors.forEach((injector) => injector.destroy());
    vi.useRealTimers();
  });

  it('holds no value until one arrives, then the latest', async () => {
    const watched = watchIn(reader(), () => 'A/B');
    await settle();
    expect(watched()).toBeUndefined();
    storage.addValue('A/B', value('1'));
    storage.addValue('A/B', value('2'));
    storage.addValue('C/D', value('3'));
    expect(watched()?.values[0]).toBe('2');
  });

  it('adds the watched topics of a task in one change', async () => {
    const page = reader();
    watchIn(page, () => 'A/B');
    watchIn(page, () => 'C/D');
    await settle();
    expect(changes).toEqual([['A/B', 'C/D']]);
  });

  it('removes the topic at the sweep after its reader is destroyed', async () => {
    const page = reader();
    watchIn(page, () => 'A/B');
    watchIn(reader(), () => 'C/D');
    await settle();
    leave(page);
    await settle();
    expect(sorted(storage.getTopics())).toEqual(['A/B', 'C/D']);
    sweep();
    expect(changes).toEqual([['A/B', 'C/D'], ['C/D']]);
  });

  it('follows a topic that depends on a signal, dropping the old one at the next sweep', async () => {
    const segment = signal(1);
    const watched = watchIn(reader(), () => `seg/${segment()}`);
    await settle();
    storage.addValue('seg/1', value('1'));
    expect(watched()?.values[0]).toBe('1');

    segment.set(2);
    expect(watched()).toBeUndefined();
    await settle();
    storage.addValue('seg/1', value('old'));
    storage.addValue('seg/2', value('2'));
    expect(watched()?.values[0]).toBe('2');
    sweep();
    expect(changes).toEqual([['seg/1'], ['seg/1', 'seg/2'], ['seg/2']]);
  });

  it('counts a watch and a subscription of the same topic as readers of one topic', async () => {
    const page = reader();
    watchIn(page, () => 'A/B');
    const subscription = storage.get('A/B').subscribe();
    await settle();
    leave(page);
    sweep();
    expect(storage.getTopics()).toEqual(['A/B']);
    subscription.unsubscribe();
    sweep();
    expect(changes).toEqual([['A/B'], []]);
  });

  it('reads nothing while the topic is undefined', async () => {
    const topic = signal<string | undefined>(undefined);
    const watched = watchIn(reader(), () => topic());
    await settle();
    expect(watched()).toBeUndefined();
    expect(changes).toEqual([]);

    topic.set('A/B');
    await settle();
    expect(changes).toEqual([['A/B']]);
  });

  it('forgets the latest value once nothing reads the topic', async () => {
    const first = reader();
    watchIn(first, () => 'A/B');
    await settle();
    storage.addValue('A/B', value('1'));
    leave(first);
    const watched = watchIn(reader(), () => 'A/B');
    await settle();
    expect(watched()).toBeUndefined();
  });
});

/**
 * A widget that shows one topic's latest value, as real widgets call watch(): in a field initializer, so its
 * effect is a component effect that runs at change detection. OnPush, so it redraws only when the signal changes.
 */
@Component({
  selector: 'watch-probe',
  template: `<span>{{ latest() ?? 'none' }}</span>`,
  changeDetection: ChangeDetectionStrategy.OnPush
})
class WatchProbeComponent {
  topic = input('A/B');
  protected latest = inject(Storage).watch(
    () => this.topic(),
    (raw) => raw
  );
}

describe('Storage.watch in a component', () => {
  let storage: Storage;
  let changes: string[][];

  /** Creates a probe on the topic; nothing runs until its first change detection. */
  const create = (topic = 'A/B') => {
    const fixture = TestBed.createComponent(WatchProbeComponent);
    fixture.componentRef.setInput('topic', topic);
    return fixture;
  };
  /** Runs change detection, which runs the probe's effects, then ends the task. */
  const settle = async (fixture: ComponentFixture<WatchProbeComponent>) => {
    fixture.detectChanges();
    await endTask();
  };
  const shown = (fixture: ComponentFixture<WatchProbeComponent>) =>
    (fixture.nativeElement as HTMLElement).textContent?.trim();

  beforeEach(() => {
    vi.useFakeTimers();
    storage = TestBed.inject(Storage);
    changes = [];
    storage.setTopicsListener((topics) => changes.push([...topics].sort()));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads its topic at the first change detection, not when it is constructed', async () => {
    const fixture = create();
    expect(storage.getTopics()).toEqual([]);

    fixture.detectChanges();
    expect(storage.getTopics()).toEqual(['A/B']);
    await endTask();
    expect(changes).toEqual([['A/B']]);
  });

  it('shows a value sent to its topic and redraws with each later one', async () => {
    const fixture = create();
    await settle(fixture);
    expect(shown(fixture)).toBe('none');

    storage.addValue('A/B', value('1'));
    fixture.detectChanges();
    expect(shown(fixture)).toBe('1');

    storage.addValue('A/B', value('2'));
    fixture.detectChanges();
    expect(shown(fixture)).toBe('2');
  });

  it('follows its input: reads the new topic and drops the old one at the next sweep', async () => {
    const fixture = create('seg/1');
    await settle(fixture);
    storage.addValue('seg/1', value('1'));
    fixture.detectChanges();
    expect(shown(fixture)).toBe('1');

    fixture.componentRef.setInput('topic', 'seg/2');
    await settle(fixture);
    expect(shown(fixture)).toBe('none');
    expect(sorted(storage.getTopics())).toEqual(['seg/1', 'seg/2']);
    sweep();
    expect(storage.getTopics()).toEqual(['seg/2']);
    expect(changes).toEqual([['seg/1'], ['seg/1', 'seg/2'], ['seg/2']]);

    storage.addValue('seg/1', value('old'));
    storage.addValue('seg/2', value('2'));
    fixture.detectChanges();
    expect(shown(fixture)).toBe('2');
  });

  it('keeps a topic two components read until both are destroyed, then drops it at the sweep', async () => {
    const first = create();
    const second = create();
    await settle(first);
    await settle(second);
    expect(changes).toEqual([['A/B']]);

    first.destroy();
    sweep();
    expect(storage.getTopics()).toEqual(['A/B']);

    second.destroy();
    expect(storage.getTopics()).toEqual(['A/B']);
    sweep();
    expect(storage.getTopics()).toEqual([]);
    expect(changes).toEqual([['A/B'], []]);
  });
});
