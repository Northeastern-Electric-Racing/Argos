import { DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { ToastService } from 'src/ui/toast/toast.service';
import { SavedGraph, toSavedJson } from 'src/utils/saved-graph.utils';
import { OpenGraphDialogComponent } from './open-graph-dialog.component';

const graph: SavedGraph = {
  title: 'Run #12',
  savedAt: 0,
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  lines: [{ topic: 'BMS/Pack/SoC', index: 0, points: [{ x: 1, y: 87 }] }]
};

describe('OpenGraphDialogComponent', () => {
  let fixture: ComponentFixture<OpenGraphDialogComponent>;
  let close: Mock;
  let toast: Mock;

  const mount = async (respond: (url: string) => Response) => {
    close = vi.fn();
    toast = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => respond(url))
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogRef, useValue: { close } },
        { provide: ToastService, useValue: { add: toast } }
      ]
    });
    fixture = TestBed.createComponent(OpenGraphDialogComponent);
    fixture.autoDetectChanges();
    await vi.waitFor(() => expect(el().textContent).not.toContain('Loading'));
  };
  afterEach(() => vi.unstubAllGlobals());

  const el = (): HTMLElement => fixture.nativeElement;
  const listed = [{ id: 7, name: 'Pull 3', savedAt: 1765700000000 }];

  it("opens a graph from this server's list", async () => {
    await mount((url) => Response.json(url.endsWith('/graphs/7') ? { ...listed[0], graph: toSavedJson(graph) } : listed));
    const button = [...el().querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Pull 3'))!;
    button.click();
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith({ ...graph, title: 'Pull 3' }));
  });

  it('says so when the server has no saved graphs, or cannot list them, and still opens files', async () => {
    await mount(() => new Response('', { status: 404 }));
    expect(el().textContent).toContain("can't list saved graphs");

    const input = el().querySelector<HTMLInputElement>('input[type="file"]')!;
    const choose = (text: string) => {
      Object.defineProperty(input, 'files', { value: [new File([text], 'graph.json')], configurable: true });
      input.dispatchEvent(new Event('change'));
    };
    choose('nonsense');
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' })));
    expect(close).not.toHaveBeenCalled();
    choose(JSON.stringify(toSavedJson(graph)));
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith(graph));
  });
});
