import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LinkDutyAnalysisResult } from "../lib/linkDutyAnalysis";

type CsvCell = string | number | null;

function csvCell(value: CsvCell): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csv<K extends string>(columns: K[], rows: Record<K, CsvCell>[]): string {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map(key => csvCell(row[key])).join(","));
  return lines.join("\n") + "\n";
}

export function serializeJson(result: LinkDutyAnalysisResult, pretty = false): string {
  return JSON.stringify(result, null, pretty ? 2 : undefined) + "\n";
}

export async function writeCsvOutput(directory: string, result: LinkDutyAnalysisResult): Promise<void> {
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(join(directory, "constellation_summary.csv"), csv(
      ["endToEndDutyRatio", "endToEndSeconds", "satelliteCount", "terminalCount"],
      [result.constellationSummary],
    )),
    writeFile(join(directory, "satellite_duty.csv"), csv(
      [
        "satelliteId", "label", "serviceRatio", "feederRatio", "endToEndRatio",
        "communicationRatio", "serviceSeconds", "feederSeconds", "endToEndSeconds",
        "communicationSeconds", "communicationCycleCount", "maxCommunicationOnSeconds",
        "averageCommunicationOnSeconds", "maxCommunicationOffSeconds",
        "averageCommunicationOffSeconds", "maxSimultaneousLinks",
      ],
      result.satellites.map(({ satelliteId, label, duty }) => ({ satelliteId, label, ...duty })),
    )),
    writeFile(join(directory, "link_summary.csv"), csv(
      [
        "satelliteId", "terminalId", "linkKind", "contactCount", "totalContactSeconds",
        "dutyRatio", "maxContactSeconds", "averageContactSeconds", "maxOutageSeconds",
        "averageOutageSeconds",
      ],
      result.satellites.flatMap((item) => item.links),
    )),
    writeFile(join(directory, "contact_windows.csv"), csv(
      [
        "satelliteId", "terminalId", "linkKind", "aos", "los", "durationSeconds",
        "maxElevationDeg", "minSlantRangeKm", "maxSlantRangeKm",
        "minOneWayPropagationDelayMs", "maxOneWayPropagationDelayMs",
        "maxAbsUplinkDopplerHz", "maxAbsDownlinkDopplerHz",
      ],
      result.satellites.flatMap((item) => item.contactWindows),
    )),
    writeFile(join(directory, "link_samples.csv"), csv(
      [
        "satelliteId", "terminalId", "linkKind", "timestamp", "elevationDeg", "azimuthDeg",
        "offNadirDeg", "slantRangeKm", "rangeRateKmPerSec", "oneWayPropagationDelayMs",
        "roundTripPropagationDelayMs", "uplinkDopplerHz", "downlinkDopplerHz",
        "uplinkReceivedFrequencyHz", "downlinkReceivedFrequencyHz",
      ],
      result.samples,
    )),
  ]);
}
