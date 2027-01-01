import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastService } from 'src/ui/toast/toast.service';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';
import { savedGraphToJson } from './graph-file.utils';
import { SaveFileComponent } from './save-file.component';

const saved: SavedGraph = {
  source: 'Run #3',
  multipleYAxes: true,
  yMin: -5,
  yMax: 5,
  series: [{ topic: 'V', index: 0, points: [{ x: 0, y: 1.5 }] }]
};

describe('SaveFileComponent', () => {
  let fixture: ComponentFixture<SaveFileComponent>;
  let opened: SavedGraph[];

  beforeEach(async () => {
    const graph: GraphSource = { hasData: signal(true), toSavedGraph: () => saved, toImage: async () => undefined };
    fixture = TestBed.createComponent(SaveFileComponent);
    fixture.componentRef.setInput('graph', graph);
    opened = [];
    fixture.componentInstance.opened.subscribe((graph) => opened.push(graph));
    fixture.autoDetectChanges();
    await fixture.whenStable();
  });

  afterEach(() => vi.unstubAllGlobals());

  function pick(name: string, text: string) {
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File([text], name)] });
    input.dispatchEvent(new Event('change'));
  }

  it('downloads the graph as a file that opens as the same graph', async () => {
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

    const { download: name } = download.mock.contexts.at(-1) as unknown as HTMLAnchorElement;
    expect(name).toMatch(/^argos-graph-.*\.json$/);
    pick(name, await blobs[0].text());
    await vi.waitFor(() => expect(opened).toEqual([saved]));
  });

  it('opens a Save CSV export', async () => {
    pick('lap.csv', 'time,V\n1970-01-01T00:00:00.000Z,1.5\n');

    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toMatchObject({ source: 'lap.csv', series: saved.series });
  });

  it('says why a file cannot be opened', async () => {
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');

    pick('broken.json', savedGraphToJson(saved).slice(0, -1));

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ detail: 'The file is not valid JSON' }))
    );
    expect(opened).toEqual([]);
  });
});
