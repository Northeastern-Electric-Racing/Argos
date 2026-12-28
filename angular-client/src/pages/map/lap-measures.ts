import { fixed } from 'src/utils/lap.utils';

/**
 * The measures of a lap that Compare and the laps table both show, worked out and written one way so a lap reads the
 * same in both: Wh/km over the lap's own GPS distance (Argos stores no track length), average power over its time, and
 * why a value reads "—".
 */

/** Why a lap's energy, and what's worked out from it, reads "—" */
export const GAP_TITLE = 'No energy data for part of this lap.';
/** Why nothing is read from an untimed lap */
export const NO_GPS_TITLE = 'No GPS for part of this lap.';

const per = (value: number | null, by: number) => (value === null || by <= 0 ? null : value / by);

/** Energy per km over `distanceM`: null for an energy gap or no distance yet */
export const whPerKm = (energyWh: number | null, distanceM: number) => per(energyWh, distanceM / 1000);

/** Average power in kW over `timeMs`: null for an energy gap or no time yet */
export const avgKw = (energyWh: number | null, timeMs: number) => per(energyWh, timeMs / 3600);

export const formatWhPerKm = (whPerKm: number) => fixed(whPerKm, 0);
export const formatKw = (kw: number) => `${fixed(kw, 1)} kW`;
export const formatCelsius = (celsius: number) => `${fixed(celsius, 1)}°`;
