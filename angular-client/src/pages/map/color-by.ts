import Theme from 'src/services/theme.service';
import { gradientStops } from 'src/utils/map.utils';
import { Fix, LapProfile } from 'src/utils/types.utils';
import { ColorBy, MapPageService, TickedLap, untimed } from './map-page.service';

/**
 * Color by (View options' Off, Speed or HV power): the colors of the focus lap's line along its length, and the scale
 * the map key draws for them. With one lap ticked, the color is the value itself, on one scale for every lap of the run
 * on this track, so a speed is the same color whichever lap is ticked. With two, it's how far the focus is over or
 * under the ghost at the same distance from the start line, on a scale gray at 0 whose ends the key names by lap. Color
 * only ever means a value: which line is which lap is told by its style, the ghost's dash. The values are scylla's lap
 * profiles, sampled every 10 m; where they have a gap the line is gray, as Off draws all of it.
 */

type Rgb = readonly [number, number, number];
type Series = (number | null)[];
/**
 * A color scale: its colors at values from the lowest up, the values the key marks, what a difference's ends say, and
 * the values it colors the focus lap by, one per sample of its profile
 */
type ColorScale = {
  title: string;
  unit: string;
  ticks: number[];
  stops: (readonly [number, Rgb])[];
  ends: readonly [string, string] | null;
  /** Whether some values are past the scale's ends, which color them */
  clipped: boolean;
  values: Series;
};

/** A color as CSS (and MapLibre) read it */
export const css = ([red, green, blue]: Rgb) => `rgb(${red}, ${green}, ${blue})`;

// Off's gray (fg-muted), the trace's: also a gap in the values, and no difference between the laps
const GRAY = Theme.fgMuted;
const channel = (at: number) => parseInt(GRAY.slice(at, at + 2), 16);
const NEUTRAL: Rgb = [channel(1), channel(3), channel(5)];
// The scales' colors, each at least 3:1 on the basemap's lightest roads (#3e3e3e), so the line shows wherever it runs.
// Speed's run from low to high; those either side of 0 have the far end's deeper color first.
const SPEED_RAMP: Rgb[] = [
  [140, 124, 230],
  [78, 155, 214],
  [45, 179, 154],
  [134, 207, 78],
  [253, 231, 37]
];
const REGEN: Rgb[] = [
  [180, 140, 240],
  [210, 191, 246]
];
const DRIVE: Rgb[] = [
  [224, 97, 43],
  [242, 166, 90]
];
const UNDER: Rgb[] = [
  [228, 92, 130],
  [229, 143, 174]
];
const OVER: Rgb[] = [
  [47, 181, 201],
  [143, 211, 221]
];

/** A scale diverging from gray at 0: `below`'s colors under it, deeper at `low`, and `above`'s over it, deeper at `high` */
const diverging = (low: number, high: number, [deepBelow, lightBelow]: Rgb[], [deepAbove, lightAbove]: Rgb[]) => [
  [low, deepBelow] as const,
  [low / 2, lightBelow] as const,
  [0, NEUTRAL] as const,
  [high / 2, lightAbove] as const,
  [high, deepAbove] as const
];

/**
 * What Color by can show: the profile series each measure reads, its colors between its lowest and highest tick, and
 * how the difference's ends name the laps. Speed runs from low to high; HV power diverges at 0, regen below and drive
 * above.
 */
export const MEASURES = {
  speed: {
    title: 'Speed',
    unit: 'km/h',
    series: (profile: LapProfile) => profile.speedKmh,
    stops: (low: number, high: number) =>
      SPEED_RAMP.map((rgb, index) => [low + ((high - low) * index) / (SPEED_RAMP.length - 1), rgb] as const),
    ends: (focus: number) => [`← lap ${focus} slower`, `lap ${focus} faster →`] as const
  },
  hv: {
    title: 'HV power',
    unit: 'kW',
    series: (profile: LapProfile) => profile.hvPowerKw,
    stops: (low: number, high: number) => diverging(low, high, REGEN, DRIVE),
    // Neither more nor less power is better, so each end names the lap that drew more
    ends: (focus: number, ghost: number) => [`← lap ${ghost} more power`, `lap ${focus} more power →`] as const
  }
} satisfies Record<Exclude<ColorBy, 'off'>, unknown>;

/**
 * A scale's ticks, five round values from at most `low` to at least `high`: the multiples of the smallest step of 1, 2,
 * 2.5, 3, 4, 5, 6 or 8 × 10ⁿ that spans them in four steps or fewer, then a step more toward 0, or past `high`, until
 * it has four
 */
export const niceTicks = (low: number, high: number): number[] => {
  // Just 0, as for laps that don't differ, has no side to grow on: even about it, gray in the middle
  if (low === 0 && high === 0) return niceTicks(-1, 1);
  for (let power = Math.floor(Math.log10((high - low || Math.abs(high) || 1) / 4)); ; power++)
    for (const unit of [1, 2, 2.5, 3, 4, 5, 6, 8]) {
      const step = unit * 10 ** power;
      const [from, to] = [Math.floor(low / step), Math.ceil(high / step)];
      if (to - from > 4) continue;
      const start = Math.min(from, Math.max(to - 4, 0));
      // To 12 digits, so a tenth's multiples read 0.6, not 0.6000000000000001
      return Array.from({ length: 5 }, (_, index) => +((start + index) * step).toPrecision(12));
    }
};

/** The color at `value` on the scale, between the stops either side */
export const colorAt = (stops: ColorScale['stops'], value: number): string => {
  const after = stops.findIndex(([at]) => at > value);
  // Past either end, the end's color
  const [[fromAt, from], [toAt, to]] =
    after === -1 ? [stops[stops.length - 1], stops[stops.length - 1]] : [stops[Math.max(after - 1, 0)], stops[after]];
  const along = toAt > fromAt ? (value - fromAt) / (toAt - fromAt) : 0;
  const [red, green, blue] = from.map((channel, index) => Math.round(channel + (to[index] - channel) * along));
  return css([red, green, blue]);
};

/**
 * Whether the car has driven on past what scylla has measured of the live lap: its fixes come 10 times a second, its
 * profile once
 */
export const unmeasured = ({ live, lap }: TickedLap, timeMs: number) => live && timeMs > lap.lastFixMs;

/**
 * How far into its profile a lap was `sinceStartMs` into it, as a fractional index: between the samples either side,
 * and at the last for a time past it, less than one step on
 */
export const profileIndexAt = (profile: LapProfile, sinceStartMs: number): number => {
  const { elapsedMs } = profile;
  const after = elapsedMs.findIndex((ms) => ms > sinceStartMs);
  if (after === -1) return elapsedMs.length - 1;
  if (after === 0) return 0;
  return after - 1 + (sinceStartMs - elapsedMs[after - 1]) / (elapsedMs[after] - elapsedMs[after - 1]);
};

/** A series at a fractional index, between the samples either side; null in a gap or past its end */
export const valueAt = (series: Series, index: number): number | null => {
  const [from, to] = [series[Math.floor(index)] ?? null, series[Math.ceil(index)] ?? null];
  return from === null || to === null ? null : from + (to - from) * (index - Math.floor(index));
};

/** The focus less the ghost at each of the focus's samples, as both are sampled at the same distances */
const differences = (series: Series, other: Series) =>
  series.map((value, index) => {
    const otherValue = other[index] ?? null;
    return value === null || otherValue === null ? null : value - otherValue;
  });

/**
 * The scale the focus lap's line is colored on: null while Color by is Off or no lap is ticked, and while the laps have
 * no values to color by, as from a car not sending them. One lap's covers every lap of the run on this track, the live
 * lap's so far too. The difference's is even about 0, out to what 95% of the lap is within: one lap getting on the
 * throttle a few meters before the other is a difference ten times the rest, and a scale out to that leaves them gray.
 */
export const colorScale = (page: MapPageService): ColorScale | null => {
  const by = page.colorBy();
  const [focus, ghost] = page.tickedLaps();
  if (by === 'off' || !focus) return null;
  const measure = MEASURES[by];
  const series = measure.series(focus.lap.profile);
  if (ghost) {
    // An untimed lap has no same point on the ghost to differ from: the line is gray, as for a gap in its values
    if (untimed(focus)) return null;
    const values = differences(series, measure.series(ghost.lap.profile));
    const sizes = values
      .filter((value) => value !== null)
      .map(Math.abs)
      .sort((less, more) => less - more);
    if (sizes.length === 0) return null;
    const most = sizes[Math.floor((sizes.length - 1) * 0.95)];
    const ticks = niceTicks(-most, most);
    return {
      title: `${measure.title} Δ`,
      unit: measure.unit,
      ticks,
      stops: diverging(-ticks[4], ticks[4], UNDER, OVER),
      ends: measure.ends(focus.number, ghost.number),
      clipped: sizes[sizes.length - 1] > ticks[4],
      values
    };
  }
  const live = page.live();
  const values = [...page.laps(), ...(live ? [live] : [])]
    .flatMap((lap) => measure.series(lap.profile))
    .filter((value) => value !== null);
  if (values.length === 0) return null;
  // HV power's scale always holds 0, its gray between regen and drive. A loop, as every lap's samples are too many to
  // spread into Math.min.
  const [low, high] = values.reduce(
    ([least, most], value) => [Math.min(least, value), Math.max(most, value)],
    by === 'hv' ? [0, 0] : [Infinity, -Infinity]
  );
  // At least up to 1, so a run with only regen still has drive's side, with 0 gray, and one stood still starts at 0
  const ticks = niceTicks(low, high || 1);
  return {
    title: measure.title,
    unit: measure.unit,
    ticks,
    stops: measure.stops(ticks[0], ticks[4]),
    ends: null,
    clipped: false,
    values: series
  };
};

/**
 * The focus lap's line-gradient stops (map.utils' gradientStops) on `scale`: a color at each fix, by the value where
 * the car was at that fix's time. Off, and wherever there's no value, as just behind the car, it's gray; Off comes
 * through here too, so it clears GPS gaps the same way.
 */
export const focusGradient = (
  line: Fix[] | undefined,
  focus: TickedLap | undefined,
  scale: ColorScale | null
): (number | string)[] => {
  if (!line || !focus) return [];
  const { profile, startMs } = focus.lap;
  return gradientStops(line, (fix) => {
    if (!scale || unmeasured(focus, fix.timeMs)) return GRAY;
    const value = valueAt(scale.values, profileIndexAt(profile, fix.timeMs - startMs));
    return value === null ? GRAY : colorAt(scale.stops, value);
  });
};
