import { DestroyRef } from '@angular/core';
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
