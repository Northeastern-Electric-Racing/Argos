import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastService } from 'src/ui/toast/toast.service';
import type { GraphData } from 'src/utils/types.utils';
import type { GraphSource } from '../saved-graph.utils';
import { decodeGraphSnapshot, GraphSnapshot, readGraphFragment } from './graph-link.utils';
import { MAX_LINK_PAYLOAD, SaveLinkComponent } from './save-link.component';

describe('SaveLinkComponent', () => {
  let fixture: ComponentFixture<SaveLinkComponent>;

  async function render(points: GraphData[]) {
    const graph: GraphSource = {
      hasData: signal(points.length > 0),
      toSavedGraph: () => ({
        source: 'Run #12',
        multipleYAxes: false,
        yMin: null,
        yMax: null,
        series: [{ topic: 'V', index: 1, points }]
      }),
      toImage: async () => undefined
    };
    fixture = TestBed.createComponent(SaveLinkComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.componentRef.setInput('graph', graph);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  }

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  /** A clipboard that keeps the text written, through a ClipboardItem holding its promised blob, as browsers do. */
  function stubClipboard(): string[] {
    const written: string[] = [];
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly items: Record<string, Promise<Blob>>) {}
      }
    );
    const write = async ([item]: { items: Record<string, Promise<Blob>> }[]) => {
      written.push(await (await item.items['text/plain']).text());
    };
    vi.stubGlobal('navigator', { ...navigator, clipboard: { write } });
    return written;
  }

  const decodeLink = async (link: string): Promise<GraphSnapshot> =>
    decodeGraphSnapshot(readGraphFragment(new URL(link).hash)!);

  it('copies a link carrying the graph, which decodes back to it', async () => {
    await render([
      { x: 0, y: 1 },
      { x: 25, y: 2 }
    ]);
    const written = stubClipboard();
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

    await fixture.componentInstance.copyLink();

    const snapshot = await decodeLink(written[0]);
    expect(snapshot.title).toBe('Run #12');
    expect(snapshot.series).toEqual([
      {
        topic: 'V',
        index: 1,
        points: [
          { x: 0, y: 1 },
          { x: 25, y: 2 }
        ]
      }
    ]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success', summary: 'Link copied' }));
  });

  it('downsamples a graph too long for a link, and says how far', async () => {
    // Irregular times and values, which compress poorly
    await render(Array.from({ length: 20_000 }, (_, i) => ({ x: i * 25 + (i % 7), y: Math.sin(i) * i })));
    const written = stubClipboard();
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

    await fixture.componentInstance.copyLink();

    expect(readGraphFragment(new URL(written[0]).hash)!.length).toBeLessThanOrEqual(MAX_LINK_PAYLOAD);
    expect(toast.mock.calls[0][0].detail).toMatch(/at most \d+ points per line/);
  });

  it('shows the link in a field, selected to copy by hand, where the page has no clipboard (plain HTTP)', async () => {
    await render([{ x: 0, y: 1 }]);
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });

    await fixture.componentInstance.copyLink();
    await fixture.whenStable();

    const field = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[readonly]')!;
    expect((await decodeLink(field.value)).series[0].points).toEqual([{ x: 0, y: 1 }]);
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
  });

  it('has nothing to copy while the graph is empty', async () => {
    await render([]);

    expect((fixture.nativeElement as HTMLElement).querySelector('button')!.disabled).toBe(true);
  });
});
