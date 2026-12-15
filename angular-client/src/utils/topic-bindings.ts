import { computed, DestroyRef, isSignal, Signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, takeUntil } from 'rxjs';
import Storage from 'src/services/storage.service';
import { DataValue } from 'src/utils/socket.utils';

/**
 * One topic a widget shows. A widget lists its topics once; what it shows and its graph link both come from that
 * list, so the two cannot drift apart.
 */
type ShownTopic = {
  /** Undefined for a topic the widget has none of, such as an optional input left out. */
  topic: string | Signal<string | undefined>;
  /** Set to false for a topic the widget shows but the graph page cannot (mock or unstored): it gets no graph link. */
  graphable?: boolean;
};

/** A topic a widget acts on at every value, such as adding it to a graph. */
export type TopicBinding = ShownTopic & {
  topic: string;
  /** Called with each live value of the topic. */
  onValue: (value: DataValue) => void;
};

/** A topic a widget shows the latest value of. */
export type LiveTopic<T> = ShownTopic & {
  topic: Signal<string | undefined>;
  /** The latest value, parsed; undefined until one arrives, and again when the topic changes. */
  value: Signal<T | undefined>;
};

/** The topics a widget's graph link opens: every graphable topic in its list, once, in list order. */
export const graphTopicsOf = (shown: readonly ShownTopic[]): string[] => [
  ...new Set(
    shown
      .filter((entry) => entry.graphable !== false)
      .map((entry) => (isSignal(entry.topic) ? entry.topic() : entry.topic))
      .filter((topic) => topic !== undefined)
  )
];

/**
 * The latest value of a topic, parsed from its first field. The topic may read signal inputs: the value follows it,
 * and an undefined topic reads nothing.
 * Call it in an injection context, such as a component's field; the topic is read for as long as the component lives.
 */
export const liveTopic = <T = number>(
  storage: Storage,
  topic: () => string | undefined,
  parse: (raw: string) => T = parseFloat as (raw: string) => T,
  options: { graphable?: boolean } = {}
): LiveTopic<T> => {
  const current = computed(topic);
  const latest = storage.watch(current);
  return {
    topic: current,
    graphable: options.graphable,
    value: computed(() => {
      const value = latest();
      return value === undefined ? undefined : parse(value.values[0]);
    })
  };
};

/**
 * Subscribes to every topic in the list until destroyRef is destroyed, or until `stop` emits. For widgets that act on
 * every value; one that shows the latest value reads it with liveTopic.
 */
export const subscribeToBindings = (
  storage: Storage,
  destroyRef: DestroyRef,
  bindings: readonly TopicBinding[],
  stop?: Observable<unknown>
): void => {
  for (const { topic, onValue } of bindings) {
    const values = storage.get(topic);
    (stop ? values.pipe(takeUntil(stop)) : values).pipe(takeUntilDestroyed(destroyRef)).subscribe(onValue);
  }
};
