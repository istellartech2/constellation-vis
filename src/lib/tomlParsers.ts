import type { SatelliteSpec } from "./satellites";
import type { GroundStation, VisibilityMode } from "./groundStations";
import type { IslShellRange } from "./isl/types";
import { attitudeOverrideFromRecord } from "./attitude/resolve";
import {
  expandSatelliteEditorConfig,
  parseSatelliteEditorConfig,
} from "./satelliteEditorSerializer";
import {
  FIELD_REGISTRY,
  defaultFor,
  generateShell,
  parseTomlScalar,
  scanArrayTable,
  significantPlaneSizes,
  type PatternId,
  type PatternShellInput,
  type TomlScalar,
} from "./constellationPatterns";

/** Runtime parsing fills these defaults even when the editor omits them. */
const REQUIRED_FIELDS = ["count", "planes", "apogee_altitude", "inclination"] as const;
type RequiredField = (typeof REQUIRED_FIELDS)[number];
export type ConstellationShellConfig = PatternShellInput & Required<Pick<PatternShellInput, RequiredField>>;

/** The eleven fields that existed before the multi-pattern schema. */
export type BaseConstellationShellFields =
  | "name"
  | "count"
  | "planes"
  | "phasing"
  | "apogee_altitude"
  | "eccentricity"
  | "inclination"
  | "raan_range"
  | "raan_start"
  | "argp"
  | "mean_anomaly_0";

export interface ConstellationConfig {
  epoch: Date;
  shells: ConstellationShellConfig[];
}

function numberOrDefault(value: unknown, defaultValue: number): number {
  if (value === undefined || value === null || value === "") return defaultValue;
  const n = Number(value);
  return Number.isFinite(n) ? n : defaultValue;
}

export function parseSatellitesToml(text: string): SatelliteSpec[] {
  return expandSatelliteEditorConfig(parseSatelliteEditorConfig(text));
}

interface GeneratedShells {
  satellites: SatelliteSpec[];
  /** One entry per shell, with the metadata needed to resolve ISL participation. */
  ranges: IslShellRange[];
}

/**
 * Generate every shell's satellites, tracking each shell's own generated count
 * separately (a shell's inner loop must stop once *that shell* has produced
 * `count` satellites — not once the whole accumulated array reaches `count`,
 * which truncates every shell after the first in a multi-shell constellation).
 *
 * The per-pattern geometry lives in `constellationPatterns/`; this function is
 * only the loop that chains satellite numbers, index ranges and warnings.
 */
function generateFromShellsDetailed(con: ConstellationConfig, baseOffset: number): GeneratedShells {
  const epoch = con.epoch instanceof Date ? con.epoch : new Date(String(con.epoch));
  // ID ranges:
  //   1-9999: Constellation generated satellites
  //   10000-: NORAD catalog IDs (CelesTrak imports; six digits since 2026-07)
  //   910000000-999999999: Local manual/formation/filing numbers (localSatnum.ts);
  //   older satellites.toml files may still hold local numbers in 90000-99999.
  let nextSatnum = 1;
  const sats: SatelliteSpec[] = [];
  const ranges: IslShellRange[] = [];

  (con.shells ?? []).forEach((shell, shellIdx) => {
    const startIndex = baseOffset + sats.length;
    const generated = generateShell(shell, epoch, nextSatnum);
    nextSatnum = generated.nextSatnum;
    // Per-shell attitude: one shared override object for the whole shell. Only
    // attached when present, so scenarios without one serialize unchanged.
    const attitude = attitudeOverrideFromRecord(shell);
    if (attitude) {
      for (const spec of generated.specs) sats.push({ ...spec, attitude, attitudeSource: "shell" });
    } else {
      sats.push(...generated.specs);
    }

    // `planeSizes` and `wrapPlanes` are only written when they say something
    // the default greedy plane layout does not — `IslShellRange` is serialized
    // key-by-key into `src/lib/satellites.generated.ts`, so unconditional keys
    // would rewrite that file for every existing constellation.
    const planeSizes = significantPlaneSizes(
      generated.planeSizes,
      generated.specs.length,
      generated.planes,
    );

    ranges.push({
      key: String(shellIdx),
      name: shell.name,
      startIndex,
      count: generated.specs.length,
      planes: generated.planes,
      ...(planeSizes ? { planeSizes } : {}),
      ...(generated.wrapPlanes ? {} : { wrapPlanes: false }),
    });
  });

  return { satellites: sats, ranges };
}

function generateFromShells(con: ConstellationConfig): SatelliteSpec[] {
  return generateFromShellsDetailed(con, 0).satellites;
}

/**
 * Resolve shell index ranges for ISL participation/topology, from the
 * *actual* generated satellite counts rather than the nominal `shell.count`.
 * `baseOffset` is the number of satellites.toml satellites that
 * precede the constellation shells in the combined array.
 */
export function generateShellRanges(con: ConstellationConfig, baseOffset: number): IslShellRange[] {
  return generateFromShellsDetailed(con, baseOffset).ranges;
}

// Omitted inclination is pattern-dependent (e.g. 90° for Walker Star).
const ALWAYS_PRESENT = new Set<string>(REQUIRED_FIELDS);

function shellFromRecord(row: Record<string, TomlScalar>): ConstellationShellConfig {
  const shell: PatternShellInput = {
    name: typeof row.name === "string" ? row.name : undefined,
  };

  // Pass 1: non-numeric fields. `pattern` must be resolved before any numeric
  // default is evaluated, because `defaultFor` dispatches on `patternIdOf(shell)`.
  for (const spec of FIELD_REGISTRY) {
    const raw = row[spec.key];
    if (spec.kind === "string") {
      shell[spec.key] = typeof raw === "string" && raw !== "" ? raw : undefined;
    } else if (spec.kind === "intArray") {
      shell[spec.key] = Array.isArray(raw) ? raw.map((v) => Number(v)) : undefined;
    } else if (spec.kind === "boolean") {
      // The line scanner leaves a bare `true` / `false` as a string.
      shell[spec.key] = raw === "true" ? true : raw === "false" ? false : undefined;
    }
  }

  // Pass 2: numeric fields.
  for (const spec of FIELD_REGISTRY) {
    if (spec.kind !== "number" && spec.kind !== "int") continue;
    const raw = row[spec.key];

    if (ALWAYS_PRESENT.has(spec.key)) {
      const fallback = defaultFor(spec.key, shell) ?? 0;
      shell[spec.key] = numberOrDefault(raw, fallback);
      continue;
    }
    // Optional numeric field: undefined when absent, so the pattern layer
    // applies its own (pattern-aware) default.
    shell[spec.key] = raw !== undefined ? numberOrDefault(raw, 0) : undefined;
  }

  // The ALWAYS_PRESENT keys were just filled in above, so the record does
  // satisfy the interface's required fields.
  return shell as ConstellationShellConfig;
}

export function parseConstellationConfig(text: string): ConstellationConfig {
  // Header keys other than `epoch` (older files carry a `name`) are ignored.
  const { header, rows } = scanArrayTable(text, "constellation.shells");
  const epochRaw = header.epoch;

  return {
    epoch: epochRaw instanceof Date ? epochRaw : new Date(String(epochRaw)),
    shells: rows.map(shellFromRecord),
  };
}

export function parseConstellationToml(text: string): SatelliteSpec[] {
  return generateFromShells(parseConstellationConfig(text));
}

/**
 * Parse constellation.toml and generate its satellites + shell ranges in one
 * pass. `SatelliteEditor.handleUpdate` used to call `parseConstellationToml`
 * and `generateShellRanges` independently — each internally re-parsing and
 * re-generating from the same text — so the invariant "shellRanges matches
 * the satellite array in use" held only because both calls happened to
 * receive identical text, not because it was structurally guaranteed.
 */
export function buildConstellation(
  text: string,
  baseOffset: number,
): { satellites: SatelliteSpec[]; ranges: IslShellRange[] } {
  return generateFromShellsDetailed(parseConstellationConfig(text), baseOffset);
}

export function parseGroundStationsToml(text: string): GroundStation[] {
  const entries = scanArrayTable(text, "groundstations").rows;

  function parseVisibilityMode(value: unknown): VisibilityMode | undefined {
    if (
      value === "elevation_only" ||
      value === "off_nadir_only" ||
      value === "and"
    ) {
      return value;
    }
    return undefined;
  }

  return entries.map((entry) => ({
    name: String(entry.name ?? ""),
    latitudeDeg: Number(entry.latitudeDeg),
    longitudeDeg: Number(entry.longitudeDeg),
    heightKm: Number(entry.heightKm ?? 0),
    minElevationDeg: Number(entry.minElevationDeg ?? 0),
    visibilityMode: parseVisibilityMode(entry.visibilityMode),
    maxOffNadirDeg:
      entry.maxOffNadirDeg !== undefined ? Number(entry.maxOffNadirDeg) : undefined,
  }));
}

export type { PatternId };
export { parseTomlScalar as parseTomlValue, generateFromShells };
