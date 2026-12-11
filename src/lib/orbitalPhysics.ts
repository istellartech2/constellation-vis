/** WGS84 radii, retaining the polar precision used by the scene and shaders. */
export const EARTH_RADIUS_EQUATOR_KM = 6378.137;
export const EARTH_RADIUS_POLAR_KM = 6356.7523142;
export const EARTH_RADIUS_EQUATOR_M = EARTH_RADIUS_EQUATOR_KM * 1000;
export const EARTH_MU_KM3_S2 = 398600.4418;
export const EARTH_MU_M3_S2 = EARTH_MU_KM3_S2 * 1e9;
export const EARTH_ROTATION_RAD_PER_SEC = 7.29211514670698e-5;
export const SPEED_OF_LIGHT_M_S = 299_792_458;
export const SPEED_OF_LIGHT_KM_PER_SEC = SPEED_OF_LIGHT_M_S / 1000;

/** Keplerian mean motion used when encoding satellite specs as TLE, OMM or catalog rows. */
export function meanMotionRevDay(semiMajorAxisKm: number): number {
  return (Math.sqrt(EARTH_MU_KM3_S2 / semiMajorAxisKm ** 3) * 86400) / (2 * Math.PI);
}
