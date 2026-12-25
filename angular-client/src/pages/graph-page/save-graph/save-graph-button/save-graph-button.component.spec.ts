import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { FEATURE_FLAGS, FeatureFlagService } from 'src/services/feature-flag.service';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';
import { SaveGraphButtonComponent } from './save-graph-button.component';

const saved: SavedGraph = { source: 'Run #3', multipleYAxes: false, yMin: null, yMax: null, series: [] };
const graph: GraphSource = { hasData: signal(true), toSavedGraph: () => saved, toImage: async () => undefined };

describe('SaveGraphButtonComponent', () => {
  let fixture: ComponentFixture<SaveGraphButtonComponent>;
  let closed: Subject<SavedGraph | undefined>;
  let close: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    localStorage.clear();
    closed = new Subject();
    close = vi.fn();
    vi.spyOn(TestBed.inject(UiDialogService), 'open').mockReturnValue({ closed, close } as never);
    fixture = TestBed.createComponent(SaveGraphButtonComponent);
    fixture.componentRef.setInput('graph', graph);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  });

  const el = (): HTMLElement => fixture.nativeElement;

  it('has a block to fetch each option switched on, and none for one switched off', async () => {
    expect(await fixture.getDeferBlocks()).toHaveLength(4);

    TestBed.inject(FeatureFlagService).turnOff('save-image');
    await fixture.whenStable();

    expect(await fixture.getDeferBlocks()).toHaveLength(3);
  });

  it('never builds the options it fetches', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(el().querySelector(FEATURE_FLAGS.join())).toBeNull();
  });

  it('passes on the graph the dialog closes with, and nothing when it is dismissed', () => {
    const opened: SavedGraph[] = [];
    fixture.componentInstance.opened.subscribe((graph) => opened.push(graph));

    el().querySelector('button')!.click();
    closed.next(undefined);
    el().querySelector('button')!.click();
    closed.next(saved);

    expect(opened).toEqual([saved]);
  });

  it('closes the dialog when the page goes', () => {
    el().querySelector('button')!.click();
    fixture.destroy();

    expect(close).toHaveBeenCalled();
  });
});
