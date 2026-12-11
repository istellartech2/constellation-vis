import type { SatelliteMetadata, SatelliteSpec } from "./satellites";
import { FILING_METADATA_KEYS, serializeFilingMetadata } from "./filings/metadata";
import { geoElementsFromLongitude } from "./astronomy";
import {
  FORMATION_MODES,
  createDefaultFormationEntry,
  createDefaultGeoEntry,
  createDefaultManualEntry,
  type ElementsSatelliteEntry,
  type FormationMode,
  type FormationSatelliteEntry,
  type ManualSatelliteEntry,
  type SatelliteEditorConfig,
  type SatelliteEditorEntry,
} from "./satelliteEditorTypes";
import { deputyElements, relativeStateToRoe, roeToRelativeState } from "./satelliteEditorFormation";
import { LOCAL_SATNUM_MIN, nextLocalSatnum } from "./localSatnum";
import { unquoteTomlString } from "./constellationPatterns/tomlTable";
import {
  attitudeOverrideFromRecord,
  attitudeOverrideTomlLines,
  hasAttitudeOverride,
  validateAttitudeOverride,
} from "./attitude/resolve";
import type { SatelliteAttitudeOverride } from "./attitude/types";

const NEAR_CIRCULAR_ECC_MAX = 0.02;

export interface SatelliteEditorValidationError {
  field: string;
  message: string;
}

export interface SatelliteEditorValidationResult {
  isValid: boolean;
  errors: SatelliteEditorValidationError[];
}

type TomlRecord = Record<string, string | number | boolean | Date>;

function parseValue(raw: string): string | number | boolean | Date {
  const s = raw.trim();
  if (!s) return s;
  const quoted = unquoteTomlString(s);
  if (quoted !== null) return quoted;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.test(s)) {
    return new Date(s.replace(/['"]/g, ""));
  }
  const n = Number(s);
  if (!Number.isNaN(n)) return n;
  return s;
}

function parseArrayTable(text: string, marker: string): TomlRecord[] {
  const lines = text.split(/\r?\n/);
  const result: TomlRecord[] = [];
  let current: TomlRecord | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line === `[[${marker}]]`) {
      if (current) result.push(current);
      current = {};
      continue;
    }
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!match) continue;
    const key = match[1];
    const value = parseValue(match[2]);
    if (!current) current = { [key]: value };
    else current[key] = value;
  }
  if (current) result.push(current);
  return result;
}

function formatTomlDate(date: Date): string {
  return JSON.stringify(date.toISOString().replace(/\.\d{3}Z$/, "Z"));
}

function formatNumber(value: number, decimals: number = 6): string {
  if (!Number.isFinite(value)) return "0";
  return value.toFixed(decimals).replace(/\.?0+$/, "") || "0";
}

function orbitalMetaFromEntry(entry: TomlRecord): SatelliteMetadata | undefined {
  const meta: SatelliteMetadata = {};
  if (entry.name !== undefined) meta.objectName = String(entry.name);
  if (entry.objectName !== undefined) meta.objectName = String(entry.objectName);
  if (entry.objectId !== undefined) meta.objectId = String(entry.objectId);
  if (entry.noradCatId !== undefined) meta.noradCatId = Number(entry.noradCatId);
  if (entry.dataStatus === "filing") {
    meta.dataStatus = "filing";
    for (const key of FILING_METADATA_KEYS) {
      if (key !== "dataStatus" && typeof entry[key] === "string") meta[key] = entry[key];
    }
  }
  return meta.objectName || meta.objectId || meta.noradCatId !== undefined || meta.dataStatus ? meta : undefined;
}

function cloneMeta(meta?: SatelliteMetadata): SatelliteMetadata | undefined {
  if (!meta) return undefined;
  return {
    objectName: meta.objectName,
    objectId: meta.objectId,
    noradCatId: meta.noradCatId,
    ...(meta.dataStatus === "filing" ? Object.fromEntries(FILING_METADATA_KEYS.map(key => [key, meta[key]])) : {}),
  };
}

/** Spec fields for an entry's attitude override; empty (no keys) without one. */
function attitudeFields(attitude: SatelliteAttitudeOverride | undefined): Pick<SatelliteSpec, "attitude" | "attitudeSource"> {
  return hasAttitudeOverride(attitude) ? { attitude, attitudeSource: "satellite" } : {};
}

/** `{ attitude }` for a parsed entry, or nothing (the key stays absent). */
function entryAttitude(entry: TomlRecord): { attitude?: SatelliteAttitudeOverride } {
  const attitude = attitudeOverrideFromRecord(entry);
  return attitude ? { attitude } : {};
}

function modeLabel(mode: FormationMode): string {
  switch (mode) {
    case "alongTrack": return "Along-track";
    case "nmc": return "NMC";
    case "crossTrackPendulum": return "Cross-track Pendulum";
    case "helix": return "Helix";
    case "gco": return "GCO";
    case "custom":
    default: return "Custom";
  }
}

function serializeCommonFormation(lines: string[], entry: FormationSatelliteEntry) {
  lines.push('type = "formation"');
  lines.push(`name = ${JSON.stringify(entry.name)}`);
  lines.push(`chiefSatnum = ${entry.chiefSatnum}`);
  if (entry.epoch) lines.push(`epoch = ${formatTomlDate(entry.epoch)}`);
  lines.push(`formationMode = ${JSON.stringify(entry.formationMode)}`);
  lines.push(...attitudeOverrideTomlLines(entry.attitude));
}

function parseFormation(entry: TomlRecord): FormationSatelliteEntry {
  const mode = String(entry.formationMode ?? "");
  if (!mode) {
    throw new Error("旧形式の formation は未対応です。新しい編隊モードで作り直してください。");
  }
  const preset = FORMATION_MODES.find((item) => item.mode === mode);
  if (!preset) throw new Error(`未知の formationMode です: ${mode}`);

  const defaults = createDefaultFormationEntry(preset.mode);
  const common = {
    name: String(entry.name ?? defaults.name),
    chiefSatnum: Number(entry.chiefSatnum ?? defaults.chiefSatnum),
    epoch: entry.epoch instanceof Date ? entry.epoch : entry.epoch ? new Date(String(entry.epoch)) : undefined,
    ...entryAttitude(entry),
  };
  switch (defaults.formationMode) {
    case "custom":
      return {
        ...defaults,
        ...common,
        deputyCount: Number(entry.deputyCount ?? defaults.deputyCount),
        relativeModel: String(entry.relativeModel ?? defaults.relativeModel) as typeof defaults.relativeModel,
        roe: {
          deltaAkm: Number(entry.deltaAkm ?? defaults.roe.deltaAkm),
          deltaLambdaDeg: Number(entry.deltaLambdaDeg ?? defaults.roe.deltaLambdaDeg),
          deltaEx: Number(entry.deltaEx ?? defaults.roe.deltaEx),
          deltaEy: Number(entry.deltaEy ?? defaults.roe.deltaEy),
          deltaIxDeg: Number(entry.deltaIxDeg ?? defaults.roe.deltaIxDeg),
          deltaIyDeg: Number(entry.deltaIyDeg ?? defaults.roe.deltaIyDeg),
        },
        relativeState: {
          radialKm: Number(entry.radialKm ?? defaults.relativeState.radialKm),
          alongTrackKm: Number(entry.alongTrackKm ?? defaults.relativeState.alongTrackKm),
          crossTrackKm: Number(entry.crossTrackKm ?? defaults.relativeState.crossTrackKm),
          phaseOffsetDeg: Number(entry.phaseOffsetDeg ?? defaults.relativeState.phaseOffsetDeg),
        },
      };
    case "alongTrack":
      return {
        ...defaults,
        ...common,
        deputyCount: Number(entry.deputyCount ?? defaults.deputyCount),
        spacingKm: Number(entry.spacingKm ?? defaults.spacingKm),
        direction: String(entry.direction ?? defaults.direction) as typeof defaults.direction,
      };
    case "nmc":
      return {
        ...defaults,
        ...common,
        sizeKm: Number(entry.sizeKm ?? defaults.sizeKm),
        orientationDeg: Number(entry.orientationDeg ?? defaults.orientationDeg),
        equidistant: Boolean(entry.equidistant ?? defaults.equidistant),
        crossTrackSign: String(entry.crossTrackSign ?? defaults.crossTrackSign) as typeof defaults.crossTrackSign,
        crossTrackOffsetKm: Number(entry.crossTrackOffsetKm ?? defaults.crossTrackOffsetKm),
        phaseOffsetDeg: Number(entry.phaseOffsetDeg ?? defaults.phaseOffsetDeg),
      };
    case "crossTrackPendulum":
      return {
        ...defaults,
        ...common,
        amplitudeKm: Number(entry.amplitudeKm ?? defaults.amplitudeKm),
        phaseOffsetDeg: Number(entry.phaseOffsetDeg ?? defaults.phaseOffsetDeg),
        side: String(entry.side ?? defaults.side) as typeof defaults.side,
      };
    case "helix":
      return {
        ...defaults,
        ...common,
        deputyCount: Number(entry.deputyCount ?? defaults.deputyCount),
        radiusKm: Number(entry.radiusKm ?? defaults.radiusKm),
        pitchKm: Number(entry.pitchKm ?? defaults.pitchKm),
        turnDirection: String(entry.turnDirection ?? defaults.turnDirection) as typeof defaults.turnDirection,
        phaseOffsetDeg: Number(entry.phaseOffsetDeg ?? defaults.phaseOffsetDeg),
      };
    case "gco":
      return {
        ...defaults,
        ...common,
        deputyCount: Number(entry.deputyCount ?? defaults.deputyCount),
        radiusKm: Number(entry.radiusKm ?? defaults.radiusKm),
        phaseOffsetDeg: Number(entry.phaseOffsetDeg ?? defaults.phaseOffsetDeg),
        rotationDirection: String(entry.rotationDirection ?? defaults.rotationDirection) as typeof defaults.rotationDirection,
      };
  }
}

export function getFormationModeDescription(mode: FormationMode): string {
  switch (mode) {
    case "alongTrack":
      return "chief を中心に進行方向へ列をなす編隊です。";
    case "nmc":
      return "自然相対運動で 2:1 の面内楕円を描く circumnavigation 編隊です。";
    case "crossTrackPendulum":
      return "面外方向を主体に振り子のように相対運動する編隊です。";
    case "helix":
      return "chief 周囲を位相分散し、進行方向にピッチを持つ螺旋編隊です。";
    case "gco":
      return "GCO / record-disk orbit は chief からの距離をほぼ一定に保ちつつ、z = √3 x を満たす 3次元の円運動編隊です。";
    case "custom":
    default:
      return "ROE または距離ベースで自由に相対軌道を指定します。";
  }
}

export function getEntryDisplayName(entry: SatelliteEditorEntry, index: number): string {
  if (entry.kind === "manual") {
    const label = entry.meta?.objectName || entry.name;
    if (label) return label;
    if (entry.type === "geo" && entry.geo) {
      const lon = entry.geo.longitudeDeg;
      return `GEO ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`;
    }
    if (entry.type === "elements" && entry.elements) return `Satellite ${entry.elements.satnum}`;
    return `TLE ${index + 1}`;
  }
  return entry.name || `${modeLabel(entry.formationMode)} ${index + 1}`;
}

function parseSatelliteEntry(entry: TomlRecord): SatelliteEditorEntry {
  const type = String(entry.type ?? "elements");
  if (type === "formation") return parseFormation(entry);
  if (type !== "tle" && type !== "geo" && type !== "elements") return createDefaultManualEntry();

  const manual: ManualSatelliteEntry = {
    id: crypto.randomUUID(),
    kind: "manual",
    type,
    name: entry.name !== undefined ? String(entry.name) : undefined,
    meta: orbitalMetaFromEntry(entry),
    ...entryAttitude(entry),
  };
  if (type === "tle") {
    manual.tle = { line1: String(entry.line1 ?? ""), line2: String(entry.line2 ?? "") };
    return manual;
  }
  const satnum = Number(entry.satnum ?? LOCAL_SATNUM_MIN);
  const epoch = entry.epoch instanceof Date ? entry.epoch : entry.epoch === undefined ? new Date() : new Date(String(entry.epoch));
  const inclinationDeg = Number(entry.inclinationDeg ?? 0);
  if (type === "geo") {
    manual.geo = { satnum, epoch, longitudeDeg: Number(entry.longitudeDeg ?? 0), inclinationDeg };
  } else {
    manual.elements = {
      satnum,
      epoch,
      semiMajorAxisKm: Number(entry.semiMajorAxisKm ?? 7000),
      eccentricity: Number(entry.eccentricity ?? 0),
      inclinationDeg,
      raanDeg: Number(entry.raanDeg ?? 0),
      argPerigeeDeg: Number(entry.argPerigeeDeg ?? 0),
      meanAnomalyDeg: Number(entry.meanAnomalyDeg ?? 0),
    };
  }
  return manual;
}

export function parseSatelliteEditorConfig(text: string): SatelliteEditorConfig {
  return { entries: parseArrayTable(text, "satellites").map(parseSatelliteEntry) };
}

function serializeManual(lines: string[], entry: ManualSatelliteEntry) {
  lines.push(...serializeFilingMetadata(entry.meta));
  lines.push(`type = ${JSON.stringify(entry.type)}`);
  if (entry.name) lines.push(`name = ${JSON.stringify(entry.name)}`);
  if (entry.meta?.objectId) lines.push(`objectId = ${JSON.stringify(entry.meta.objectId)}`);
  if (entry.meta?.noradCatId !== undefined) lines.push(`noradCatId = ${entry.meta.noradCatId}`);
  if (entry.type === "tle") {
    lines.push(`line1 = ${JSON.stringify(entry.tle?.line1 ?? "")}`);
    lines.push(`line2 = ${JSON.stringify(entry.tle?.line2 ?? "")}`);
  } else if (entry.type === "geo") {
    const geo = entry.geo ?? createDefaultGeoEntry().geo;
    lines.push(`satnum = ${geo.satnum}`);
    lines.push(`epoch = ${formatTomlDate(geo.epoch)}`);
    lines.push(`longitudeDeg = ${formatNumber(geo.longitudeDeg, 4)}`);
    lines.push(`inclinationDeg = ${formatNumber(geo.inclinationDeg, 4)}`);
  } else {
    const elements = entry.elements ?? createDefaultManualEntry().elements;
    lines.push(`satnum = ${elements.satnum}`);
    lines.push(`epoch = ${formatTomlDate(elements.epoch)}`);
    lines.push(`semiMajorAxisKm = ${formatNumber(elements.semiMajorAxisKm, 3)}`);
    lines.push(`eccentricity = ${formatNumber(elements.eccentricity, 6)}`);
    lines.push(`inclinationDeg = ${formatNumber(elements.inclinationDeg, 4)}`);
    lines.push(`raanDeg = ${formatNumber(elements.raanDeg, 4)}`);
    lines.push(`argPerigeeDeg = ${formatNumber(elements.argPerigeeDeg, 4)}`);
    lines.push(`meanAnomalyDeg = ${formatNumber(elements.meanAnomalyDeg, 4)}`);
  }
  lines.push(...attitudeOverrideTomlLines(entry.attitude));
}

export function serializeSatelliteEditorConfig(config: SatelliteEditorConfig): string {
  const lines: string[] = [];
  for (const entry of config.entries) {
    lines.push("[[satellites]]");
    if (entry.kind === "manual") {
      serializeManual(lines, entry);
    } else {
      serializeCommonFormation(lines, entry);
      switch (entry.formationMode) {
        case "custom":
          lines.push(`deputyCount = ${entry.deputyCount}`);
          lines.push(`relativeModel = ${JSON.stringify(entry.relativeModel)}`);
          lines.push(`deltaAkm = ${formatNumber(entry.roe.deltaAkm, 6)}`);
          lines.push(`deltaLambdaDeg = ${formatNumber(entry.roe.deltaLambdaDeg, 6)}`);
          lines.push(`deltaEx = ${formatNumber(entry.roe.deltaEx, 8)}`);
          lines.push(`deltaEy = ${formatNumber(entry.roe.deltaEy, 8)}`);
          lines.push(`deltaIxDeg = ${formatNumber(entry.roe.deltaIxDeg, 6)}`);
          lines.push(`deltaIyDeg = ${formatNumber(entry.roe.deltaIyDeg, 6)}`);
          lines.push(`radialKm = ${formatNumber(entry.relativeState.radialKm, 6)}`);
          lines.push(`alongTrackKm = ${formatNumber(entry.relativeState.alongTrackKm, 6)}`);
          lines.push(`crossTrackKm = ${formatNumber(entry.relativeState.crossTrackKm, 6)}`);
          lines.push(`phaseOffsetDeg = ${formatNumber(entry.relativeState.phaseOffsetDeg, 6)}`);
          break;
        case "alongTrack":
          lines.push(`deputyCount = ${entry.deputyCount}`);
          lines.push(`spacingKm = ${formatNumber(entry.spacingKm, 3)}`);
          lines.push(`arrangement = ${JSON.stringify(entry.arrangement)}`);
          lines.push(`direction = ${JSON.stringify(entry.direction)}`);
          break;
        case "nmc":
          lines.push(`sizeKm = ${formatNumber(entry.sizeKm, 3)}`);
          lines.push(`orientationDeg = ${formatNumber(entry.orientationDeg, 3)}`);
          lines.push(`equidistant = ${entry.equidistant}`);
          lines.push(`crossTrackSign = ${JSON.stringify(entry.crossTrackSign)}`);
          lines.push(`crossTrackOffsetKm = ${formatNumber(entry.crossTrackOffsetKm, 3)}`);
          lines.push(`phaseOffsetDeg = ${formatNumber(entry.phaseOffsetDeg, 3)}`);
          break;
        case "crossTrackPendulum":
          lines.push(`amplitudeKm = ${formatNumber(entry.amplitudeKm, 3)}`);
          lines.push(`phaseOffsetDeg = ${formatNumber(entry.phaseOffsetDeg, 3)}`);
          lines.push(`side = ${JSON.stringify(entry.side)}`);
          break;
        case "helix":
          lines.push(`deputyCount = ${entry.deputyCount}`);
          lines.push(`radiusKm = ${formatNumber(entry.radiusKm, 3)}`);
          lines.push(`pitchKm = ${formatNumber(entry.pitchKm, 3)}`);
          lines.push(`turnDirection = ${JSON.stringify(entry.turnDirection)}`);
          lines.push(`phaseOffsetDeg = ${formatNumber(entry.phaseOffsetDeg, 3)}`);
          break;
        case "gco":
          lines.push(`deputyCount = ${entry.deputyCount}`);
          lines.push(`radiusKm = ${formatNumber(entry.radiusKm, 3)}`);
          lines.push(`phaseOffsetDeg = ${formatNumber(entry.phaseOffsetDeg, 3)}`);
          lines.push(`rotationDirection = ${JSON.stringify(entry.rotationDirection)}`);
          break;
      }
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

export function validateSatelliteEditorConfig(config: SatelliteEditorConfig): SatelliteEditorValidationResult {
  const errors: SatelliteEditorValidationError[] = [];
  const manualElements = chiefsBySatnum(config);
  const usedSatnums = new Set<number>();

  config.entries.forEach((entry, index) => {
    errors.push(...validateAttitudeOverride(entry.attitude, `entry.${index}.`));
    if (entry.kind === "manual") {
      if (entry.type === "tle") {
        if (!entry.tle?.line1 || !entry.tle?.line2) errors.push({ field: `entry.${index}.tle`, message: "TLE 2行が必要です" });
      } else if (entry.type === "geo") {
        const geo = entry.geo;
        if (!geo) {
          errors.push({ field: `entry.${index}.geo`, message: "静止軌道の入力が必要です" });
          return;
        }
        if (usedSatnums.has(geo.satnum)) errors.push({ field: `entry.${index}.geo.satnum`, message: "satnum が重複しています" });
        usedSatnums.add(geo.satnum);
        if (!(geo.epoch instanceof Date) || Number.isNaN(geo.epoch.getTime())) errors.push({ field: `entry.${index}.geo.epoch`, message: "epoch が不正です" });
        if (!Number.isFinite(geo.longitudeDeg) || geo.longitudeDeg < -180 || geo.longitudeDeg > 360) errors.push({ field: `entry.${index}.geo.longitudeDeg`, message: "経度は -180〜360 の範囲で入力してください" });
        if (!Number.isFinite(geo.inclinationDeg) || geo.inclinationDeg < 0 || geo.inclinationDeg > 90) errors.push({ field: `entry.${index}.geo.inclinationDeg`, message: "傾斜角は 0〜90 度で入力してください" });
      } else {
        const el = entry.elements;
        if (!el) {
          errors.push({ field: `entry.${index}.elements`, message: "軌道要素が必要です" });
          return;
        }
        if (usedSatnums.has(el.satnum)) errors.push({ field: `entry.${index}.elements.satnum`, message: "satnum が重複しています" });
        usedSatnums.add(el.satnum);
        if (!(el.epoch instanceof Date) || Number.isNaN(el.epoch.getTime())) errors.push({ field: `entry.${index}.elements.epoch`, message: "epoch が不正です" });
        if (!Number.isFinite(el.semiMajorAxisKm) || el.semiMajorAxisKm <= 0) errors.push({ field: `entry.${index}.elements.semiMajorAxisKm`, message: "semiMajorAxisKm は正の値が必要です" });
        if (!Number.isFinite(el.eccentricity) || el.eccentricity < 0 || el.eccentricity >= 1) errors.push({ field: `entry.${index}.elements.eccentricity`, message: "離心率は 0 以上 1 未満が必要です" });
      }
      return;
    }

    if (!entry.name.trim()) errors.push({ field: `entry.${index}.name`, message: "編隊名は必須です" });
    const chief = manualElements.get(entry.chiefSatnum);
    if (!chief) errors.push({ field: `entry.${index}.chiefSatnum`, message: "chiefSatnum に対応する単独衛星がありません" });
    else if (chief.elements.eccentricity > NEAR_CIRCULAR_ECC_MAX) errors.push({ field: `entry.${index}.chiefSatnum`, message: "chief は near-circular 前提のため離心率 0.02 以下が必要です" });

    switch (entry.formationMode) {
      case "custom":
        if (entry.deputyCount < 1 || !Number.isInteger(entry.deputyCount)) errors.push({ field: `entry.${index}.deputyCount`, message: "deputyCount は 1 以上の整数が必要です" });
        break;
      case "alongTrack":
      case "helix":
      case "gco":
        if (entry.deputyCount < 2 || !Number.isInteger(entry.deputyCount)) errors.push({ field: `entry.${index}.deputyCount`, message: "この編隊は 2 機以上の deputy が必要です" });
        break;
      case "nmc":
      case "crossTrackPendulum":
        break;
    }
  });
  return { isValid: errors.length === 0, errors };
}

/** Catalog numbers held by manual entries (elements, GEO, TLE and their `noradCatId`). */
export function manualSatnums(config: SatelliteEditorConfig): Set<number> {
  const used = new Set<number>();
  for (const entry of config.entries) {
    if (entry.kind !== "manual") continue;
    if (entry.type === "elements" && entry.elements) used.add(entry.elements.satnum);
    else if (entry.type === "geo" && entry.geo) used.add(entry.geo.satnum);
    else if (entry.type === "tle" && entry.tle) used.add(Number(entry.tle.line1.slice(2, 7)));
    if (entry.meta?.noradCatId !== undefined) used.add(entry.meta.noradCatId);
  }
  return used;
}

export function expandSatelliteEditorConfig(config: SatelliteEditorConfig): SatelliteSpec[] {
  const output: SatelliteSpec[] = [];
  const manualChiefs = chiefsBySatnum(config);
  let nextSatnum = LOCAL_SATNUM_MIN;
  // Deputies take free local numbers so they never shadow a catalog object
  // stored next to them (see localSatnum.ts).
  const usedSatnums = manualSatnums(config);

  for (const entry of config.entries) {
    if (entry.kind === "manual") {
      const attitude = attitudeFields(entry.attitude);
      if (entry.type === "tle" && entry.tle) output.push({ type: "tle", lines: [entry.tle.line1, entry.tle.line2], meta: cloneMeta(entry.meta), ...attitude });
      else if (entry.type === "geo" && entry.geo) output.push({ type: "elements", elements: geoElementsFromLongitude(entry.geo), meta: cloneMeta(entry.meta), ...attitude });
      else if (entry.type === "elements" && entry.elements) output.push({ type: "elements", elements: entry.elements, meta: cloneMeta(entry.meta), ...attitude });
      continue;
    }
    const chief = manualChiefs.get(entry.chiefSatnum);
    if (!chief) continue;
    const name = entry.name || chief.meta?.objectName || chief.name || `Chief ${chief.elements.satnum}`;
    const count = "deputyCount" in entry ? entry.deputyCount : 1;
    for (let deputyIndex = 0; deputyIndex < count; deputyIndex += 1) {
      const satnum = nextLocalSatnum(usedSatnums, nextSatnum);
      nextSatnum = satnum + 1;
      output.push({
        type: "elements",
        elements: deputyElements(chief.elements, entry, deputyIndex, satnum),
        meta: { objectName: `${name}-${deputyIndex + 1}`, noradCatId: satnum },
        ...attitudeFields(entry.attitude),
      });
    }
  }
  return output;
}

export function syncFormationRepresentations(config: SatelliteEditorConfig): SatelliteEditorConfig {
  const chiefs = chiefsBySatnum(config);
  return {
    entries: config.entries.map((entry) => {
      if (entry.kind !== "formation" || entry.formationMode !== "custom") return entry;
      const chief = chiefs.get(entry.chiefSatnum)?.elements;
      if (!chief) return entry;
      if (entry.relativeModel === "roe") {
        return { ...entry, relativeState: roeToRelativeState(chief, entry.roe) };
      }
      return { ...entry, roe: relativeStateToRoe(chief, entry.relativeState) };
    }),
  };
}

function isChief(entry: SatelliteEditorEntry): entry is ElementsSatelliteEntry {
  return entry.kind === "manual" && entry.type === "elements" && !!entry.elements;
}

export function getChiefOptions(config: SatelliteEditorConfig): ElementsSatelliteEntry[] {
  return config.entries.filter(isChief);
}

function chiefsBySatnum(config: SatelliteEditorConfig): Map<number, ElementsSatelliteEntry> {
  const chiefs = new Map<number, ElementsSatelliteEntry>();
  for (const entry of config.entries) {
    if (isChief(entry)) chiefs.set(entry.elements.satnum, entry);
  }
  return chiefs;
}
