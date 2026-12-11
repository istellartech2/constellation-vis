import type { Vector3 } from "three";
import { EARTH_RADIUS_EQUATOR_KM, EARTH_RADIUS_POLAR_KM } from "./orbitalPhysics";

/** ECI or ECEF km to Y-up coordinates before the globe's polar scale is applied. */
export function toScene(x: number, y: number, z: number, out: Vector3): Vector3 {
  return out.set(x / EARTH_RADIUS_EQUATOR_KM, z / EARTH_RADIUS_POLAR_KM, -y / EARTH_RADIUS_EQUATOR_KM);
}
