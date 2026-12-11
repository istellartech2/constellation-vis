import type { SolarPowerAnalysisResult, SolarPowerSample, SolarSweepParameter } from "../../../lib/solarPowerAnalysis";
import type { Kpi } from "../AnalysisLayout";
import { designVerdict } from "./designVerdict";
import type { ChartTheme } from "./chartTheme";
import {
  bandMarkArea,
  barSeries,
  baseOption,
  categoryAxis,
  formatNumber,
  gridBase,
  legendBase,
  lineSeries,
  thresholdMarkLine,
  timeAxis,
  tooltipBase,
  valueAxis,
  valueXAxis,
} from "./chartBase";

export const SWEEP_LABELS: Record<SolarSweepParameter, string> = {
  solarArrayPowerBOL_W: "BOL太陽電池出力 [W]",
  batteryCapacityWh: "バッテリ容量 [Wh]",
  baseLoadW: "ベース負荷 [W]",
  payloadLoadW: "ペイロード負荷 [W]",
  missionYears: "運用年数 [年]",
};

interface TooltipParam {
  dataIndex: number;
  seriesName?: string;
  marker?: string;
  value?: unknown;
}

/** Signed value with a real minus sign, e.g. "+12.3" / "−923.0". */
function formatSigned(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  const magnitude = formatNumber(Math.abs(value), digits);
  if (value > 0) return `+${magnitude}`;
  if (value < 0) return `−${magnitude}`;
  return magnitude;
}

/** One sentence explaining the verdict, mirroring the lib's status criteria. */
export function verdictDetail(result: SolarPowerAnalysisResult): string {
  const kpi = result.currentDay;
  const minSoc = result.analysisInput.minSocPercent;
  let detail: string;
  if (kpi.designStatus === "critical") {
    detail = `最小SOC ${formatNumber(kpi.minSocPercent)} % ≤ 下限 ${formatNumber(minSoc, 0)} %`;
  } else if (kpi.designStatus === "warning") {
    detail = `正味収支 ${formatSigned(kpi.dailyNetWh)} Wh/day（発電が消費を下回る）`;
  } else {
    detail = `最小SOC ${formatNumber(kpi.minSocPercent)} %（下限 ${formatNumber(minSoc, 0)} %）・正味収支 ${formatSigned(kpi.dailyNetWh)} Wh/day`;
  }
  const worst = result.worstRepresentativeDay;
  if (worst.kpi.designStatus !== "nominal" && worst.kpi.designStatus !== kpi.designStatus) {
    detail += ` ／ 最悪代表日 ${worst.label}: ${designVerdict[worst.kpi.designStatus].label}`;
  }
  return detail;
}

/** Eclipse intervals [start, end] in epoch ms from consecutive !inSunlight samples. */
function eclipseBands(samples: SolarPowerSample[]): Array<[number, number]> {
  const bands: Array<[number, number]> = [];
  let start: number | null = null;
  for (const sample of samples) {
    if (!sample.inSunlight && start === null) {
      start = sample.timestamp;
    } else if (sample.inSunlight && start !== null) {
      bands.push([start, sample.timestamp]);
      start = null;
    }
  }
  const last = samples.at(-1);
  if (start !== null && last) bands.push([start, last.timestamp]);
  return bands;
}

function sampleHeader(sample: SolarPowerSample | undefined): string {
  if (!sample) return "";
  return `${sample.timeLabel.slice(0, 5)} UTC・${sample.inSunlight ? "日照" : "日陰"}`;
}

export function createSocOption(result: SolarPowerAnalysisResult, t: ChartTheme) {
  const samples = result.daySamples;
  const minSoc = result.analysisInput.minSocPercent;
  return {
    ...baseOption(t),
    grid: gridBase({ top: 32, bottom: 8 }),
    tooltip: {
      ...tooltipBase(t),
      formatter: (params: TooltipParam[]) => {
        const first = params[0];
        const sample = first ? samples[first.dataIndex] : undefined;
        if (!sample) return "";
        return `${sampleHeader(sample)}<br/>SOC: <b>${formatNumber(sample.socPercent)} %</b>`;
      },
    },
    xAxis: timeAxis(t, {
      min: samples[0]?.timestamp,
      max: samples.at(-1)?.timestamp,
    }),
    yAxis: valueAxis(t, { name: "SOC [%]", min: 0, max: 100, interval: 25 }),
    // A piecewise visualMap on a time-axis line crashes ECharts' gradient
    // builder, so the below-limit stretches are a second, red overlay series.
    series: [
      lineSeries(t.series[0], {
        name: "SOC",
        data: samples.map((sample) => [sample.timestamp, sample.socPercent]),
        markLine: thresholdMarkLine(t, minSoc, `下限 ${formatNumber(minSoc, 0)} %`),
        markArea: bandMarkArea(t, eclipseBands(samples)),
      }),
      lineSeries(t.danger, {
        name: "下限以下",
        silent: true,
        tooltip: { show: false },
        data: samples.map((sample) => [sample.timestamp, sample.socPercent <= minSoc ? sample.socPercent : null]),
      }),
    ],
  };
}

export function createPowerOption(result: SolarPowerAnalysisResult, t: ChartTheme) {
  const samples = result.orbitSamples;
  const toSeries = (pick: (sample: SolarPowerSample) => number) =>
    samples.map((sample) => [sample.timestamp, pick(sample)]);
  return {
    ...baseOption(t),
    grid: gridBase({ top: 32, bottom: 32 }),
    legend: legendBase(t),
    tooltip: {
      ...tooltipBase(t),
      formatter: (params: TooltipParam[]) => {
        const first = params[0];
        const sample = first ? samples[first.dataIndex] : undefined;
        if (!sample) return "";
        const lines = params.map((param) => {
          const value = Array.isArray(param.value) ? Number(param.value[1]) : Number.NaN;
          return `${param.marker ?? ""}${param.seriesName}: ${formatNumber(value)} W`;
        });
        return [sampleHeader(sample), ...lines].join("<br/>");
      },
    },
    xAxis: timeAxis(t, {
      min: samples[0]?.timestamp,
      max: samples.at(-1)?.timestamp,
      axisLine: { onZero: false, lineStyle: { color: t.lineStrong } },
    }),
    yAxis: valueAxis(t, { name: "電力 [W]" }),
    series: [
      lineSeries(t.series[0], {
        name: "発電電力",
        data: toSeries((sample) => sample.generationW),
        markArea: bandMarkArea(t, eclipseBands(samples)),
      }),
      lineSeries(t.series[1], {
        name: "消費電力",
        data: toSeries((sample) => sample.loadW),
      }),
      lineSeries(t.series[2], {
        name: "正味電力",
        data: toSeries((sample) => sample.netPowerW),
        markLine: zeroMarkLine(t),
      }),
    ],
  };
}

/** Unlabelled zero baseline for charts whose values can go negative. */
function zeroMarkLine(t: ChartTheme) {
  return {
    symbol: "none",
    silent: true,
    label: { show: false },
    lineStyle: { color: t.fgSubtle, type: "solid", width: 1 },
    data: [{ yAxis: 0 }],
  };
}

/** Bars coloured per datum (threshold / sign) without losing the bar defaults. */
function coloredBars(values: number[], colorOf: (value: number) => string) {
  return values.map((value) => ({ value, itemStyle: { color: colorOf(value) } }));
}

export function createRepresentativeMinSocOption(result: SolarPowerAnalysisResult, t: ChartTheme) {
  const minSoc = result.analysisInput.minSocPercent;
  const days = result.representativeDays;
  return {
    ...baseOption(t),
    grid: gridBase({ top: 32 }),
    tooltip: {
      ...tooltipBase(t),
      axisPointer: { type: "shadow" },
      formatter: (params: TooltipParam[]) => {
        const day = params[0] ? days[params[0].dataIndex] : undefined;
        if (!day) return "";
        return `${day.label}<br/>最小SOC: <b>${formatNumber(day.kpi.minSocPercent)} %</b>（${designVerdict[day.kpi.designStatus].label}）`;
      },
    },
    xAxis: categoryAxis(t, days.map((day) => day.label)),
    yAxis: valueAxis(t, { name: "最小SOC [%]", min: 0, max: 100, interval: 25 }),
    series: [
      barSeries(t.series[0], {
        name: "最小SOC",
        data: coloredBars(
          days.map((day) => day.kpi.minSocPercent),
          (value) => (value <= minSoc ? t.danger : t.series[0]),
        ),
        markLine: thresholdMarkLine(t, minSoc, `下限 ${formatNumber(minSoc, 0)} %`),
      }),
    ],
  };
}

export function createRepresentativeNetOption(result: SolarPowerAnalysisResult, t: ChartTheme) {
  const days = result.representativeDays;
  return {
    ...baseOption(t),
    grid: gridBase({ top: 32 }),
    tooltip: {
      ...tooltipBase(t),
      axisPointer: { type: "shadow" },
      formatter: (params: TooltipParam[]) => {
        const day = params[0] ? days[params[0].dataIndex] : undefined;
        if (!day) return "";
        return `${day.label}<br/>正味収支: <b>${formatSigned(day.kpi.dailyNetWh)} Wh/day</b>`;
      },
    },
    xAxis: categoryAxis(t, days.map((day) => day.label), {
      axisLine: { onZero: false, lineStyle: { color: t.lineStrong } },
    }),
    yAxis: valueAxis(t, { name: "正味収支 [Wh/day]" }),
    series: [
      barSeries(t.series[0], {
        name: "正味収支",
        data: coloredBars(
          days.map((day) => day.kpi.dailyNetWh),
          (value) => (value < 0 ? t.danger : t.success),
        ),
        markLine: zeroMarkLine(t),
      }),
    ],
  };
}

function sweepDesignValue(result: SolarPowerAnalysisResult): number | null {
  const input = result.analysisInput;
  const value = input[input.sweepParameter];
  const lo = Math.min(input.sweepStart, input.sweepEnd);
  const hi = Math.max(input.sweepStart, input.sweepEnd);
  return Number.isFinite(value) && value >= lo && value <= hi ? value : null;
}

export function createSweepOption(
  result: SolarPowerAnalysisResult,
  t: ChartTheme,
  metric: "minSoc" | "net",
) {
  const input = result.analysisInput;
  const xName = SWEEP_LABELS[input.sweepParameter];
  const designValue = sweepDesignValue(result);
  const isSoc = metric === "minSoc";
  const unit = isSoc ? "%" : "Wh/day";
  const markLineData: Array<Record<string, unknown>> = [];
  if (designValue !== null) {
    markLineData.push({
      xAxis: designValue,
      lineStyle: { color: t.fgMuted, type: "dashed", width: 1 },
      label: { formatter: "現設計", position: "insideEndTop", color: t.fgMuted, fontSize: 11 },
    });
  }
  if (isSoc) {
    markLineData.push({
      yAxis: input.minSocPercent,
      lineStyle: { color: t.danger, type: "solid", width: 1 },
      label: { formatter: `下限 ${formatNumber(input.minSocPercent, 0)} %`, position: "insideEndTop", color: t.danger, fontSize: 11 },
    });
  } else {
    markLineData.push({
      yAxis: 0,
      lineStyle: { color: t.fgSubtle, type: "solid", width: 1 },
      label: { show: false },
    });
  }
  return {
    ...baseOption(t),
    grid: gridBase({ top: 32, bottom: 28 }),
    tooltip: {
      ...tooltipBase(t),
      formatter: (params: TooltipParam[]) => {
        const point = params[0] ? result.sweep[params[0].dataIndex] : undefined;
        if (!point) return "";
        const value = isSoc ? formatNumber(point.minSocPercent) : formatSigned(point.dailyNetWh);
        return `${xName}: ${formatNumber(point.inputValue)}<br/>${isSoc ? "最小SOC" : "正味収支"}: <b>${value} ${unit}</b>`;
      },
    },
    xAxis: valueXAxis(t, { name: xName, scale: true }),
    yAxis: isSoc
      ? valueAxis(t, { name: "最小SOC [%]", min: 0, max: 100, interval: 25 })
      : valueAxis(t, { name: "正味収支 [Wh/day]" }),
    series: [
      lineSeries(isSoc ? t.series[0] : t.series[2], {
        name: isSoc ? "最小SOC" : "正味収支",
        showSymbol: true,
        symbolSize: 5,
        data: result.sweep.map((point) => [point.inputValue, isSoc ? point.minSocPercent : point.dailyNetWh]),
        markLine: { symbol: "none", silent: true, data: markLineData },
      }),
    ],
  };
}

export function createSummaryHtml(result: SolarPowerAnalysisResult): string {
  const kpi = result.currentDay;
  const rows = [
    ["判定", `${designVerdict[kpi.designStatus].label}（${verdictDetail(result)}）`],
    ["衛星", result.satelliteLabel],
    ["最小SOC", `${formatNumber(kpi.minSocPercent)} %（下限 ${formatNumber(result.analysisInput.minSocPercent, 0)} %）`],
    ["正味収支", `${formatSigned(kpi.dailyNetWh)} Wh/day`],
    ["日陰時間/周回", `${formatNumber(kpi.eclipseMinutesPerOrbit)} min`],
    ["日照率", `${formatNumber(kpi.sunlightRatio * 100)} %`],
    ["1日発電量", `${formatNumber(kpi.dailyGenerationWh)} Wh`],
    ["1日消費量", `${formatNumber(kpi.dailyLoadWh)} Wh`],
    ["推奨最小バッテリ", `${formatNumber(kpi.minBatteryRequiredWh)} Wh`],
    ["推奨最小太陽電池出力", `${formatNumber(kpi.minSolarArrayPowerRequiredW)} W`],
    ["最悪代表日", `${result.worstRepresentativeDay.label}（${designVerdict[result.worstRepresentativeDay.kpi.designStatus].label}）`],
  ];

  return `
    <table>
      <thead>
        <tr><th>項目</th><th>値</th></tr>
      </thead>
      <tbody>
        ${rows.map(([label, value]) => `<tr><td>${label}</td><td>${value}</td></tr>`).join("")}
      </tbody>
    </table>`;
}

export function buildKpis(result: SolarPowerAnalysisResult): Kpi[] {
  const kpi = result.currentDay;
  const input = result.analysisInput;
  const socLow = kpi.minSocPercent <= input.minSocPercent;
  const batteryShort = kpi.minBatteryRequiredWh > input.batteryCapacityWh;
  return [
    {
      label: "最小SOC",
      value: formatNumber(kpi.minSocPercent),
      unit: "%",
      hint: `下限 ${formatNumber(input.minSocPercent, 0)} %`,
      tone: socLow ? "ng" : undefined,
    },
    {
      label: "正味収支/日",
      value: formatSigned(kpi.dailyNetWh),
      unit: "Wh",
      hint: `発電 ${formatNumber(kpi.dailyGenerationWh, 0)} / 消費 ${formatNumber(kpi.dailyLoadWh, 0)} Wh`,
      tone: kpi.dailyNetWh < 0 ? "warn" : undefined,
    },
    {
      label: "日陰/周回",
      value: formatNumber(kpi.eclipseMinutesPerOrbit),
      unit: "min",
      hint: `周期 ${formatNumber(kpi.orbitPeriodMinutes)} min`,
    },
    {
      label: "必要電池",
      value: formatNumber(kpi.minBatteryRequiredWh, 0),
      unit: "Wh",
      hint: `搭載 ${formatNumber(input.batteryCapacityWh, 0)} Wh`,
      tone: batteryShort ? "warn" : undefined,
    },
  ];
}

export function buildMetrics(result: SolarPowerAnalysisResult): Array<[string, string]> {
  const kpi = result.currentDay;
  const worst = result.worstRepresentativeDay;
  return [
    ["衛星", result.satelliteLabel],
    ["日照率", `${formatNumber(kpi.sunlightRatio * 100)} %`],
    ["最大連続日陰", `${formatNumber(kpi.maxContinuousEclipseMinutes)} min`],
    ["発電量/日", `${formatNumber(kpi.dailyGenerationWh)} Wh`],
    ["消費量/日", `${formatNumber(kpi.dailyLoadWh)} Wh`],
    ["エネルギー不足/日", `${formatNumber(kpi.energyDeficitWh)} Wh`],
    ["最大SOC", `${formatNumber(kpi.maxSocPercent)} %`],
    ["24h後SOC", `${formatNumber(kpi.endSocPercent)} %`],
    ["必要太陽電池", `${formatNumber(kpi.minSolarArrayPowerRequiredW)} W（BOL ${formatNumber(result.analysisInput.solarArrayPowerBOL_W, 0)} W）`],
    ["最悪代表日", `${worst.label}（${designVerdict[worst.kpi.designStatus].label}・最小SOC ${formatNumber(worst.kpi.minSocPercent)} %）`],
  ];
}
