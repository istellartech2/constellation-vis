import { EARTH_RADIUS_EQUATOR_KM, meanMotionRevDay } from "./orbitalPhysics";
import type { SatelliteAttitudeOverride } from "./attitude/types";
import * as satellite from "satellite.js";

/** Classical orbital elements used for defining a satellite. */
export interface OrbitalElements {
  /** Satellite catalog number (GP/OMM supports up to 9 digits). */
  satnum: number;
  /** Epoch of the elements */
  epoch: Date;
  /** Semi–major axis in kilometres */
  semiMajorAxisKm: number;
  eccentricity: number;
  /** Inclination in degrees */
  inclinationDeg: number;
  /** Right ascension of the ascending node in degrees */
  raanDeg: number;
  /** Argument of perigee in degrees */
  argPerigeeDeg: number;
  /** Mean anomaly in degrees */
  meanAnomalyDeg: number;
}

export interface SatelliteMetadata {
  /** Declared filing geometry; never an observed or operational position. */
  dataStatus?: "filing";
  filingName?: string;
  filingKey?: string;
  filingConfiguration?: string;
  filingSource?: string;
  filingSha256?: string;
  objectName?: string;
  objectId?: string;
  noradCatId?: number;
}

/**
 * `attitude` overrides the global attitude (通信タブ) for this satellite; see
 * `attitude/resolve.ts`. `attitudeSource` records whether it came from a
 * constellation shell or a `[[satellites]]` entry (for the UI label only).
 * Both are omitted — not `undefined` — when there is no override, so
 * `satellites.generated.ts` stays unchanged for scenarios without one.
 */
interface SatelliteAttitudeFields {
  attitude?: SatelliteAttitudeOverride;
  attitudeSource?: "shell" | "satellite";
}

export type SatelliteSpec =
  | ({ type: "tle"; lines: [string, string]; meta?: SatelliteMetadata } & SatelliteAttitudeFields)
  | ({ type: "elements"; elements: OrbitalElements; meta?: SatelliteMetadata } & SatelliteAttitudeFields);

/** Convert epoch date to `YYDDD.DDDDDDDD` format used by TLEs. */
function formatTleEpoch(date: Date): string {
  const year = date.getUTCFullYear() % 100;
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const doy = (date.getTime() - start) / 86400000;
  const day = Math.floor(doy);
  const frac = doy - day;
  return (
    year.toString().padStart(2, "0") +
    day.toString().padStart(3, "0") +
    "." +
    frac.toFixed(8).slice(2)
  );
}

/** Create a minimal TLE representation from orbital elements. */
function elementsToTle(el: OrbitalElements): [string, string] {
  const meanMotion = meanMotionRevDay(el.semiMajorAxisKm);

  const satnum = el.satnum.toString().padStart(5, "0");
  const epoch = formatTleEpoch(el.epoch);

  const line1 =
    `1 ${satnum}U 00000A   ${epoch}  .00000000  00000-0  00000-0 0  9991`;

  const inc = el.inclinationDeg.toFixed(4).padStart(8, " ");
  const raan = el.raanDeg.toFixed(4).padStart(8, " ");
  const ecc = el.eccentricity.toFixed(7).slice(2).padStart(7, "0");
  const argp = el.argPerigeeDeg.toFixed(4).padStart(8, " ");
  const ma = el.meanAnomalyDeg.toFixed(4).padStart(8, " ");
  const mm = meanMotion.toFixed(8).padStart(11, " ");
  const line2 = `2 ${satnum} ${inc} ${raan} ${ecc} ${argp} ${ma} ${mm}    0`;

  return [line1, line2];
}

/** Convert a satellite specification to a `satellite.js` satrec. */
export function toSatrec(spec: SatelliteSpec): satellite.SatRec {
  if (spec.type === "tle") {
    return satellite.twoline2satrec(spec.lines[0], spec.lines[1]);
  }
  // TLE columns only have room for five digits. Keep the legacy conversion
  // for existing scenarios, but initialize larger catalog IDs through OMM.
  if (spec.elements.satnum > 99999) {
    const el = spec.elements;
    const meanMotion = meanMotionRevDay(el.semiMajorAxisKm);
    return satellite.json2satrec({
      OBJECT_NAME: spec.meta?.objectName ?? "",
      OBJECT_ID: spec.meta?.objectId ?? "",
      NORAD_CAT_ID: el.satnum,
      EPOCH: el.epoch.toISOString(),
      MEAN_MOTION: meanMotion,
      ECCENTRICITY: el.eccentricity,
      INCLINATION: el.inclinationDeg,
      RA_OF_ASC_NODE: el.raanDeg,
      ARG_OF_PERICENTER: el.argPerigeeDeg,
      MEAN_ANOMALY: el.meanAnomalyDeg,
      MEAN_MOTION_DOT: 0,
      MEAN_MOTION_DDOT: 0,
      BSTAR: 0,
      EPHEMERIS_TYPE: 0,
      CLASSIFICATION_TYPE: "U",
      ELEMENT_SET_NO: 0,
      REV_AT_EPOCH: 0,
    });
  }
  const [l1, l2] = elementsToTle(spec.elements);
  return satellite.twoline2satrec(l1, l2);
}

/** Preserve the entered elements, including precision that would be lost in a TLE round trip. */
export function satelliteElements(spec: SatelliteSpec): Omit<OrbitalElements, "epoch"> {
  if (spec.type === "elements") return spec.elements;
  const rec = toSatrec(spec);
  return {
    satnum: Number(rec.satnum),
    semiMajorAxisKm: rec.a * EARTH_RADIUS_EQUATOR_KM,
    eccentricity: rec.ecco,
    inclinationDeg: satellite.radiansToDegrees(rec.inclo),
    raanDeg: satellite.radiansToDegrees(rec.nodeo),
    argPerigeeDeg: satellite.radiansToDegrees(rec.argpo),
    meanAnomalyDeg: satellite.radiansToDegrees(rec.mo),
  };
}

/** List of satellites used by the demo. */
import satellites, { SHELL_RANGES } from "./satellites.generated";

export const SATELLITES: SatelliteSpec[] = satellites;
/** Shell ranges matching `SATELLITES`, generated at build time from public/constellation.toml. */
export const INITIAL_SHELL_RANGES = SHELL_RANGES;
