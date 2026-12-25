import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastService } from 'src/ui/toast/toast.service';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';
import { embedSavedGraph } from './graph-image.utils';
import { SaveImageComponent } from './save-image.component';

/** A 1 x 1 PNG, as a canvas exports it. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);
const saved: SavedGraph = {
  source: 'Run #3',
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  series: [{ topic: 'V', index: 0, points: [{ x: 0, y: 1.5 }] }]
};

describe('SaveImageComponent', () => {
  let fixture: ComponentFixture<SaveImageComponent>;
  let opened: SavedGraph[];

  beforeEach(async () => {
    const graph: GraphSource = {
      hasData: signal(true),
      toSavedGraph: () => saved,
      toImage: async () => new Blob([PNG], { type: 'image/png' })
    };
    fixture = TestBed.createComponent(SaveImageComponent);
    fixture.componentRef.setInput('graph', graph);
    opened = [];
    fixture.componentInstance.opened.subscribe((graph) => opened.push(graph));
    fixture.autoDetectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  /** Drops a file anywhere on the page, as DataTransfer (which jsdom lacks) would carry it. */
  function drop(bytes: Uint8Array<ArrayBuffer>) {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { files: [new File([bytes], 'graph.png', { type: 'image/png' })] }
    });
    document.body.dispatchEvent(event);
    return event;
  }

  it('downloads a PNG that carries the graph, which opens again when dropped on the page', async () => {
    const blobs: Blob[] = [];
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = (blob: Blob) => (blobs.push(blob), 'blob:graph');
        static override revokeObjectURL = vi.fn();
      }
    );
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    (fixture.nativeElement as HTMLElement).querySelector('button')!.click();
    await vi.waitFor(() => expect(download).toHaveBeenCalled());
    drop(new Uint8Array(await blobs[0].arrayBuffer()));

    await vi.waitFor(() => expect(opened).toEqual([saved]));
  });

  it('says so when an image carries no graph', async () => {
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

    drop(PNG);

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ summary: 'No graph in this image' }))
    );
    expect(opened).toEqual([]);
  });

  it('stops taking drops once it is switched off', async () => {
    fixture.destroy();

    const event = drop(await embedSavedGraph(PNG, saved));

    expect(event.defaultPrevented).toBe(false);
    expect(opened).toEqual([]);
  });
});
