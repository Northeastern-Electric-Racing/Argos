import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { FlagService } from 'src/services/flag.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { SavedGraph, toSavedJson } from 'src/utils/saved-graph.utils';
import { SaveGraphDialogComponent } from './save-graph-dialog.component';

const graph: SavedGraph = {
  title: 'Run #12',
  savedAt: 0,
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  lines: [{ topic: 'BMS/Pack/SoC', index: 0, points: [{ x: 1, y: 87 }] }]
};

describe('SaveGraphDialogComponent', () => {
  let fixture: ComponentFixture<SaveGraphDialogComponent>;
  let take: Mock<() => SavedGraph>;
  let toast: Mock;

  beforeEach(async () => {
    localStorage.clear();
    take = vi.fn(() => graph);
    toast = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogRef, useValue: { close: vi.fn() } },
        { provide: DIALOG_DATA, useValue: { graph: take, image: () => document.createElement('canvas') } },
        { provide: ToastService, useValue: { add: toast } }
      ]
    });
    fixture = TestBed.createComponent(SaveGraphDialogComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  });
  // Spec files in one worker share window (Vitest runs with isolate: false): leave storage empty.
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const el = (): HTMLElement => fixture.nativeElement;
  const names = () => [...el().querySelectorAll('h3')].map((heading) => heading.textContent?.trim());
  const button = (label: string) =>
    [...el().querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label)!;
  const toggle = (name: string) => el().querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`)!;
  const click = async (target: HTMLElement) => {
    target.click();
    await fixture.whenStable();
  };

  const ALL = ['Copy a link', 'Download a file', 'Save on this server', 'Download a picture'];

  it('offers all four ways to save, and no switches, at first', () => {
    expect(names()).toEqual(ALL);
    expect(el().querySelector('[role="switch"]')).toBeNull();
  });

  it('leaves out an option switched off, says one is off, and brings it back', async () => {
    await click(button('Choose options'));
    await click(toggle('Download a file'));
    expect(names()).toEqual(ALL);
    expect(toggle('Download a file').getAttribute('aria-checked')).toBe('false');
    await click(button('Done'));
    expect(names()).toEqual(['Copy a link', 'Save on this server', 'Download a picture']);

    await click(button('Choose options (1 off)'));
    await click(toggle('Download a file'));
    await click(button('Done'));
    expect(names()).toEqual(ALL);
    expect(button('Choose options')).toBeDefined();
  });

  it('keeps a way back when every option is off', async () => {
    const flags = TestBed.inject(FlagService);
    (['save-graph-link', 'save-graph-file', 'save-graph-server', 'save-graph-image'] as const).forEach(flags.turnOff);
    await fixture.whenStable();
    expect(names()).toEqual([]);
    expect(el().textContent).toContain('Every way to save is off');
    await click(button('Choose options (4 off)'));
    expect(el().querySelectorAll('[role="switch"]').length).toBe(4);
  });

  it('saves to scylla-server under the typed name', async () => {
    const fetched = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetched);
    expect(button('Save').disabled).toBe(true);
    const name = el().querySelector<HTMLInputElement>('#saved-graph-name')!;
    name.value = ' Pull 3 ';
    name.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    await click(button('Save'));
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(JSON.parse(fetched.mock.calls[0][1].body)).toEqual({ name: 'Pull 3', graph: toSavedJson(graph) });
    expect(toast.mock.lastCall![0]).toMatchObject({ severity: 'success' });
    await fixture.whenStable();
    expect(document.activeElement).toBe(name);
  });

  it('says why when the server does not save it, and keeps the name', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })));
    const name = el().querySelector<HTMLInputElement>('#saved-graph-name')!;
    name.value = 'Pull 3';
    name.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    await click(button('Save'));
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.lastCall![0]).toMatchObject({ severity: 'error', detail: 'scylla-server answered 404' });
    expect(name.value).toBe('Pull 3');
  });

  // jsdom has no clipboard, as a page served over plain HTTP (the car's router) has none
  it('shows the link in a field, selected, where it cannot copy', async () => {
    await click(button('Copy link'));
    await vi.waitFor(() => expect(el().querySelector('#graph-link')).not.toBeNull());
    const field = el().querySelector<HTMLInputElement>('#graph-link')!;
    expect(field.value).toMatch(/\/graph#graph=[\w-]+$/);
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('saves nothing when every line is hidden', async () => {
    take.mockReturnValue({ ...graph, lines: [] });
    await click(button('Copy link'));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Nothing to save' }));
    expect(el().querySelector('#graph-link')).toBeNull();
  });
});
