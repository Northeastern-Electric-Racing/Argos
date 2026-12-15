import { createEnvironmentInjector, DestroyRef, EnvironmentInjector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { DataValue } from 'src/utils/socket.utils';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from './topic-bindings';

const value = (v: string): DataValue => ({ values: [v], time: 0 }) as unknown as DataValue;
const destroyRef = { onDestroy: () => () => undefined } as unknown as DestroyRef;

describe('topic bindings', () => {
  const streams = new Map<string, Subject<DataValue>>();
  const get = vi.fn((topic: string) => {
    if (!streams.has(topic)) streams.set(topic, new Subject<DataValue>());
    return streams.get(topic)!;
  });
  const storage = { get } as unknown as Storage;

  beforeEach(() => {
    streams.clear();
    get.mockClear();
  });

  it('links to the graph every topic it shows, once, in list order', () => {
    const bindings: TopicBinding[] = [
      { topic: 'a', onValue: () => undefined },
      { topic: 'b', onValue: () => undefined },
      { topic: 'a', onValue: () => undefined }
    ];
    expect(graphTopicsOf(bindings)).toEqual(['a', 'b']);
  });

  it('leaves out of the graph link a topic marked as not graphable', () => {
    const bindings: TopicBinding[] = [
      { topic: 'real', onValue: () => undefined },
      { topic: 'mock', onValue: () => undefined, graphable: false }
    ];
    expect(graphTopicsOf(bindings)).toEqual(['real']);
  });

  it('subscribes to each topic in the list and hands its values to that topic only', () => {
    const seen: Record<string, string> = {};
    const bindings: TopicBinding[] = [
      { topic: 'a', onValue: ({ values: [first] }) => (seen['a'] = first) },
      { topic: 'b', onValue: ({ values: [first] }) => (seen['b'] = first) }
    ];
    subscribeToBindings(storage, destroyRef, bindings);

    expect(get.mock.calls.map(([t]) => t)).toEqual(['a', 'b']);
    streams.get('a')!.next(value('1'));
    streams.get('b')!.next(value('2'));
    expect(seen).toEqual({ a: '1', b: '2' });
  });

  it('subscribes to a topic that is shown but not graphable', () => {
    subscribeToBindings(storage, destroyRef, [{ topic: 'mock', onValue: () => undefined, graphable: false }]);
    expect(get).toHaveBeenCalledWith('mock');
  });

  it('stops handing values over once the stop stream emits, so a card can swap its list', () => {
    const seen: string[] = [];
    const stop = new Subject<void>();
    subscribeToBindings(storage, destroyRef, [{ topic: 'a', onValue: (v) => seen.push(v.values[0]) }], stop);

    streams.get('a')!.next(value('1'));
    stop.next();
    streams.get('a')!.next(value('2'));
    expect(seen).toEqual(['1']);
  });
});

describe('Storage.watch with a parser', () => {
  let storage: Storage;
  let injector: EnvironmentInjector;
  /** A widget's watched topic, living until the test ends. */
  const live = <T = number>(
    topic: () => string | undefined,
    parse: (raw: string) => T = parseFloat as (raw: string) => T,
    options?: { graphable?: boolean }
  ) => runInInjectionContext(injector, () => storage.watch(topic, parse, options));

  beforeEach(() => {
    storage = TestBed.inject(Storage);
    injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
  });

  afterEach(() => injector.destroy());

  it('is undefined until a value arrives, then the latest parsed as a number', () => {
    const temp = live(() => 'pack/temp');
    TestBed.tick();
    expect(temp()).toBeUndefined();
    storage.addValue('pack/temp', value('21.5'));
    expect(temp()).toBe(21.5);
  });

  it('parses with the given function', () => {
    const faulted = live(
      () => 'fault',
      (raw) => raw === '1'
    );
    TestBed.tick();
    storage.addValue('fault', value('1'));
    expect(faulted()).toBe(true);
  });

  it('follows its topic, and its graph link follows too', () => {
    const segment = signal(1);
    const voltage = live(() => `seg/${segment()}`);
    TestBed.tick();
    expect(graphTopicsOf([voltage])).toEqual(['seg/1']);

    segment.set(2);
    TestBed.tick();
    storage.addValue('seg/2', value('3.7'));
    expect(voltage()).toBe(3.7);
    expect(graphTopicsOf([voltage])).toEqual(['seg/2']);
  });

  it('leaves out of the graph link a live topic with no topic', () => {
    expect(graphTopicsOf([live(() => undefined), live(() => 'real')])).toEqual(['real']);
  });

  it('leaves out of the graph link a live topic marked as not graphable', () => {
    const shown = live(() => 'real');
    const mock = live(() => 'mock', parseFloat, { graphable: false });
    expect(graphTopicsOf([shown, mock])).toEqual(['real']);
  });
});
