import type { MaintenanceAnalysisResult, MaintenanceSweepParameter } from "../../../lib/orbitMaintenanceAnalysis";
import type { ECBasicOption } from "echarts/types/dist/shared";
import type { ChartTheme } from "./chartTheme";
import {
  baseOption,
  barSeries,
  categoryAxis,
  gridBase,
  legendBase,
  lineSeries,
  thresholdMarkLine,
  tooltipBase,
  valueAxis,
  valueXAxis,
} from "./chartBase";

export const SWEEP_LABELS: Record<MaintenanceSweepParameter, string> = {
  ballisticCoefficient: "弾道係数 [m^2/kg]",
  f107: "F10.7",
  ap: "Ap",
  specificImpulseSec: "比推力 [s]",
  propellantMassKg: "搭載推進剤 [kg]",
  missionYears: "運用年数 [年]",
  meanAltitudeKm: "平均高度 [km]",
  eccentricity: "離心率 e",
};

export function formatNumber(value: number, digits = 1): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "N/A";
}

export function formatDensity(value: number): string {
  return Number.isFinite(value) ? value.toExponential(2) : "N/A";
}

function formatLifetime(years: number, reached: boolean): string {
  if (!Number.isFinite(years)) return "N/A";
  return reached ? `${formatNumber(years, 1)} yr` : `${formatNumber(years, 1)}+ yr`;
}

function getTooltipValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    const candidate = value.at(-1);
    return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : null;
  }
  if (value == null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

type TipParam = { axisValueLabel?: string; seriesName?: string; value?: unknown; dataIndex?: number; name?: string };

/** Perigee/apogee count as distinct lines only when they leave the mean by more than this. */
const CIRCULAR_TOLERANCE_KM = 1;

export function isEffectivelyCircular(result: MaintenanceAnalysisResult): boolean {
  return result.timeline.every(
    (p) =>
      Math.abs(p.perigeeAltitudeKm - p.altitudeKm) <= CIRCULAR_TOLERANCE_KM &&
      Math.abs(p.apogeeAltitudeKm - p.altitudeKm) <= CIRCULAR_TOLERANCE_KM,
  );
}

export function createAltitudeTimelineOption(result: MaintenanceAnalysisResult, t: ChartTheme): ECBasicOption {
  const color = t.series[0];
  const circular = isEffectivelyCircular(result);
  const timeline = result.timeline;
  const threshold = result.analysisInput.deorbitAltitudeKm;
  const lifetime = result.kpi.naturalLifetimeYears;
  const lastYear = timeline.at(-1)?.elapsedYears ?? 0;
  const showLifetime = result.kpi.naturalLifetimeReached && Number.isFinite(lifetime) && lifetime <= lastYear + 1e-6;

  const meanSeries = lineSeries(color, {
    name: "平均高度",
    data: timeline.map((p) => [p.elapsedYears, p.altitudeKm]),
    markLine: thresholdMarkLine(t, threshold, `寿命判定高度 ${formatNumber(threshold, 0)} km`),
    ...(showLifetime
      ? {
          markPoint: {
            silent: true,
            symbol: "circle",
            symbolSize: 9,
            itemStyle: { color: t.danger, borderColor: t.surface, borderWidth: 2 },
            label: {
              show: true,
              position: "top",
              color: t.fg,
              fontSize: 11,
              formatter: `自然寿命 ${formatNumber(lifetime, 1)} yr`,
            },
            data: [{ coord: [lifetime, threshold] }],
          },
        }
      : {}),
  });

  const bandSeries = circular
    ? []
    : [
        // Invisible base at perigee; the stacked span up to apogee is the light band.
        lineSeries(color, {
          name: "近地点",
          data: timeline.map((p) => [p.elapsedYears, p.perigeeAltitudeKm]),
          stack: "band",
          lineStyle: { width: 0, opacity: 0 },
          tooltip: { show: false },
        }),
        lineSeries(color, {
          name: "近地点〜遠地点",
          data: timeline.map((p) => [p.elapsedYears, p.apogeeAltitudeKm - p.perigeeAltitudeKm]),
          stack: "band",
          lineStyle: { width: 0, opacity: 0 },
          areaStyle: { color, opacity: 0.18 },
        }),
      ];

  return {
    ...baseOption(t),
    grid: gridBase({ top: 24, bottom: circular ? 36 : 44, right: 24 }),
    legend: circular ? { show: false } : legendBase(t, { data: ["平均高度", "近地点〜遠地点"] }),
    tooltip: {
      ...tooltipBase(t),
      formatter: (params: TipParam[]) => {
        const idx = params[0]?.dataIndex ?? 0;
        const p = timeline[idx];
        if (!p) return "";
        const lines = [`経過 ${formatNumber(p.elapsedYears, 2)} yr`, `平均高度: ${formatNumber(p.altitudeKm, 1)} km`];
        if (!circular) {
          lines.push(`近地点: ${formatNumber(p.perigeeAltitudeKm, 1)} km`, `遠地点: ${formatNumber(p.apogeeAltitudeKm, 1)} km`);
        }
        return lines.join("<br/>");
      },
    },
    xAxis: valueXAxis(t, { name: "経過年 [yr]", min: 0, max: lastYear }),
    yAxis: valueAxis(t, {
      name: "高度 [km]",
      scale: true,
      min: (v: { min: number; max: number }) => Math.floor(Math.min(v.min, threshold) - 5),
    }),
    series: [...bandSeries, meanSeries],
  };
}

function cumulativePropellant(result: MaintenanceAnalysisResult): number[] {
  let sum = 0;
  return result.annualBudget.map((p) => (sum += p.propellantKg));
}

export function createDeltaVOption(result: MaintenanceAnalysisResult, t: ChartTheme): ECBasicOption {
  return {
    ...baseOption(t),
    grid: gridBase({ bottom: 36 }),
    tooltip: {
      ...tooltipBase(t),
      axisPointer: { type: "shadow" },
      formatter: (params: TipParam[]) => {
        const p = params[0];
        const v = getTooltipValue(p?.value);
        return `${p?.axisValueLabel ?? ""}<br/>年間ΔV: ${v === null ? "—" : formatNumber(v, 2)} m/s`;
      },
    },
    xAxis: categoryAxis(t, result.annualBudget.map((p) => p.label)),
    yAxis: valueAxis(t, { name: "年間ΔV [m/s]" }),
    series: [barSeries(t.series[1], { name: "年間ΔV", data: result.annualBudget.map((p) => p.deltaV_mps) })],
  };
}

export function createCumulativePropellantOption(result: MaintenanceAnalysisResult, t: ChartTheme): ECBasicOption {
  const capacity = result.kpi.availablePropellantKg;
  const cumulative = cumulativePropellant(result);
  return {
    ...baseOption(t),
    grid: gridBase({ bottom: 36 }),
    tooltip: {
      ...tooltipBase(t),
      formatter: (params: TipParam[]) => {
        const p = params[0];
        const v = getTooltipValue(p?.value);
        return `${p?.axisValueLabel ?? ""}<br/>累積推進剤: ${v === null ? "—" : formatNumber(v, 2)} kg`;
      },
    },
    xAxis: categoryAxis(t, result.annualBudget.map((p) => p.label), { boundaryGap: false }),
    yAxis: valueAxis(t, {
      name: "累積推進剤 [kg]",
      min: 0,
      max: (v: { min: number; max: number }) => Math.max(v.max, capacity) * 1.1,
    }),
    series: [
      lineSeries(t.series[2], {
        name: "累積推進剤",
        data: cumulative,
        areaStyle: { color: t.series[2], opacity: 0.15 },
        markLine: thresholdMarkLine(t, capacity, `搭載推進剤 ${formatNumber(capacity, 1)} kg`),
      }),
    ],
  };
}

export function createScenarioOption(result: MaintenanceAnalysisResult, t: ChartTheme): ECBasicOption {
  const capacity = result.kpi.availablePropellantKg;
  const years = Math.max(result.analysisInput.missionYears, 1e-6);
  const entries = result.scenarioComparisons;
  return {
    ...baseOption(t),
    grid: gridBase({ top: 12, bottom: 36, right: 24 }),
    tooltip: {
      ...tooltipBase(t, "item"),
      axisPointer: { type: "shadow" },
      formatter: (param: { dataIndex: number }) => {
        const e = entries[param.dataIndex];
        if (!e) return "";
        return [
          e.label,
          `必要推進剤(+マージン): ${formatNumber(e.requiredPropellantKg, 2)} kg`,
          `年間ΔV: ${formatNumber(e.missionDeltaV_mps / years, 2)} m/s`,
          `総ΔV: ${formatNumber(e.missionDeltaV_mps, 1)} m/s`,
          `高度低下: ${formatNumber(e.annualAltitudeLossKm, 2)} km/yr`,
          `自然寿命: ${formatLifetime(e.naturalLifetimeYears, e.naturalLifetimeReached)}`,
        ].join("<br/>");
      },
    },
    xAxis: valueXAxis(t, {
      name: "必要推進剤(+マージン) [kg]",
      min: 0,
      max: (v: { min: number; max: number }) => Math.max(v.max, capacity) * 1.1,
    }),
    yAxis: { ...categoryAxis(t, entries.map((e) => e.label)), inverse: true, nameGap: 0 },
    series: [
      barSeries(t.series[0], {
        name: "必要推進剤",
        barMaxWidth: 28,
        itemStyle: { borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: "right", color: t.fgMuted, fontSize: 11, formatter: (p: { value: number }) => `${formatNumber(p.value, 2)} kg` },
        data: entries.map((e) => ({
          value: e.requiredPropellantKg,
          itemStyle: { color: e.requiredPropellantKg > capacity ? t.danger : t.series[0], borderRadius: [0, 4, 4, 0] },
        })),
        markLine: {
          symbol: "none",
          silent: true,
          lineStyle: { color: t.danger, type: "dashed", width: 1 },
          label: { position: "insideEndTop", color: t.danger, fontSize: 11, formatter: `搭載 ${formatNumber(capacity, 1)} kg` },
          data: [{ xAxis: capacity }],
        },
      }),
    ],
  };
}

export function createSweepOption(
  result: MaintenanceAnalysisResult,
  t: ChartTheme,
  metric: "annualDeltaV_mps" | "requiredPropellantKg",
): ECBasicOption {
  const param = result.analysisInput.sweepParameter;
  const isDv = metric === "annualDeltaV_mps";
  const current = result.analysisInput[param];
  const unit = isDv ? "m/s" : "kg";
  const name = isDv ? "年間ΔV" : "必要推進剤(+マージン)";
  const xs = result.sweep.map((p) => p.inputValue);
  const inRange = xs.length > 0 && current >= Math.min(...xs) && current <= Math.max(...xs);
  return {
    ...baseOption(t),
    grid: gridBase({ bottom: 44, right: 24 }),
    tooltip: {
      ...tooltipBase(t),
      formatter: (params: TipParam[]) => {
        const p = params[0];
        const v = getTooltipValue(p?.value);
        const x = Array.isArray(p?.value) ? Number(p.value[0]) : NaN;
        return `${SWEEP_LABELS[param]}: ${formatNumber(x, 2)}<br/>${name}: ${v === null ? "—" : formatNumber(v, 2)} ${unit}`;
      },
    },
    xAxis: valueXAxis(t, { name: SWEEP_LABELS[param], scale: true }),
    yAxis: valueAxis(t, { name: `${name} [${unit}]` }),
    series: [
      lineSeries(isDv ? t.series[1] : t.series[0], {
        name,
        data: result.sweep.map((p) => [p.inputValue, p[metric]]),
        ...(inRange
          ? {
              markLine: {
                symbol: "none",
                silent: true,
                lineStyle: { color: t.fgMuted, type: "dashed", width: 1 },
                label: { position: "insideEndTop", color: t.fgMuted, fontSize: 11, formatter: `現在 ${formatNumber(current, 2)}` },
                data: [{ xAxis: current }],
              },
            }
          : {}),
      }),
    ],
  };
}

export function createSummaryHtml(result: MaintenanceAnalysisResult): string {
  const rows = [
    ["設計ケース", result.satelliteLabel],
    ["大気モデル", result.kpi.atmosphereModelLabel],
    ["大気プリセット", result.currentScenarioLabel],
    ["F10.7", `${formatNumber(result.kpi.f107, 0)}`],
    ["Ap", `${formatNumber(result.kpi.ap, 0)}`],
    ["平均高度", `${formatNumber(result.kpi.initialAltitudeKm, 1)} km`],
    ["初期近地点", `${formatNumber(result.kpi.initialPerigeeAltitudeKm, 1)} km`],
    ["初期遠地点", `${formatNumber(result.kpi.initialApogeeAltitudeKm, 1)} km`],
    ["初期離心率", `${formatNumber(result.kpi.initialEccentricity, 4)}`],
    ["年間高度低下", `${formatNumber(result.kpi.annualAltitudeLossKm, 2)} km/yr`],
    ["年間ΔV", `${formatNumber(result.kpi.annualDeltaV_mps, 2)} m/s`],
    ["総ΔV", `${formatNumber(result.kpi.missionDeltaV_mps, 2)} m/s`],
    ["必要推進剤", `${formatNumber(result.kpi.requiredPropellantWithMarginKg, 2)} kg`],
    ["自然寿命", formatLifetime(result.kpi.naturalLifetimeYears, result.kpi.naturalLifetimeReached)],
  ];
  return `<table><thead><tr><th>項目</th><th>値</th></tr></thead><tbody>${rows.map(([label, value]) => `<tr><td>${label}</td><td>${value}</td></tr>`).join("")}</tbody></table>`;
}

export function createAtmosphereModelSummary(result: MaintenanceAnalysisResult): string {
  return [
    "Harris-Priester 系の簡易大気モデルを使用しています。",
    `現在は F10.7=${formatNumber(result.kpi.f107, 0)}、Ap=${formatNumber(result.kpi.ap, 0)} を入力として使っています。`,
    "高度依存は高層大気密度テーブルを対数補間し、太陽活動と地磁気活動で密度を補正しています。",
    "抗力密度は各時刻の近地点高度で評価しています。",
    result.kpi.initialEccentricity > 0.01
      ? "楕円軌道では半長軸 a と離心率 e を時間発展させています。ΔV は平均高度へ戻す等価リブースト近似です。"
      : "近円軌道の概念設計用近似として使えます。",
  ].join(" ");
}
