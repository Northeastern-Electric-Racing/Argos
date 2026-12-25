// The page flags.bench.mjs times: the same list of readers built on each way to read a flag. It is built in production
// mode in place of src/main.ts, and puts what the runner calls on window.
import { ApplicationRef, Component, createComponent, inject, input, signal, Type } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { BooleanFeatureFlagDirective, ClientProviderEvents, OpenFeature } from '@openfeature/angular-sdk';
import { FlagService } from 'src/services/flag.service';
import { FlagService as HandRolledFlagService } from './hand-rolled';

const FLAG = 'save-graph-link';

@Component({
  selector: 'read-service',
  template: `{{ recheck() }}
    @for (i of rows(); track i) {
      @if (flags.isOn('save-graph-link')) {
        <b></b>
      }
    }`
})
class ServiceReader {
  rows = input.required<number[]>();
  recheck = signal(0);
  flags = inject(FlagService);
}

@Component({
  selector: 'read-directive',
  imports: [BooleanFeatureFlagDirective],
  template: `{{ recheck() }}
    @for (i of rows(); track i) {
      <b *booleanFeatureFlag="'save-graph-link'; default: true"></b>
    }`
})
class DirectiveReader extends ServiceReader {}

@Component({
  selector: 'read-hand-rolled',
  template: `{{ recheck() }}
    @for (i of rows(); track i) {
      @if (flags.isOn('save-graph-link')) {
        <b></b>
      }
    }`
})
class HandRolledReader extends ServiceReader {
  override flags = inject(HandRolledFlagService) as unknown as FlagService;
}

@Component({ selector: 'app-context', template: '' })
class Page {}

const READERS: Record<string, Type<ServiceReader>> = {
  'FlagService (OpenFeature)': ServiceReader,
  'SDK directive': DirectiveReader,
  'hand-rolled signals': HandRolledReader
};

const timed = (work: () => void): number => {
  const start = performance.now();
  work();
  return performance.now() - start;
};

bootstrapApplication(Page).then((app: ApplicationRef) => {
  const flags = app.injector.get(FlagService);
  const handRolled = app.injector.get(HandRolledFlagService);
  const client = OpenFeature.getClient();

  /** ms for one list of readers: first render, a re-check with no flag changed, and a switch to updated DOM. */
  const bench = (name: string, count: number) => {
    const host = document.body.appendChild(document.createElement('div'));
    const reader = createComponent(READERS[name], { environmentInjector: app.injector, hostElement: host });
    const rows = Array.from({ length: count }, (_, i) => i);
    reader.setInput('rows', rows);
    app.attachView(reader.hostView);
    const { recheck, flags: service } = reader.instance;
    const expectShown = (expected: number) => {
      const shown = host.querySelectorAll('b').length;
      if (shown !== expected) throw new Error(`${name}: ${shown} shown, not ${expected}`);
    };
    const switched = (turn: (flag: typeof FLAG) => void) =>
      timed(() => {
        turn(FLAG);
        app.tick();
      });

    const render = timed(() => app.tick());
    expectShown(count);
    recheck.set(1);
    const check = timed(() => app.tick());
    const off = switched(service.turnOff);
    expectShown(0);
    const on = switched(service.turnOn);
    expectShown(count);
    reader.destroy();
    host.remove();
    return { render, check, toggle: (off + on) / 2 };
  };

  const CALLS = 100_000;
  /** ns for one call. */
  const perCall = (read: () => boolean): number => {
    let on = 0;
    const ms = timed(() => {
      for (let i = 0; i < CALLS; i++) on += Number(read());
    });
    if (on !== CALLS) throw new Error('flag not on');
    return (ms / CALLS) * 1e6;
  };

  Object.assign(window, {
    readers: Object.keys(READERS),
    bench,
    calls: () => ({
      'FlagService (OpenFeature)': perCall(() => flags.isOn(FLAG)),
      'OpenFeature client, unwrapped': perCall(() => client.getBooleanValue(FLAG, true)),
      'hand-rolled signals': perCall(() => handRolled.isOn(FLAG))
    }),
    /** Handlers on OpenFeature's client, to see whether a destroyed reader leaves any behind. */
    handlers: () => Object.values(ClientProviderEvents).reduce((sum, event) => sum + client.getHandlers(event).length, 0)
  });
});
