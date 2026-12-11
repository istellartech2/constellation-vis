import { EARTH_MU_KM3_S2 } from "./orbitalPhysics";
import type { OrbitalElements } from "./satellites";
import type {
  FormationSatelliteEntry,
  GcoFormationEntry,
  NmcFormationEntry,
  SatelliteEditorRelativeState,
  SatelliteEditorRoe,
} from "./satelliteEditorTypes";

const SQRT3 = Math.sqrt(3);

function normalizeAngleDeg(value: number): number {
  let normalized = value % 360;
  if (normalized < 0) normalized += 360;
  return normalized;
}

function degToRad(value: number): number {
  return (value * Math.PI) / 180;
}

function radToDeg(value: number): number {
  return (value * 180) / Math.PI;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(v: Vec3, factor: number): Vec3 {
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}

function magnitude(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function normalize(v: Vec3): Vec3 {
  const mag = magnitude(v);
  if (mag < 1e-12) return { x: 0, y: 0, z: 0 };
  return scale(v, 1 / mag);
}

function eccentricAnomalyFromMeanAnomaly(meanAnomalyRad: number, eccentricity: number): number {
  let eccentricAnomaly = meanAnomalyRad;
  for (let i = 0; i < 10; i += 1) {
    const delta = (eccentricAnomaly - eccentricity * Math.sin(eccentricAnomaly) - meanAnomalyRad) / (1 - eccentricity * Math.cos(eccentricAnomaly));
    eccentricAnomaly -= delta;
    if (Math.abs(delta) < 1e-12) break;
  }
  return eccentricAnomaly;
}

function stateVectorsFromElements(elements: OrbitalElements): { position: Vec3; velocity: Vec3 } {
  const a = elements.semiMajorAxisKm;
  const e = elements.eccentricity;
  const inc = degToRad(elements.inclinationDeg);
  const raan = degToRad(elements.raanDeg);
  const argp = degToRad(elements.argPerigeeDeg);
  const meanAnomaly = degToRad(elements.meanAnomalyDeg);
  const eccentricAnomaly = eccentricAnomalyFromMeanAnomaly(meanAnomaly, e);
  const cosE = Math.cos(eccentricAnomaly);
  const sinE = Math.sin(eccentricAnomaly);
  const radius = a * (1 - e * cosE);
  const xP = a * (cosE - e);
  const yP = a * Math.sqrt(1 - e * e) * sinE;
  const factor = Math.sqrt(EARTH_MU_KM3_S2 * a) / radius;
  const vxP = -factor * sinE;
  const vyP = factor * Math.sqrt(1 - e * e) * cosE;

  const cosRaan = Math.cos(raan);
  const sinRaan = Math.sin(raan);
  const cosArgp = Math.cos(argp);
  const sinArgp = Math.sin(argp);
  const cosInc = Math.cos(inc);
  const sinInc = Math.sin(inc);

  const pHat: Vec3 = {
    x: cosRaan * cosArgp - sinRaan * sinArgp * cosInc,
    y: sinRaan * cosArgp + cosRaan * sinArgp * cosInc,
    z: sinArgp * sinInc,
  };
  const qHat: Vec3 = {
    x: -cosRaan * sinArgp - sinRaan * cosArgp * cosInc,
    y: -sinRaan * sinArgp + cosRaan * cosArgp * cosInc,
    z: cosArgp * sinInc,
  };

  return {
    position: add(scale(pHat, xP), scale(qHat, yP)),
    velocity: add(scale(pHat, vxP), scale(qHat, vyP)),
  };
}

function orbitalElementsFromState(position: Vec3, velocity: Vec3, epoch: Date, satnum: number): OrbitalElements {
  const r = magnitude(position);
  const v = magnitude(velocity);
  const hVec = cross(position, velocity);
  const h = magnitude(hVec);
  const nodeVec = cross({ x: 0, y: 0, z: 1 }, hVec);
  const node = magnitude(nodeVec);
  const eVec = add(scale(cross(velocity, hVec), 1 / EARTH_MU_KM3_S2), scale(position, -1 / r));
  const e = magnitude(eVec);
  const energy = (v * v) / 2 - EARTH_MU_KM3_S2 / r;
  const a = -EARTH_MU_KM3_S2 / (2 * energy);
  const inclination = Math.acos(Math.min(1, Math.max(-1, hVec.z / Math.max(h, 1e-12))));

  let raan = 0;
  if (node > 1e-12) {
    raan = Math.atan2(nodeVec.y, nodeVec.x);
  }

  let argPerigee = 0;
  if (node > 1e-12 && e > 1e-10) {
    const cosArgp = Math.min(1, Math.max(-1, dot(nodeVec, eVec) / (node * e)));
    argPerigee = Math.acos(cosArgp);
    if (eVec.z < 0) argPerigee = 2 * Math.PI - argPerigee;
  } else if (e > 1e-10) {
    argPerigee = Math.atan2(eVec.y, eVec.x);
  }

  let trueAnomaly: number;
  if (e > 1e-10) {
    const cosNu = Math.min(1, Math.max(-1, dot(eVec, position) / (e * r)));
    trueAnomaly = Math.acos(cosNu);
    if (dot(position, velocity) < 0) trueAnomaly = 2 * Math.PI - trueAnomaly;
  } else if (node > 1e-12) {
    const cosU = Math.min(1, Math.max(-1, dot(nodeVec, position) / (node * r)));
    trueAnomaly = Math.acos(cosU);
    if (position.z < 0) trueAnomaly = 2 * Math.PI - trueAnomaly;
  } else {
    trueAnomaly = Math.atan2(position.y, position.x);
  }

  let meanAnomaly = trueAnomaly;
  if (e > 1e-10) {
    const eccentricAnomaly = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(trueAnomaly / 2), Math.sqrt(1 + e) * Math.cos(trueAnomaly / 2));
    meanAnomaly = eccentricAnomaly - e * Math.sin(eccentricAnomaly);
  }

  return {
    satnum,
    epoch,
    semiMajorAxisKm: a,
    eccentricity: e,
    inclinationDeg: normalizeAngleDeg(radToDeg(inclination)),
    raanDeg: normalizeAngleDeg(radToDeg(raan)),
    argPerigeeDeg: normalizeAngleDeg(radToDeg(argPerigee)),
    meanAnomalyDeg: normalizeAngleDeg(radToDeg(meanAnomaly)),
  };
}

export function relativeStateToRoe(chief: OrbitalElements, relativeState: SatelliteEditorRelativeState): SatelliteEditorRoe {
  const phaseRad = degToRad(relativeState.phaseOffsetDeg);
  const a = Math.max(chief.semiMajorAxisKm, 1);
  const radialVector = relativeState.radialKm / a;
  const crossTrackVector = relativeState.crossTrackKm / a;
  return {
    deltaAkm: 0,
    deltaLambdaDeg: radToDeg(relativeState.alongTrackKm / a),
    deltaEx: radialVector * Math.cos(phaseRad),
    deltaEy: radialVector * Math.sin(phaseRad),
    deltaIxDeg: radToDeg(crossTrackVector * Math.cos(phaseRad)),
    deltaIyDeg: radToDeg(crossTrackVector * Math.sin(phaseRad)),
  };
}

export function roeToRelativeState(chief: OrbitalElements, roe: SatelliteEditorRoe): SatelliteEditorRelativeState {
  const a = Math.max(chief.semiMajorAxisKm, 1);
  const radialVector = Math.hypot(roe.deltaEx, roe.deltaEy);
  const crossTrackVector = Math.hypot(degToRad(roe.deltaIxDeg), degToRad(roe.deltaIyDeg));
  const phaseRad = Math.atan2(roe.deltaEy, roe.deltaEx);
  return {
    radialKm: radialVector * a,
    alongTrackKm: degToRad(roe.deltaLambdaDeg) * a,
    crossTrackKm: crossTrackVector * a,
    phaseOffsetDeg: normalizeAngleDeg(radToDeg(phaseRad)),
  };
}

function buildDeputyElements(chief: OrbitalElements, roe: SatelliteEditorRoe, satnum: number, epoch?: Date): OrbitalElements {
  const chiefEx = chief.eccentricity * Math.cos(degToRad(chief.argPerigeeDeg));
  const chiefEy = chief.eccentricity * Math.sin(degToRad(chief.argPerigeeDeg));
  const deputyEx = chiefEx + roe.deltaEx;
  const deputyEy = chiefEy + roe.deltaEy;
  const deputyEcc = Math.min(0.999, Math.hypot(deputyEx, deputyEy));
  const deputyArgPerigee = deputyEcc > 1e-9 ? normalizeAngleDeg(radToDeg(Math.atan2(deputyEy, deputyEx))) : chief.argPerigeeDeg;
  const deputyMeanAnomaly = chief.meanAnomalyDeg + roe.deltaLambdaDeg - roe.deltaEx * 180;
  const chiefIncRad = degToRad(chief.inclinationDeg);
  const deltaIxRad = degToRad(roe.deltaIxDeg);
  const deltaIyRad = degToRad(roe.deltaIyDeg);
  const deputyInclination = chief.inclinationDeg + radToDeg(deltaIxRad);
  const sinInclination = Math.max(Math.abs(Math.sin(chiefIncRad)), 0.1);
  const deputyRaan = chief.raanDeg + radToDeg(deltaIyRad / sinInclination);
  return {
    satnum,
    epoch: epoch ?? chief.epoch,
    semiMajorAxisKm: chief.semiMajorAxisKm + roe.deltaAkm,
    eccentricity: deputyEcc,
    inclinationDeg: deputyInclination,
    raanDeg: normalizeAngleDeg(deputyRaan),
    argPerigeeDeg: normalizeAngleDeg(deputyArgPerigee),
    meanAnomalyDeg: normalizeAngleDeg(deputyMeanAnomaly),
  };
}

function buildDeputyElementsFromHillState(
  chief: OrbitalElements,
  relativePosition: SatelliteEditorRelativeState,
  relativeVelocity: Vec3,
  satnum: number,
  epoch?: Date,
): OrbitalElements {
  const chiefState = stateVectorsFromElements(chief);
  const rHat = normalize(chiefState.position);
  const hVec = cross(chiefState.position, chiefState.velocity);
  const wHat = normalize(hVec);
  const sHat = normalize(cross(wHat, rHat));
  const rhoInertial = add(
    add(scale(rHat, relativePosition.radialKm), scale(sHat, relativePosition.alongTrackKm)),
    scale(wHat, relativePosition.crossTrackKm),
  );
  const rhoDotInertial = add(
    add(scale(rHat, relativeVelocity.x), scale(sHat, relativeVelocity.y)),
    scale(wHat, relativeVelocity.z),
  );
  const omega = scale(wHat, magnitude(hVec) / Math.max(magnitude(chiefState.position) ** 2, 1e-12));
  const deputyPosition = add(chiefState.position, rhoInertial);
  const deputyVelocity = add(chiefState.velocity, add(rhoDotInertial, cross(omega, rhoInertial)));
  return orbitalElementsFromState(deputyPosition, deputyVelocity, epoch ?? chief.epoch, satnum);
}

function nmcCrossTrack(entry: NmcFormationEntry): number {
  const sign = entry.crossTrackSign === "north" ? 1 : -1;
  return sign * (entry.equidistant ? entry.sizeKm * SQRT3 : entry.crossTrackOffsetKm);
}

export function relativeStateForFormation(chief: OrbitalElements, entry: FormationSatelliteEntry, deputyIndex: number): SatelliteEditorRelativeState {
  switch (entry.formationMode) {
    case "custom":
      return entry.relativeModel === "relativeState" ? entry.relativeState : roeToRelativeState(chief, entry.roe);
    case "alongTrack": {
      const half = entry.deputyCount / 2;
      const offset = deputyIndex - (Number.isInteger(half) ? half - 0.5 : Math.floor(half));
      const signedSpacing = entry.direction === "prograde" ? 1 : -1;
      return {
        radialKm: 0,
        alongTrackKm: offset * entry.spacingKm * signedSpacing,
        crossTrackKm: 0,
        phaseOffsetDeg: 0,
      };
    }
    case "nmc": {
      const phase = degToRad(entry.phaseOffsetDeg + entry.orientationDeg);
      return {
        radialKm: entry.sizeKm * Math.cos(phase),
        alongTrackKm: 2 * entry.sizeKm * Math.sin(phase),
        crossTrackKm: nmcCrossTrack(entry),
        phaseOffsetDeg: entry.phaseOffsetDeg,
      };
    }
    case "crossTrackPendulum": {
      const sign = entry.side === "north" ? 1 : -1;
      return {
        radialKm: 0,
        alongTrackKm: 0,
        crossTrackKm: sign * entry.amplitudeKm,
        phaseOffsetDeg: entry.phaseOffsetDeg,
      };
    }
    case "helix": {
      const basePhase = entry.phaseOffsetDeg + (360 / entry.deputyCount) * deputyIndex;
      const theta = degToRad(basePhase);
      const pitchSign = entry.turnDirection === "prograde" ? 1 : -1;
      return {
        radialKm: entry.radiusKm * Math.cos(theta),
        alongTrackKm: pitchSign * deputyIndex * entry.pitchKm,
        crossTrackKm: entry.radiusKm * Math.sin(theta),
        phaseOffsetDeg: basePhase,
      };
    }
    case "gco": {
      const basePhase = entry.phaseOffsetDeg + (360 / entry.deputyCount) * deputyIndex;
      const theta = degToRad(basePhase);
      const rotationSign = entry.rotationDirection === "prograde" ? 1 : -1;
      const sinTheta = Math.sin(theta) * rotationSign;
      const cosTheta = Math.cos(theta);
      return {
        // General circular / record-disk orbit:
        // radial : along-track : cross-track amplitude = 1/2 : 1 : sqrt(3)/2
        // which keeps ||r_rel|| ~= radiusKm and enforces z = sqrt(3) x.
        radialKm: 0.5 * entry.radiusKm * sinTheta,
        alongTrackKm: entry.radiusKm * cosTheta,
        crossTrackKm: 0.5 * SQRT3 * entry.radiusKm * sinTheta,
        phaseOffsetDeg: basePhase,
      };
    }
  }
}

function gcoRelativeVelocity(chief: OrbitalElements, entry: GcoFormationEntry, deputyIndex: number): Vec3 {
  const basePhase = entry.phaseOffsetDeg + (360 / entry.deputyCount) * deputyIndex;
  const theta = degToRad(basePhase);
  const phaseRate = Math.sqrt(EARTH_MU_KM3_S2 / Math.max(chief.semiMajorAxisKm, 1) ** 3);
  const direction = entry.rotationDirection === "prograde" ? 1 : -1;
  return {
    x: 0.5 * entry.radiusKm * Math.cos(theta) * phaseRate * direction,
    y: -entry.radiusKm * Math.sin(theta) * phaseRate * direction,
    z: 0.5 * SQRT3 * entry.radiusKm * Math.cos(theta) * phaseRate * direction,
  };
}

export function deputyElements(
  chief: OrbitalElements,
  entry: FormationSatelliteEntry,
  deputyIndex: number,
  satnum: number,
): OrbitalElements {
  if (entry.formationMode === "gco") {
    const position = relativeStateForFormation(chief, entry, deputyIndex);
    const velocity = gcoRelativeVelocity(chief, entry, deputyIndex);
    return buildDeputyElementsFromHillState(chief, position, velocity, satnum, entry.epoch);
  }
  const roe = entry.formationMode === "custom" && entry.relativeModel === "roe"
    ? entry.roe
    : relativeStateToRoe(chief, relativeStateForFormation(chief, entry, deputyIndex));
  return buildDeputyElements(chief, roe, satnum, entry.epoch);
}
