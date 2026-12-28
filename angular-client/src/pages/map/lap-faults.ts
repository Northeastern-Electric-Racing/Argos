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
 * Whether a fault began from `startMs` up to (not including) `endMs`, on the car's clock as laps are, so one at a
 * crossing is in one lap only
 */
export const beganIn = ({ occurredAt }: FaultData, startMs: number, endMs: number) =>
  occurredAt.getTime() >= startMs && occurredAt.getTime() < endMs;

// scylla keeps only this many, the latest
const KEPT_FAULTS = 100;
/**
 * The faults that began in a lap, which Compare and the laps table both count, so they agree. Null for a lap that began
 * before the oldest scylla keeps, as it may have had others: a count would be too low, or call it clean.
 */
export const lapFaults = (faults: FaultData[], startMs: number, endMs: number) => {
  const oldestMs = Math.min(...faults.map(({ occurredAt }) => occurredAt.getTime()));
  return faults.length >= KEPT_FAULTS && startMs < oldestMs
    ? null
    : faults.filter((fault) => beganIn(fault, startMs, endMs));
};

/** A lap's faults for the laps table: how many, null if that isn't known, and the kind of the worst */
export type FaultTally = { count: number | null; worst: FaultKind | null };
export const tally = (faults: FaultData[] | null): FaultTally => {
  const kinds = faults?.map(faultKind) ?? [];
  return { count: faults && kinds.length, worst: kinds.includes('critical') ? 'critical' : kinds[0] ?? null };
};
