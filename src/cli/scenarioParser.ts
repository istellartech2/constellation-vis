import { readFile } from "node:fs/promises";
import {
  parseConstellationToml,
  parseSatellitesToml,
} from "../lib/tomlParsers";
import type { AnalysisSatellite, LinkDutyAnalysisInput } from "../lib/linkDutyAnalysis";
import type { GroundTerminal, LinkKind } from "../lib/linkGeometry";
import type { VisibilityMode } from "../lib/groundStations";
import { unquoteTomlString } from "../lib/constellationPatterns/tomlTable";

type TomlValue = string | number | boolean;
type TomlRecord = Record<string, TomlValue>;

export interface ParsedScenario extends LinkDutyAnalysisInput {
  sourcePath: string;
}

function stripComment(value: string): string {
  let quote: string | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if ((character === '"' || character === "'") && value[index - 1] !== "\\") {
      quote = quote === character ? null : quote ?? character;
    } else if (character === "#" && quote === null) {
      return value.slice(0, index).trim();
    }
  }
  return value.trim();
}

function parseValue(raw: string): TomlValue {
  const value = stripComment(raw);
  const quoted = unquoteTomlString(value);
  if (quoted !== null) return quoted;
  if (value === "true") return true;
  if (value === "false") return false;
  const number = Number(value);
  return Number.isFinite(number) ? number : value;
}

function splitScenario(text: string) {
  const analysis: string[] = [];
  const satellites: string[][] = [];
  const groundstations: string[][] = [];
  const constellation: string[] = [];
  let section: string[] | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      switch (line) {
        case "[analysis]":
          section = analysis;
          break;
        case "[[satellites]]":
          section = [];
          satellites.push(section);
          break;
        case "[[groundstations]]":
          section = [];
          groundstations.push(section);
          break;
        case "[constellation]":
        case "[[constellation.shells]]":
          section = constellation;
          break;
        default:
          section = undefined;
      }
    }
    section?.push(raw);
  }
  return { analysis, satellites, groundstations, constellation };
}

function parseRecord(lines: string[]): TomlRecord {
  const record: TomlRecord = {};
  for (const raw of lines) {
    const match = raw.trim().match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (match) record[match[1]] = parseValue(match[2]);
  }
  return record;
}

function requiredNumber(record: TomlRecord, key: string, context: string): number {
  const value = Number(record[key]);
  if (!Number.isFinite(value)) throw new Error(`${context}.${key} must be a finite number`);
  return value;
}

function optionalPositiveNumber(record: TomlRecord, key: string, context: string): number | undefined {
  if (record[key] === undefined) return undefined;
  const value = requiredNumber(record, key, context);
  if (value <= 0) throw new Error(`${context}.${key} must be greater than zero`);
  return value;
}

function parseVisibilityMode(value: TomlValue | undefined): VisibilityMode | undefined {
  if (value === undefined) return undefined;
  if (value === "elevation_only" || value === "off_nadir_only" || value === "and") return value;
  throw new Error(`visibilityMode must be elevation_only, off_nadir_only, or and`);
}

function parseKind(value: TomlValue | undefined, context: string): LinkKind {
  if (value === "service" || value === "feeder") return value;
  throw new Error(`${context}.kind must be service or feeder`);
}

function buildTerminals(records: TomlRecord[]): GroundTerminal[] {
  const ids = new Set<string>();
  return records.map((record, index) => {
    const context = `groundstations[${index}]`;
    const id = String(record.id ?? record.name ?? `terminal-${index + 1}`);
    if (ids.has(id)) throw new Error(`Duplicate ground terminal id: ${id}`);
    ids.add(id);
    const latitudeDeg = requiredNumber(record, "latitudeDeg", context);
    const longitudeDeg = requiredNumber(record, "longitudeDeg", context);
    if (latitudeDeg < -90 || latitudeDeg > 90) throw new Error(`${context}.latitudeDeg must be -90..90`);
    if (longitudeDeg < -180 || longitudeDeg > 180) throw new Error(`${context}.longitudeDeg must be -180..180`);
    return {
      id,
      name: String(record.name ?? id),
      kind: parseKind(record.kind, context),
      latitudeDeg,
      longitudeDeg,
      heightKm: Number(record.heightKm ?? 0),
      minElevationDeg: Number(record.minElevationDeg ?? 0),
      visibilityMode: parseVisibilityMode(record.visibilityMode),
      maxOffNadirDeg: record.maxOffNadirDeg === undefined
        ? undefined
        : requiredNumber(record, "maxOffNadirDeg", context),
      uplinkFrequencyHz: optionalPositiveNumber(record, "uplinkFrequencyHz", context),
      downlinkFrequencyHz: optionalPositiveNumber(record, "downlinkFrequencyHz", context),
    };
  });
}

function satelliteLabel(spec: AnalysisSatellite["spec"], index: number): string {
  return spec.meta?.objectName ??
    (spec.type === "elements" ? `SAT-${spec.elements.satnum}` : `SAT-${index + 1}`);
}

function buildSatellites({ satellites, constellation }: ReturnType<typeof splitScenario>): AnalysisSatellite[] {
  const satelliteText = satellites.map(lines => lines.join("\n")).join("\n\n");
  const satelliteRecords = satellites.map(parseRecord);
  const base = satelliteText.trim() ? parseSatellitesToml(satelliteText) : [];
  const constellationText = constellation.join("\n");
  const generated = constellationText.includes("[[constellation.shells]]")
    ? parseConstellationToml(constellationText)
    : [];
  const ids = new Set<string>();
  return [...base, ...generated].map((spec, index) => {
    const record = index < base.length ? satelliteRecords[index] : undefined;
    const label = satelliteLabel(spec, index);
    let id = String(record?.id ?? label);
    if (ids.has(id)) id = `${id}-${index + 1}`;
    ids.add(id);
    return { id, label, spec };
  });
}

export function parseScenarioToml(text: string, sourcePath = "<memory>"): ParsedScenario {
  const sections = splitScenario(text);
  const analysis = parseRecord(sections.analysis);
  const startTime = new Date(String(analysis.startTime ?? ""));
  if (Number.isNaN(startTime.getTime())) throw new Error("analysis.startTime must be a valid UTC timestamp");
  const durationHours = Number(analysis.durationHours ?? 24);
  const stepSeconds = Number(analysis.stepSeconds ?? 10);
  const eventToleranceSeconds = Number(analysis.eventToleranceSeconds ?? 0.1);
  if (!Number.isFinite(durationHours) || durationHours <= 0) throw new Error("analysis.durationHours must be greater than zero");
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) throw new Error("analysis.stepSeconds must be greater than zero");
  if (!Number.isFinite(eventToleranceSeconds) || eventToleranceSeconds <= 0 || eventToleranceSeconds > stepSeconds) {
    throw new Error("analysis.eventToleranceSeconds must be greater than zero and no larger than stepSeconds");
  }
  const satellites = buildSatellites(sections);
  const terminals = buildTerminals(sections.groundstations.map(parseRecord));
  if (satellites.length === 0) throw new Error("At least one satellite or constellation shell is required");
  if (terminals.length === 0) throw new Error("At least one ground station is required");
  if (!terminals.some((terminal) => terminal.kind === "service")) {
    throw new Error("At least one service ground station is required");
  }
  if (!terminals.some((terminal) => terminal.kind === "feeder")) {
    throw new Error("At least one feeder ground station is required");
  }
  return {
    sourcePath,
    startTime,
    durationHours,
    stepSeconds,
    eventToleranceSeconds,
    satellites,
    terminals,
  };
}

export async function loadScenario(path: string): Promise<ParsedScenario> {
  return parseScenarioToml(await readFile(path, "utf8"), path);
}
