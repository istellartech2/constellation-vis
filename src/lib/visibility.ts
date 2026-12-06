import * as satellite from "satellite.js";
import { analysisTimes } from "./analysisTime";
import { summarizeCounts } from "./accessMetrics";
import * as THREE from "three";
import type { SatelliteSpec } from "./satellites";
import { toSatrec } from "./satellites";
import type { GroundStation, VisibilityMode } from "./groundStations";
import { computeSensorDirectionEci } from "./orbitalCoordinates";
import type { SatelliteAttitudeSettings } from "./attitude/types";
import {
  isPlainLvlhAttitude,
  isPlainLvlhContext,
  prepareAttitudeContext,
  satelliteAttitudeFromContext,
  sensorBoresightEci,
  type AttitudeTimeContext,
} from "./attitude/satelliteAttitude";
import { attitudeSettingsKey, resolveSatelliteAttitude } from "./attitude/resolve";

/** Convert a list of satellite specs to satrec objects. */
function toSatrecs(sats: SatelliteSpec[]): satellite.SatRec[] {
  return sats.map((s) => toSatrec(s));
}

export interface VisibilityCriteria {
  minElevationDeg?: number;
  visibilityMode?: VisibilityMode;
  maxOffNadirDeg?: number;
}

/**
 * The satellite-side sensor field of view, as an extra AND condition on top of
 * each station's own criteria.
 *
 * These are the *same three numbers* the 3D scene draws its FOV cone from
 * (`fovConeHalfAngleDeg` / `fovConeAlongTrackDeg` / `fovConeCrossTrackDeg` in
 * `DisplaySettings`) — there is deliberately no second, analysis-only copy of
 * the definition. `alongTrackDeg` / `crossTrackDeg` tilt the *boresight*
 * (pitch/roll); the cone itself is circular with half-angle `halfAngleDeg`.
 * With both tilts at 0 this reduces to a nadir-centred off-nadir limit, i.e.
 * the same thing a station's `maxOffNadirDeg = halfAngleDeg` expresses.
 */
export interface SatelliteFovCriteria {
  halfAngleDeg: number;
  alongTrackDeg: number;
  crossTrackDeg: number;
}

/**
 * The satellite attitude law applied to the FOV boresight (通信タブ ›
 * 衛星の姿勢とセンサ). Optional everywhere: omitted, or 地球指向, keeps the
 * legacy LVLH pointing bit for bit. `stations` are the scenario's ground
 * stations (for 地上局指向), which need not be the stations being evaluated.
 *
 * `settings` is the global setting; the functions that receive the satellite
 * specs apply each satellite's shell / satellite override on top of it
 * (`resolveSatelliteAttitude`). Without a `FovAttitude` the overrides are
 * ignored too, so callers that want Earth pointing (comparison, global
 * access) simply omit it.
 */
export interface FovAttitude {
  settings: SatelliteAttitudeSettings;
  stations: readonly GroundStation[];
}

/**
 * Time-only attitude data for one step, or undefined when the legacy LVLH
 * path applies (no attitude, or plain 地球指向 with no 運用スケジュール).
 */
export function attitudeContextFor(attitude: FovAttitude | undefined, date: Date): AttitudeTimeContext | undefined {
  if (!attitude || isPlainLvlhAttitude(attitude.settings, attitude.stations)) return undefined;
  const ctx = prepareAttitudeContext(date, attitude.settings, attitude.stations);
  return isPlainLvlhContext(ctx) ? undefined : ctx;
}

/**
 * Satellites grouped by their resolved attitude settings, so the time-only
 * context is built once per distinct setting per step (not per satellite).
 */
export interface FovAttitudeGroups {
  /** One `FovAttitude` per distinct resolved setting. */
  groups: FovAttitude[];
  /** Group index of each satellite (same order as the specs). */
  groupOf: Uint32Array;
}

/**
 * Resolve every satellite's attitude (global + its override) and group equal
 * settings. Null when there is no attitude or every satellite resolves to
 * plain 地球指向 — the caller then keeps the legacy LVLH path bit for bit.
 */
export function prepareFovAttitudeGroups(
  attitude: FovAttitude | undefined,
  sats: readonly SatelliteSpec[],
): FovAttitudeGroups | null {
  if (!attitude) return null;
  const byKey = new Map<string, number>();
  const groups: FovAttitude[] = [];
  const groupOf = new Uint32Array(sats.length);
  let allPlain = true;
  sats.forEach((spec, i) => {
    const settings = resolveSatelliteAttitude(spec, attitude.settings);
    const key = attitudeSettingsKey(settings);
    let g = byKey.get(key);
    if (g === undefined) {
      g = groups.length;
      byKey.set(key, g);
      groups.push({ settings, stations: attitude.stations });
      if (!isPlainLvlhAttitude(settings, attitude.stations)) allPlain = false;
    }
    groupOf[i] = g;
  });
  return allPlain ? null : { groups, groupOf };
}

/** Per-satellite contexts at one time: `contexts[groupOf[i]]` is satellite i's. */
export function attitudeContextsFor(groups: FovAttitudeGroups, date: Date): (AttitudeTimeContext | undefined)[] {
  return groups.groups.map((g) => attitudeContextFor(g, date));
}

/**
 * Boresight of one satellite in **ECF**, or null when the state is degenerate.
 *
 * Station-independent, so callers compute it once per satellite per time step
 * and reuse it for every ground station. `eciToEcf` is a rotation about the
 * Z axis, which is valid for a direction vector (no origin shift involved).
 *
 * `attitude` (from {@link attitudeContextFor}, or a {@link FovAttitude} plus
 * date) applies a non-LVLH attitude law; without it the legacy LVLH pointing
 * and its no-velocity nadir fallback are used unchanged.
 */
export function computeFovBoresightEcf(
  positionEci: satellite.EciVec3<number>,
  velocityEci: satellite.EciVec3<number> | undefined,
  gmst: number,
  fov: SatelliteFovCriteria,
  attitude?: AttitudeTimeContext | (FovAttitude & { date: Date }),
): satellite.EcfVec3<number> | null {
  const ctx = attitude && "date" in attitude ? attitudeContextFor(attitude, attitude.date) : attitude;
  if (ctx && ctx.mode !== "lvlh") {
    const q = satelliteAttitudeFromContext(positionEci, velocityEci, ctx);
    const b = sensorBoresightEci(q, fov.alongTrackDeg, fov.crossTrackDeg);
    return satellite.eciToEcf(b, gmst);
  }

  if (velocityEci) {
    const boresight = computeSensorDirectionEci(
      positionEci,
      velocityEci,
      fov.alongTrackDeg,
      fov.crossTrackDeg,
    );
    if (boresight) {
      return satellite.eciToEcf(
        { x: boresight.x, y: boresight.y, z: boresight.z },
        gmst,
      );
    }
  }

  // No usable velocity: fall back to pure nadir (the tilt is undefined without
  // an along-track direction), matching the scene's own fallback.
  const ecf = satellite.eciToEcf(positionEci, gmst);
  const norm = Math.hypot(ecf.x, ecf.y, ecf.z);
  if (norm === 0) return null;
  return { x: -ecf.x / norm, y: -ecf.y / norm, z: -ecf.z / norm };
}

/** True when the station lies inside the satellite's (possibly tilted) FOV cone. */
export function withinSatelliteFov(
  satelliteEcf: { x: number; y: number; z: number },
  stationEcf: { x: number; y: number; z: number },
  boresightEcf: { x: number; y: number; z: number },
  halfAngleDeg: number,
): boolean {
  const dx = stationEcf.x - satelliteEcf.x;
  const dy = stationEcf.y - satelliteEcf.y;
  const dz = stationEcf.z - satelliteEcf.z;
  const range = Math.hypot(dx, dy, dz);
  const boresightNorm = Math.hypot(boresightEcf.x, boresightEcf.y, boresightEcf.z);
  if (range === 0 || boresightNorm === 0) return false;

  const cos = THREE.MathUtils.clamp(
    (dx * boresightEcf.x + dy * boresightEcf.y + dz * boresightEcf.z) /
      (range * boresightNorm),
    -1,
    1,
  );
  return Math.acos(cos) <= THREE.MathUtils.degToRad(halfAngleDeg);
}

interface PreparedObserver {
  name?: string;
  observer: {
    longitude: number;
    latitude: number;
    height: number;
  };
  stationEcf: {
    x: number;
    y: number;
    z: number;
  };
  criteria: Required<VisibilityCriteria>;
}

function prepareObserver(station: GroundStation | (VisibilityCriteria & {
  name?: string;
  latitudeDeg: number;
  longitudeDeg: number;
  heightKm: number;
})): PreparedObserver {
  const observer = {
    longitude: satellite.degreesToRadians(station.longitudeDeg),
    latitude: satellite.degreesToRadians(station.latitudeDeg),
    height: station.heightKm,
  };

  return {
    name: station.name,
    observer,
    stationEcf: satellite.geodeticToEcf(observer),
    criteria: normalizeVisibilityCriteria(station),
  };
}

export function normalizeVisibilityCriteria(
  criteria: VisibilityCriteria,
): Required<VisibilityCriteria> {
  return {
    minElevationDeg: criteria.minElevationDeg ?? 0,
    visibilityMode: criteria.visibilityMode ?? "elevation_only",
    maxOffNadirDeg: criteria.maxOffNadirDeg ?? Number.POSITIVE_INFINITY,
  };
}

export function computeOffNadirAngleRad(
  satelliteEcf: satellite.EcfVec3<number>,
  stationEcf: { x: number; y: number; z: number },
): number | null {
  const nadir = new THREE.Vector3(-satelliteEcf.x, -satelliteEcf.y, -satelliteEcf.z);
  const toStation = new THREE.Vector3(
    stationEcf.x - satelliteEcf.x,
    stationEcf.y - satelliteEcf.y,
    stationEcf.z - satelliteEcf.z,
  );

  if (nadir.lengthSq() === 0 || toStation.lengthSq() === 0) {
    return null;
  }

  const dot = THREE.MathUtils.clamp(
    nadir.normalize().dot(toStation.normalize()),
    -1,
    1,
  );
  return Math.acos(dot);
}

export function passesVisibilityCriteria(
  elevationRad: number,
  offNadirRad: number | null,
  criteria: VisibilityCriteria,
): boolean {
  const normalized = normalizeVisibilityCriteria(criteria);
  const minElevationRad = THREE.MathUtils.degToRad(normalized.minElevationDeg);
  const maxOffNadirRad = THREE.MathUtils.degToRad(normalized.maxOffNadirDeg);
  const elevationPass = elevationRad >= minElevationRad;
  const offNadirPass = offNadirRad !== null && offNadirRad <= maxOffNadirRad;

  switch (normalized.visibilityMode) {
    case "elevation_only":
      return elevationPass;
    case "off_nadir_only":
      return offNadirPass;
    case "and":
      return elevationPass && offNadirPass;
    default:
      return elevationPass;
  }
}

function countVisibleSatellitesForObserver(
  satRecs: satellite.SatRec[],
  prepared: PreparedObserver,
  date: Date,
  fov?: SatelliteFovCriteria,
  attitude?: FovAttitude,
  groups?: FovAttitudeGroups | null,
): number {
  const gmst = satellite.gstime(date);
  // Per-satellite overrides (groups) when the caller resolved them; otherwise
  // one context for every satellite, as before.
  const contexts = fov && groups ? attitudeContextsFor(groups, date) : null;
  const ctx = fov && !groups ? attitudeContextFor(attitude, date) : undefined;
  let count = 0;

  for (let i = 0; i < satRecs.length; i++) {
    const rec = satRecs[i];
    const pv = satellite.propagate(rec, date);
    if (!pv?.position) continue;

    const ecf = satellite.eciToEcf(pv.position, gmst);
    const boresightEcf = fov
      ? computeFovBoresightEcf(pv.position, pv.velocity || undefined, gmst, fov, contexts ? contexts[groups!.groupOf[i]] : ctx)
      : null;
    if (isVisibleFromPreparedObserver(ecf, prepared, fov, boresightEcf)) {
      count++;
    }
  }

  return count;
}

function isVisibleFromPreparedObserver(
  satelliteEcf: satellite.EcfVec3<number>,
  prepared: PreparedObserver,
  fov?: SatelliteFovCriteria,
  boresightEcf?: satellite.EcfVec3<number> | null,
): boolean {
  const look = satellite.ecfToLookAngles(prepared.observer, satelliteEcf);
  const offNadirRad = computeOffNadirAngleRad(satelliteEcf, prepared.stationEcf);
  if (!passesVisibilityCriteria(look.elevation, offNadirRad, prepared.criteria)) {
    return false;
  }
  // The satellite's own FOV is an additional AND on top of the station's
  // criteria: a satellite the station can see is still useless if the station
  // falls outside the sensor cone.
  if (!fov) return true;
  if (!boresightEcf) return false;
  return withinSatelliteFov(satelliteEcf, prepared.stationEcf, boresightEcf, fov.halfAngleDeg);
}

/** Count visible satellites for a single ground station at a given time. */
export function countVisibleSatellites(
  satRecs: satellite.SatRec[],
  station: GroundStation,
  date: Date,
  fov?: SatelliteFovCriteria,
  attitude?: FovAttitude,
): number {
  return countVisibleSatellitesForObserver(satRecs, prepareObserver(station), date, fov, attitude);
}

/**
 * Compute the average number of visible satellites over the given duration.
 * The average is taken across regular time steps.
 */
export interface VisibilityStats {
  avg: number;
  median: number;
  nonZeroRate: number;
  visibleStepCount: number;
  visibleSeconds: number;
  visibleHours: number;
}

/**
 * Compute visibility statistics (average, median, non-zero rate) over the given duration.
 */
export function visibilityStats(
  sats: SatelliteSpec[],
  station: GroundStation,
  start: Date,
  durationHours = 12,
  stepSec = 10,
  fov?: SatelliteFovCriteria,
  attitude?: FovAttitude,
): VisibilityStats {
  const satRecs = toSatrecs(sats);
  const prepared = prepareObserver(station);
  const groups = fov ? prepareFovAttitudeGroups(attitude, sats) : null;
  const startMs = start.getTime();
  const times = analysisTimes(startMs, durationHours * 3600, stepSec);
  const counts: number[] = [];
  for (const ms of times) {
    counts.push(countVisibleSatellitesForObserver(satRecs, prepared, new Date(ms), fov, undefined, groups));
  }
  const weighted = counts.slice(0, -1).map((count, i) => ({ count, seconds: (times[i + 1] - times[i]) / 1000 }));
  const totalSeconds = durationHours * 3600;
  const total = weighted.reduce((sum, s) => sum + s.count * s.seconds, 0);
  const sorted = weighted.toSorted((a, b) => a.count - b.count);
  let cumulative = 0;
  const median = sorted.find((s) => { cumulative += s.seconds; return cumulative >= totalSeconds / 2; })?.count ?? 0;
  const visibleSeconds = weighted.reduce((sum, s) => sum + (s.count > 0 ? s.seconds : 0), 0);
  return {
    avg: total / totalSeconds,
    median,
    nonZeroRate: visibleSeconds / totalSeconds,
    visibleStepCount: weighted.filter((s) => s.count > 0).length,
    visibleSeconds,
    visibleHours: visibleSeconds / 3600,
  };
}

export function averageVisibility(
  sats: SatelliteSpec[],
  station: GroundStation,
  start: Date,
  durationHours = 12,
  stepSec = 10,
  fov?: SatelliteFovCriteria,
  attitude?: FovAttitude,
): number {
  return visibilityStats(sats, station, start, durationHours, stepSec, fov, attitude).avg;
}

/**
 * Generate a CSV visibility report for multiple ground stations.
 * Each row corresponds to a time step.
 */
/**
 * Calculate visibility data for station access analysis visualization.
 * Returns time series data for each ground station.
 */
export interface StationVisibilityEntry {
  name: string;
  visibleCount: number;
}

export interface StationVisibilitySample {
  time: string;
  timestamp: number;
  stations: StationVisibilityEntry[];
}

export function calculateStationAccessData(
  sats: SatelliteSpec[],
  stations: GroundStation[],
  start: Date,
  durationHours = 24,
  stepSeconds = 10,
  fov?: SatelliteFovCriteria,
  attitude?: FovAttitude,
): StationVisibilitySample[] {
  const satRecs = toSatrecs(sats);
  const observers = stations.map((gs) => prepareObserver(gs));
  const groups = fov ? prepareFovAttitudeGroups(attitude, sats) : null;

  const result: StationVisibilitySample[] = [];

  const startMs = start.getTime();
  for (const ms of analysisTimes(startMs, durationHours * 3600, stepSeconds)) {
    const current = new Date(ms);
    const gmst = satellite.gstime(current);
    const contexts = groups ? attitudeContextsFor(groups, current) : null;
    const counts = observers.map(() => 0);

    satRecs.forEach((rec, si) => {
      const pv = satellite.propagate(rec, current);
      if (!pv?.position) return;

      const ecf = satellite.eciToEcf(pv.position, gmst);
      // Station-independent, so the boresight is computed once per satellite
      // per step and reused for every observer.
      const boresightEcf = fov
        ? computeFovBoresightEcf(pv.position, pv.velocity || undefined, gmst, fov, contexts?.[groups!.groupOf[si]])
        : null;
      observers.forEach((obs, gi) => {
        if (isVisibleFromPreparedObserver(ecf, obs, fov, boresightEcf)) counts[gi]++;
      });
    });

    const timeStr = current.toISOString().substr(11, 8); // HH:MM:SS format
    result.push({
      time: timeStr,
      timestamp: ms,
      stations: observers.map((obs, i) => ({
        name: obs.name ?? `Station ${i + 1}`,
        visibleCount: counts[i],
      })),
    });
  }

  return result;
}

/**
 * Average visibility data over specified interval (e.g., 6 points = 1 minute for 10-second data).
 */
export function averageVisibilityData(
  data: StationVisibilitySample[],
  averagePoints: number = 6
): StationVisibilitySample[] {
  const averaged: StationVisibilitySample[] = [];

  for (let i = 0; i < data.length; i += averagePoints) {
    const chunk = data.slice(i, Math.min(i + averagePoints, data.length));
    if (chunk.length === 0) continue;

    // Use the middle timestamp and time
    const middleIndex = Math.floor(chunk.length / 2);
    const middleData = chunk[middleIndex];

    // Calculate average for each station
    const stationAverages = middleData.stations.map((station, stationIndex) => {
      const sum = chunk.reduce((acc, d) => acc + d.stations[stationIndex].visibleCount, 0);
      return {
        name: station.name,
        visibleCount: sum / chunk.length // Keep decimal values for more accurate representation
      };
    });

    averaged.push({
      time: middleData.time,
      timestamp: middleData.timestamp,
      stations: stationAverages
    });
  }

  return averaged;
}

/**
 * Calculate statistics for station access analysis.
 */
export function calculateStationStats(
  data: StationVisibilitySample[]
): Array<{
  name: string;
  averageVisible: number;
  nonZeroRate: number;
}> {
  if (data.length === 0) return [];

  const stationNames = data[0].stations.map(s => s.name);
  
  return stationNames.map(name => {
    const counts = data.map(d => d.stations.find(s => s.name === name)?.visibleCount || 0);
    const totalCount = counts.reduce((sum, count) => sum + count, 0);
    const nonZeroCount = counts.filter(count => count > 0).length;
    
    return {
      name,
      averageVisible: totalCount / counts.length,
      nonZeroRate: nonZeroCount / counts.length
    };
  });
}

export function generateVisibilityReport(
  sats: SatelliteSpec[],
  stations: GroundStation[],
  start: Date,
  durationHours = 24,
  stepSec = 10,
  fov?: SatelliteFovCriteria,
  attitude?: FovAttitude,
): string {
  const satRecs = toSatrecs(sats);
  const observers = stations.map((gs) => prepareObserver(gs));
  const groups = fov ? prepareFovAttitudeGroups(attitude, sats) : null;

  const header = ["Time(sec)", ...stations.map((s) => s.name)].join(",");
  const lines: string[] = [header];

  const startMs = start.getTime();
  for (const ms of analysisTimes(startMs, durationHours * 3600, stepSec)) {
    const t = (ms - startMs) / 1000;
    const current = new Date(ms);
    const counts = observers.map(() => 0);
    observers.forEach((obs, gi) => {
      counts[gi] = countVisibleSatellitesForObserver(satRecs, obs, current, fov, undefined, groups);
    });
    lines.push([String(t), ...counts.map(String)].join(","));
  }

  return lines.join("\n");
}

// Calculate availability metrics for stations
export function calculateAvailabilityMetrics(
  visibilityData: StationVisibilitySample[], 
  stationIndices: number[],
  intervalSeconds: number = 10
): Array<{
  timeAvailability: number;
  interruptionFrequency: number;
  maxInterruptionTime: number;
  avgInterruptionTime: number;
}> {
  const durationSeconds = visibilityData.length > 1
    ? (visibilityData.at(-1)!.timestamp - visibilityData[0].timestamp) / 1000 : 0;
  return stationIndices.map((index) => {
    const metrics = summarizeCounts(visibilityData.map((s) => s.stations[index]?.visibleCount ?? 0), intervalSeconds, durationSeconds);
    return {
      timeAvailability: metrics.availabilityPct,
      interruptionFrequency: metrics.interruptionCount,
      maxInterruptionTime: metrics.maxGapMin,
      avgInterruptionTime: metrics.avgGapMin,
    };
  });
}
