import { ComponentFixture, TestBed } from '@angular/core/testing';
import { compareAt, type GapRow } from '../saved-gap.utils';
import { GraphData } from 'src/utils/types.utils';
import { GapReadoutComponent } from './gap-readout.component';

const T0 = new Date(2026, 9, 17, 13, 50, 0).getTime();
const SAVED = { key: '', times: Float64Array.from([T0, T0 + 1_000]), values: Float64Array.from([10, 11]) };

/** A topic's row at `seconds` past T0, its points at canvas y 50 and 60 plus `top`. */
function row(key: string, seconds: number, live: number | null, saved = true, top = 0): GapRow {
  const time = T0 + seconds * 1_000;
  const sample: GraphData | null = live === null ? null : { x: time, y: live };
  const comparison = compareAt(saved ? SAVED : undefined, time, sample)!;
  const [liveY, savedY] = [sample && 50 + top, comparison.reading && 60 + top];
  return { ...comparison, key, color: '#008FFB', liveHidden: false, inSaved: saved, x: 0, liveY, savedY };
}

describe('GapReadoutComponent', () => {
  let fixture: ComponentFixture<GapReadoutComponent>;
  const el = () => fixture.nativeElement as HTMLElement;
  const text = (node: Element) => node.textContent!.replace(/\s+/g, ' ').trim();
  const rows = () =>
    Array.from(el().querySelectorAll('tbody tr'), (tr) => Array.from(tr.querySelectorAll('th, td'), (cell) => text(cell)));

  function render(data: GapRow[], { y = 55, box = { width: 1_200, height: 600 }, spanMs = 60_000 } = {}): void {
    fixture = TestBed.createComponent(GapReadoutComponent);
    fixture.componentRef.setInput('reading', { cursor: { x: 100, y }, rows: data, box, spanMs });
    fixture.detectChanges();
  }

  it("shows each topic's live and saved values and the signed gap between them", () => {
    render([row('BMS/Pack/Voltage 0', 1, 12.5), row('BMS/Cells 3', 1, 9)]);

    expect(Array.from(el().querySelectorAll('thead th'), (th) => text(th))).toEqual(['Topic', 'Live', 'Saved', 'Gap']);
    expect(rows()).toEqual([
      ['BMS/Pack/Voltage', '12.5', '11.0', '+1.5'],
      ['BMS/Cells 3', '9', '11', '-2']
    ]);
  });

  it('is titled with the moment the topic nearest the pointer is read at, to the millisecond when zoomed in', () => {
    // Topics sample on their own clocks, so each row can be from a moment of its own
    render([row('A 0', 1, 12), row('B 0', 0.004, 12, true, 200)], { y: 50 });
    expect(text(el())).toContain('10/17/2026, 13:50:01');

    render([row('A 0', 1, 12), row('B 0', 0.004, 12, true, 200)], { y: 250, spanMs: 2_000 });
    expect(text(el())).toContain('10/17/2026, 13:50:00.004');
  });

  it('shows a dash, not a gap, for whichever of the two has no data there', () => {
    render([row('A 0', 0, 12, false), row('B 0', 0, null), { ...row('C 0', 0, null), liveHidden: true }]);

    expect(rows().map((cells) => cells.slice(1, 4))).toEqual([
      ['12', '—', '—'],
      ['—', '10', '—'],
      ['hidden', '10', '—']
    ]);
  });

  it('marks a gap too small to be sure of', () => {
    render([row('A 0', 0.5, 10.9), row('B 0', 0.5, 11.9)]);

    expect(rows().map((cells) => cells[3])).toEqual(['≈ +0.4', '+1.4']);
  });

  it('says what the saved value of the topic nearest the pointer was read from', () => {
    const at = (r: GapRow) => {
      render([r]);
      return text(el().querySelector('[data-part="source"]')!);
    };

    expect(at(row('A 0', 0.997, 12))).toBe('Saved is read between 10 (997 ms before) and 11 (3 ms after).');
    expect(at(row('A 0', 0.997, 10.5))).toBe(
      'Saved is read between 10 (997 ms before) and 11 (3 ms after). Live is between them too, so the gap could be either way.'
    );
    expect(at(row('A 0', 1, 12))).toBe('Saved has a sample at this exact time.');
    expect(at(row('A 0', 5, 12))).toBe('The saved graph has no data at this time.');
    expect(at(row('A 0', 1, 12, false))).toBe("This topic isn't in the saved graph.");
    expect(at(row('A 0', 0, null))).toBe('No live data at this time. Saved has a sample at this exact time.');
  });

  it('highlights the topic nearest the pointer', () => {
    render([row('A 0', 1, 12), row('B 0', 1, 12, true, 200)], { y: 240 });

    expect(Array.from(el().querySelectorAll('tbody tr'), (tr) => tr.getAttribute('data-focus'))).toEqual([null, 'true']);
  });

  it('keeps the topics nearest the pointer when not all fit, and counts the rest', () => {
    const many = Array.from({ length: 12 }, (_, i) => row(`T${i} 0`, 1, 12, true, i * 20));
    render(many, { y: 160, box: { width: 340, height: 700 } });

    const shown = rows().map(([topic]) => topic);
    expect(shown.length).toBeLessThan(6);
    expect(shown).toContain('T5');
    expect(text(el())).toContain(`${12 - shown.length} more, up or down`);

    render(many, { y: 160, box: { width: 1_200, height: 600 } });
    expect(rows().length).toBe(12);
    expect(text(el())).not.toContain('more,');
  });
});
