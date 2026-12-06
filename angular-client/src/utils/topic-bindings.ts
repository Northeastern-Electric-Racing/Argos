import { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, takeUntil } from 'rxjs';
import Storage from 'src/services/storage.service';
import { DataValue } from 'src/utils/socket.utils';

/**
 * One topic a widget shows. A widget lists its bindings once; its subscriptions and its graph link both come from
 * that list, so the two cannot drift apart.
 */
export type TopicBinding = {
  topic: string;
  /** Called with each live value of the topic. */
  onValue: (value: DataValue) => void;
  /** Set to false for a topic the widget shows but the graph page cannot (mock or unstored): it gets no graph link. */
  graphable?: boolean;
};

/** The topics a widget's graph link opens: every graphable topic in its list, once, in list order. */
export const graphTopicsOf = (bindings: readonly TopicBinding[]): string[] => [
  ...new Set(bindings.filter((binding) => binding.graphable !== false).map((binding) => binding.topic))
];

/**
 * Subscribes to every topic in the list until destroyRef is destroyed, or until `stop` emits for a card that swaps
 * its list (its inputs changed).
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
