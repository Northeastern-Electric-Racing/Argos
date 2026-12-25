import { tw } from 'src/ui/recipes/tw';
import { FaultData } from 'src/utils/types.utils';

// A critical fault's sign and a non-critical one's differ in glyph as well as color, so color isn't needed to tell them
// apart.
export const FAULT_KINDS = {
  critical: { severity: 'Critical', glyph: 'error', color: tw('text-danger') },
  warning: { severity: 'Non-critical', glyph: 'warning', color: tw('text-warn') }
};
type FaultKind = keyof typeof FAULT_KINDS;
// Only the BMS files faults under Critical/ or Non-Critical/; MPU's topics are all critical, and DTI's and the
// charger's say neither, so only Non-Critical/ makes a warning.
export const faultKind = (fault: FaultData): FaultKind => (fault.name.startsWith('Non-Critical/') ? 'warning' : 'critical');

/**
 * The faults that began from `startMs` up to (not including) `endMs`, on the car's clock as laps are: Compare and the
 * laps table both count a lap's faults with it, so they agree, and a fault at a crossing counts in one lap only
 */
export const lapFaults = (faults: FaultData[], startMs: number, endMs: number) =>
  faults.filter((fault) => fault.occurredAt.getTime() >= startMs && fault.occurredAt.getTime() < endMs);

/** A lap's faults for the laps table: how many, and the kind of the worst */
export type FaultTally = { count: number; worst: FaultKind | null };
export const tally = (faults: FaultData[]): FaultTally => {
  const kinds = faults.map(faultKind);
  return { count: kinds.length, worst: kinds.includes('critical') ? 'critical' : kinds[0] ?? null };
};
