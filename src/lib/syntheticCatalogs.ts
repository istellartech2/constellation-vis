import { sunVectorECI } from "./astronomy";
import { j2SecularRates } from "./j2Propagator";
import { createCatalog, setCatalogRow, type SatelliteCatalog } from "./satelliteCatalog";

/**
 * Synthetic catalogs for load testing and "what would it look like" views.
 * None of these satellites exist; every set carries an id range (8xx/7xx
 * million) that can never collide with NORAD numbers.
 */

const MU_KM3_S2 = 398600.4418;
const EARTH_RADIUS_KM = 6378.137;
const DEG = Math.PI / 180;
const REV_DAY_TO_RAD_MIN = (2 * Math.PI) / 1440;

export type SyntheticPreset = "starmind" | "walker-mix";

export interface SyntheticPresetInfo {
  id: SyntheticPreset;
  label: string;
  /** One line shown under the option. */
  summary: string;
  /** Satellite id base (9 digits). */
  satnumBase: number;
}

export const SYNTHETIC_PRESETS: readonly SyntheticPresetInfo[] = [
  {
    id: "starmind",
    label: "SpaceX Starmind 推定",
    summary: "FCC決定書の公称軌道550–1,002 km。低傾斜・太陽同期系の6群（最大100万機）",
    satnumBase: 700_000_000,
  },
  {
    id: "walker-mix",
    label: "汎用 Walker 混合",
    summary: "53°/70°/97.6°/87.9°/40° の6シェルを全周に均等配置する負荷試験用セット",
    satnumBase: 800_000_000,
  },
];

export const SYNTHETIC_COUNTS = [10_000, 100_000, 1_000_000] as const;

/** Mean motion (rev/day) of a circular orbit at `altKm`, using the μ `catalogFromSpecs` uses. */
function meanMotionRevDay(altKm: number): number {
  const a = EARTH_RADIUS_KM + altKm;
  return (Math.sqrt(MU_KM3_S2 / a ** 3) * 86400) / (2 * Math.PI);
}

/** Match the circular radius after the J2 propagator's un-Kozai correction. */
function j2MeanMotionRevDay(altKm: number, inclinationDeg: number): number {
  const radiusKm = EARTH_RADIUS_KM + altKm;
  const inclination = inclinationDeg * DEG;
  let motion = meanMotionRevDay(altKm);
  for (let i = 0; i < 4; i++) {
    const { semiMajorAxisKm } = j2SecularRates(motion * REV_DAY_TO_RAD_MIN, 0, inclination);
    motion *= (semiMajorAxisKm / radiusKm) ** 1.5;
  }
  return motion;
}

/** Right ascension of the Sun (deg, 0–360) at `epochMs`. */
export function sunRightAscensionDeg(epochMs: number): number {
  const s = sunVectorECI(new Date(epochMs));
  return ((Math.atan2(s.y, s.x) / DEG) % 360 + 360) % 360;
}

/** Small deterministic PRNG so synthetic catalogs are reproducible. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Nominal orbits from FCC DA 26-1273, Grant, and SpaceX's May 29, 2026
// supplement, Table 1. See docs/synthetic-catalogs.md for model assumptions.
const STARMIND_GROUPS = [
  { minAltKm: 550, maxAltKm: 568, incDeg: 30, shells: 10, planesPerShell: 30, satsPerPlane: 333, twilight: false },
  { minAltKm: 565, maxAltKm: 585, incDeg: 97.7, shells: 10, planesPerShell: 2, satsPerPlane: 4999, twilight: true },
  { minAltKm: 686, maxAltKm: 718, incDeg: 30, shells: 25, planesPerShell: 30, satsPerPlane: 333, twilight: false },
  { minAltKm: 707, maxAltKm: 744, incDeg: 97.2, shells: 22, planesPerShell: 2, satsPerPlane: 5565, twilight: true },
  { minAltKm: 946, maxAltKm: 978, incDeg: 30, shells: 25, planesPerShell: 30, satsPerPlane: 333, twilight: false },
  { minAltKm: 967, maxAltKm: 1002, incDeg: 99.4, shells: 22, planesPerShell: 2, satsPerPlane: 5770, twilight: true },
] as const;

const STARMIND_CAPACITY = STARMIND_GROUPS.reduce(
  (sum, group) => sum + group.shells * group.planesPerShell * group.satsPerPlane,
  0,
);

function starmindCatalog(count: number, epochMs: number, satnumBase: number): SatelliteCatalog {
  const cat = createCatalog(count);
  const rand = mulberry32(7);
  const sunRa = sunRightAscensionDeg(epochMs);
  let capacityThroughPlane = 0;
  let row = 0;
  for (const group of STARMIND_GROUPS) {
    const shellWidth = (group.maxAltKm - group.minAltKm) / group.shells;
    const nodeStep = 360 / group.planesPerShell;
    for (let s = 0; s < group.shells; s++) {
      const shellAltKm = group.minAltKm + (s + 0.5) * shellWidth;
      const firstNode = group.twilight ? sunRa - 90 : rand() * nodeStep;
      for (let p = 0; p < group.planesPerShell; p++) {
        // Round the cumulative allocation so all planes add up to count.
        capacityThroughPlane += group.satsPerPlane;
        const endRow = Math.round(count * capacityThroughPlane / STARMIND_CAPACITY);
        const inPlane = endRow - row;
        if (inPlane === 0) continue;

        // Give nearby planes distinct radii within the central half of the shell.
        const planeAltKm = shellAltKm + shellWidth * ((p + 0.5) / group.planesPerShell - 0.5) / 2;
        const mm = j2MeanMotionRevDay(planeAltKm, group.incDeg);
        const raanDeg = ((firstNode + nodeStep * p) % 360 + 360) % 360;
        const phase0 = rand() * 360;
        for (let j = 0; j < inPlane; j++) {
          setCatalogRow(cat, row, {
            satnum: satnumBase + row,
            epochMs,
            meanMotionRevDay: mm,
            eccentricity: 0,
            inclinationDeg: group.incDeg,
            raanDeg,
            argPerigeeDeg: 0,
            meanAnomalyDeg: (phase0 + (360 * j) / inPlane) % 360,
          });
          row++;
        }
      }
    }
  }
  return cat;
}

const WALKER_SHELLS = [
  { altKm: 340, incDeg: 53, share: 0.2 },
  { altKm: 550, incDeg: 53, share: 0.25 },
  { altKm: 570, incDeg: 70, share: 0.15 },
  { altKm: 560, incDeg: 97.6, share: 0.15 },
  { altKm: 1100, incDeg: 87.9, share: 0.15 },
  { altKm: 1200, incDeg: 40, share: 0.1 },
];

/** Walker-like mix spread over the full 360° of RAAN, no names (names dominate memory at 10^6). */
function walkerMixCatalog(count: number, epochMs: number, satnumBase: number, seed = 1): SatelliteCatalog {
  const cat = createCatalog(count);
  const rand = mulberry32(seed);
  let row = 0;
  WALKER_SHELLS.forEach((shell, s) => {
    const n = s === WALKER_SHELLS.length - 1 ? count - row : Math.round(count * shell.share);
    if (n <= 0) return;
    const planes = Math.max(1, Math.round(Math.sqrt(n / 2)));
    const perPlane = Math.ceil(n / planes);
    const mm = meanMotionRevDay(shell.altKm);
    for (let k = 0; k < n && row < count; k++) {
      const p = Math.floor(k / perPlane);
      const j = k % perPlane;
      setCatalogRow(cat, row, {
        satnum: satnumBase + row,
        epochMs,
        meanMotionRevDay: mm,
        eccentricity: 0.0001 + rand() * 0.0009,
        inclinationDeg: shell.incDeg,
        raanDeg: (360 * p) / planes,
        argPerigeeDeg: 0,
        meanAnomalyDeg: ((360 * j) / perPlane + (360 * p) / (planes * perPlane) + rand() * 0.5) % 360,
      });
      row++;
    }
  });
  return cat;
}

export function syntheticCatalog(preset: SyntheticPreset, count: number, epochMs: number): SatelliteCatalog {
  const info = SYNTHETIC_PRESETS.find((p) => p.id === preset) ?? SYNTHETIC_PRESETS[1];
  return info.id === "starmind"
    ? starmindCatalog(count, epochMs, info.satnumBase)
    : walkerMixCatalog(count, epochMs, info.satnumBase);
}
