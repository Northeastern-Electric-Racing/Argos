import { Injectable, Signal, inject, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { ALPHA_THERM_CELL_MAP, BETA_THERM_CELL_MAP, BMS_CONFIG } from 'src/utils/bms.config';
import { allSegments, Chip, numToSegmentType, Segment } from 'src/utils/bms.utils';
import Storage, { TOPIC_SWEEP_MS } from './storage.service';
import {
  allAlphaBurnValues,
  allAlphaCvsValues,
  allAlphaOwValues,
  allAlphaSVoltValues,
  allAlphaThermValues,
  allAlphaVoltValues,
  allBetaBurnValues,
  allBetaCvsValues,
  allBetaOwValues,
  allBetaSVoltValues,
  allBetaThermValues,
  allBetaVoltValues,
  topics
} from 'src/utils/topic.utils';

export type CellReading = {
  chip: Chip;
  segment: Segment;
  temp: number | undefined;
  voltage: number | undefined;
  svolts: number | undefined;
  balancing: boolean | undefined;
  cvs: boolean | undefined;
  ow: boolean | undefined;
  cellNumber: number;
};

const createSegmentCells = (segment: number, chip: Chip, count: number): CellReading[] => {
  return Array.from(
    { length: count },
    (_, i): CellReading => ({
      chip,
      segment,
      temp: undefined,
      voltage: undefined,
      svolts: undefined,
      balancing: undefined,
      cvs: undefined,
      ow: undefined,
      cellNumber: i
    })
  );
};

const createPerSegmentCells = (chip: Chip, cellsPerSegment: number): CellReading[][] => {
  return Array.from({ length: BMS_CONFIG.NUM_SEGMENTS }, (_, seg) => createSegmentCells(seg, chip, cellsPerSegment));
};

const startingPerSegmentAlphaCells: CellReading[][] = createPerSegmentCells(Chip.Alpha, BMS_CONFIG.ALPHA_VOLT_COUNT);
const startingPerSegmentBetaCells: CellReading[][] = createPerSegmentCells(Chip.Beta, BMS_CONFIG.BETA_VOLT_COUNT);

@Injectable({
  providedIn: 'root'
})
export class CellService {
  private storageService = inject(Storage);
  private perSegmentAlphaCells: CellReading[][] = startingPerSegmentAlphaCells;
  private perSegmentBetaCells: CellReading[][] = startingPerSegmentBetaCells;
  /** Per segment: counts each change to its readings, which are changed in place, so a view that shows them redraws. */
  private revisions = allSegments.map(() => signal(0));

  /** Per segment: how many hold its cell topics, their subscriptions, and a pending teardown. */
  private segments = allSegments.map(() => ({
    readers: 0,
    subscription: undefined as Subscription | undefined,
    teardown: undefined as ReturnType<typeof setTimeout> | undefined
  }));

  /**
   * Subscribes the given segments' cell topics (144 each; all ~720 by default) until the returned
   * release is called, so a client reads only the segments something shows. A segment's last
   * release tears it down after TOPIC_SWEEP_MS, cancelled if it is read again first, so a BMS page
   * switch keeps its readings; teardown clears them, as they would otherwise go stale.
   */
  updateCellInfo = (segments: readonly Segment[] = allSegments): (() => void) => {
    segments.forEach(this.retain);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      segments.forEach(this.release);
    };
  };

  private retain = (segment: Segment) => {
    const held = this.segments[segment];
    clearTimeout(held.teardown);
    held.teardown = undefined;
    held.readers++;
    if (held.subscription) return;
    held.subscription = new Subscription();
    this.subscribeToAlphaCellInfo(segment, held.subscription);
    this.subscribeToBetaCellInfo(segment, held.subscription);
  };

  private release = (segment: Segment) => {
    const held = this.segments[segment];
    if (--held.readers > 0) return;
    held.teardown = setTimeout(() => {
      held.teardown = undefined;
      held.subscription?.unsubscribe();
      held.subscription = undefined;
      this.clearReadings(segment);
    }, TOPIC_SWEEP_MS);
  };

  private clearReadings = (segment: Segment) => {
    for (const cell of [...this.perSegmentAlphaCells[segment], ...this.perSegmentBetaCells[segment]]) {
      cell.temp = cell.voltage = cell.svolts = undefined;
      cell.balancing = cell.cvs = cell.ow = undefined;
    }
    this.changed(segment);
  };

  private changed = (segment: Segment) => this.revisions[segment].update((revision) => revision + 1);

  /** Changes each time a reading of the segment changes: read it with the readings to redraw with them. */
  revisionOf = (segment: Segment): Signal<number> => this.revisions[segment].asReadonly();

  private subscribeToAlphaCellInfo = (index: Segment, subscription: Subscription) => {
    const segmentAlphaCells = this.perSegmentAlphaCells[index];
    const segmentNumber = numToSegmentType(index);

    // Therms: apply temperature to cells defined in ALPHA_THERM_CELL_MAP
    allAlphaThermValues.forEach((therm, thermIndex) => {
      subscription.add(
        this.storageService.get(topics.alphaTemp(segmentNumber, therm)).subscribe((data) => {
          this.changed(index);
          const temp = parseFloat(data.values[0]);
          const cellIndices = ALPHA_THERM_CELL_MAP[thermIndex] ?? [];
          for (const cellIdx of cellIndices) {
            if (cellIdx < segmentAlphaCells.length) {
              segmentAlphaCells[cellIdx].temp = temp;
            }
          }
        })
      );
    });

    // Volts: one per cell (C-ADC voltage)
    allAlphaVoltValues.forEach((volt, voltIndex) => {
      subscription.add(
        this.storageService.get(topics.alphaVolt(segmentNumber, volt)).subscribe((data) => {
          this.changed(index);
          segmentAlphaCells[voltIndex].voltage = parseFloat(data.values[0]);
        })
      );
    });

    // S Volts: one per cell (S-ADC voltage, mirrors Volts)
    allAlphaSVoltValues.forEach((sVolt, sVoltIndex) => {
      subscription.add(
        this.storageService.get(topics.alphaSVolt(segmentNumber, sVolt)).subscribe((data) => {
          this.changed(index);
          segmentAlphaCells[sVoltIndex].svolts = parseFloat(data.values[0]);
        })
      );
    });

    // Burns: one per cell
    allAlphaBurnValues.forEach((burn, burnIndex) => {
      subscription.add(
        this.storageService.get(topics.alphaBurning(segmentNumber, burn)).subscribe((data) => {
          this.changed(index);
          segmentAlphaCells[burnIndex].balancing = parseInt(data.values[0]) === 1;
        })
      );
    });

    // CvS: one per cell
    allAlphaCvsValues.forEach((cvs, cvsIndex) => {
      subscription.add(
        this.storageService.get(topics.alphaCvs(segmentNumber, cvs)).subscribe((data) => {
          this.changed(index);
          segmentAlphaCells[cvsIndex].cvs = parseInt(data.values[0]) === 1;
        })
      );
    });

    // Open Wire: one per cell (mirrors CvS)
    allAlphaOwValues.forEach((ow, owIndex) => {
      subscription.add(
        this.storageService.get(topics.alphaOw(segmentNumber, ow)).subscribe((data) => {
          this.changed(index);
          segmentAlphaCells[owIndex].ow = parseInt(data.values[0]) === 1;
        })
      );
    });
  };

  private subscribeToBetaCellInfo = (index: Segment, subscription: Subscription) => {
    const segmentBetaCells = this.perSegmentBetaCells[index];
    const segmentNumber = numToSegmentType(index);

    // Therms: apply temperature to cells defined in BETA_THERM_CELL_MAP
    allBetaThermValues.map((therm, thermIndex) => {
      subscription.add(
        this.storageService.get(topics.betaTemp(segmentNumber, therm)).subscribe((data) => {
          this.changed(index);
          const temp = parseFloat(data.values[0]);
          const cellIndices = BETA_THERM_CELL_MAP[thermIndex] ?? [];
          for (const cellIdx of cellIndices) {
            if (cellIdx < segmentBetaCells.length) {
              segmentBetaCells[cellIdx].temp = temp;
            }
          }
        })
      );
    });

    // Volts: one per cell (C-ADC voltage)
    allBetaVoltValues.map((volt, voltIndex) => {
      subscription.add(
        this.storageService.get(topics.betaVolt(segmentNumber, volt)).subscribe((data) => {
          this.changed(index);
          segmentBetaCells[voltIndex].voltage = parseFloat(data.values[0]);
        })
      );
    });

    // S Volts: one per cell (S-ADC voltage, mirrors Volts)
    allBetaSVoltValues.map((sVolt, sVoltIndex) => {
      subscription.add(
        this.storageService.get(topics.betaSVolt(segmentNumber, sVolt)).subscribe((data) => {
          this.changed(index);
          segmentBetaCells[sVoltIndex].svolts = parseFloat(data.values[0]);
        })
      );
    });

    // Burns: one per cell
    allBetaBurnValues.map((burn, burnIndex) => {
      subscription.add(
        this.storageService.get(topics.betaBurning(segmentNumber, burn)).subscribe((data) => {
          this.changed(index);
          segmentBetaCells[burnIndex].balancing = parseInt(data.values[0]) === 1;
        })
      );
    });

    // CvS: one per cell
    allBetaCvsValues.forEach((cvs, cvsIndex) => {
      subscription.add(
        this.storageService.get(topics.betaCvs(segmentNumber, cvs)).subscribe((data) => {
          this.changed(index);
          segmentBetaCells[cvsIndex].cvs = parseInt(data.values[0]) === 1;
        })
      );
    });

    // Open Wire: one per cell (mirrors CvS)
    allBetaOwValues.forEach((ow, owIndex) => {
      subscription.add(
        this.storageService.get(topics.betaOw(segmentNumber, ow)).subscribe((data) => {
          this.changed(index);
          segmentBetaCells[owIndex].ow = parseInt(data.values[0]) === 1;
        })
      );
    });
  };

  getAllAlphaCells = (): Readonly<CellReading[][]> => {
    return this.perSegmentAlphaCells;
  };

  getAlphaCellsBySegment = (segment: number): Readonly<CellReading[]> => {
    return this.perSegmentAlphaCells[segment];
  };

  getAllBetaCells = (): Readonly<CellReading[][]> => {
    return this.perSegmentBetaCells;
  };

  getBetaCellsBySegment = (segment: number): Readonly<CellReading[]> => {
    return this.perSegmentBetaCells[segment];
  };
}
