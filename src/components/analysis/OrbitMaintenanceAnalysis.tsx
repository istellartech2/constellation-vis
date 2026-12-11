import { useMemo, useRef, useState } from "react";
import ReactECharts from "echarts-for-react";
import {
  analyzeOrbitMaintenance,
  createDefaultMaintenanceInput,
  createDesignSatelliteSpec,
  getAtmospherePresetDefaults,
  getAtmosphereScenarioLabel,
  getDefaultReferenceAltitudeKm,
  type AtmospherePresetKey,
  type MaintenanceAnalysisInput,
  type MaintenanceAnalysisResult,
  type MaintenanceSweepParameter,
  type OrbitType,
} from "../../lib/orbitMaintenanceAnalysis";
import {
  downloadCSV,
  downloadJSON,
  downloadMultiChartHTML,
  downloadPNG,
} from "./utils/downloadUtils";
import { useChartTheme } from "./utils/chartTheme";
import { FormSection, HelpLabel, NumberInputRow, type NumericField } from "./FormFields";
import { designVerdict } from "./utils/designVerdict";
import {
  SWEEP_LABELS,
  formatNumber,
  formatDensity,
  isEffectivelyCircular,
  createAltitudeTimelineOption,
  createDeltaVOption,
  createCumulativePropellantOption,
  createScenarioOption,
  createSweepOption,
  createSummaryHtml,
  createAtmosphereModelSummary,
} from "./utils/maintenanceReport";
import { AnalysisSplit, PreviousResult, ChartCard, EmptyState, KpiStrip, MetricList, Verdict, type Kpi, AnalysisLoading, ReportDownloads } from "./AnalysisLayout";
import { useSatelliteChoices } from "./utils/useSatelliteChoices";

interface Props {
  satText: string;
  constText: string;
  startTime: Date;
}

type ComparisonMode = "scenario" | "sweep";

const SECTIONS: Record<string, NumericField<MaintenanceAnalysisInput>[]> = {
  軌道条件: [
    {
      key: "missionYears",
      label: "運用年数 [年]",
      help: "この期間に必要な軌道維持ΔVと推進剤量を見積もります。概念設計用の既定値は3年です。",
      step: 0.1,
    },
    {
      key: "meanAltitudeKm",
      label: "平均高度 [km]",
      help: "概念設計の主入力です。ここで与えた平均高度から半長軸を設定します。",
      step: 1,
    },
    {
      key: "inclinationDeg",
      label: "傾斜角 [deg]",
      help: "J2/J3 摂動と軌道形状の初期条件に使います。",
      step: 0.1,
    },
    {
      key: "eccentricity",
      label: "離心率 e",
      help: "楕円軌道を選んだときの初期離心率です。密度は近地点高度で評価します。",
      step: 0.001,
    },
    {
      key: "deorbitAltitudeKm",
      label: "寿命判定高度 [km]",
      help: "近地点高度がこの値に達したら自然寿命終端とみなします。",
      step: 1,
    },
    {
      key: "timelineStepDays",
      label: "タイムライン刻み [day]",
      help: "高度低下タイムラインの刻みです。細かいほど滑らかですが計算は重くなります。",
      step: 1,
    },
  ],
  機体条件: [
    {
      key: "dryMassKg",
      label: "ドライ質量 [kg]",
      help: "推進剤を除いた衛星質量です。100kg級小型衛星の既定値として100kgを入れています。",
      step: 1,
    },
    {
      key: "ballisticCoefficient",
      label: "弾道係数 [m^2/kg]",
      help: "CdA/m です。値が大きいほど抗力で落ちやすくなります。",
      step: 0.001,
    },
  ],
  大気モデル: [
    {
      key: "f107",
      label: "F10.7",
      help: "10.7cm 太陽電波フラックスです。太陽活動が高いほど一般に高層大気密度は増えます。",
      step: 1,
    },
    {
      key: "ap",
      label: "Ap",
      help: "地磁気活動指数です。磁気嵐が強いほど短期的な大気膨張を大きく見積もります。",
      step: 1,
    },
  ],
  推進系: [
    {
      key: "specificImpulseSec",
      label: "比推力 [s]",
      help: "推進系効率を表します。高いほど同じΔVに必要な推進剤量は減ります。",
      step: 1,
    },
    {
      key: "propellantMassKg",
      label: "搭載推進剤 [kg]",
      help: "設計上搭載できる推進剤量です。必要量と比較して成立性を判定します。",
      step: 0.1,
    },
    {
      key: "propellantMarginPercent",
      label: "推進剤マージン [%]",
      help: "見積り誤差や運用余裕分として必要推進剤に上乗せします。",
      step: 1,
    },
  ],
};

export default function OrbitMaintenanceAnalysis({ satText, constText, startTime }: Props) {
  const templates = useSatelliteChoices(satText, constText, "throw");
  const [templateId, setTemplateId] = useState("");
  const [caseName, setCaseName] = useState("100kg級LEO設計ケース");
  const [input, setInput] = useState<MaintenanceAnalysisInput>(() => createDefaultMaintenanceInput());
  const [result, setResult] = useState<MaintenanceAnalysisResult | null>(null);
  const [error, setError] = useState("");
  const [lastRun, setLastRun] = useState<{ input: MaintenanceAnalysisInput; caseName: string } | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [comparisonMode, setComparisonMode] = useState<ComparisonMode>("scenario");
  const theme = useChartTheme();
  const altitudeChartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);
  const budgetChartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);
  const propellantChartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);
  const comparisonChartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);
  const sweepDvChartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);
  const sweepPropChartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);

  const circularOrbit = result ? isEffectivelyCircular(result) : true;
  const { tone: verdictTone, label: verdictLabel } = designVerdict[result?.kpi.designStatus ?? "nominal"];
  const verdictDetail = result ? (() => {
    const need = result.kpi.requiredPropellantWithMarginKg;
    const have = result.kpi.availablePropellantKg;
    const reserve = have > 0 ? ((have - need) / have) * 100 : NaN;
    if (need > have) return `必要推進剤 ${formatNumber(need, 2)} kg > 搭載 ${formatNumber(have, 1)} kg（不足 ${formatNumber(need - have, 2)} kg）`;
    return `必要推進剤 ${formatNumber(need, 2)} kg ≤ 搭載 ${formatNumber(have, 1)} kg（余裕 ${formatNumber(reserve, 0)} %${verdictTone === "warn" ? "、余裕が小さい" : ""}）`;
  })() : undefined;

  const kpiItems: Kpi[] = result ? [
    {
      label: "自然寿命",
      value: Number.isFinite(result.kpi.naturalLifetimeYears) ? `${formatNumber(result.kpi.naturalLifetimeYears, 1)}${result.kpi.naturalLifetimeReached ? "" : "+"}` : "N/A",
      unit: "yr",
      hint: `判定高度 ${formatNumber(result.analysisInput.deorbitAltitudeKm, 0)} km`,
    },
    { label: "年間ΔV", value: formatNumber(result.kpi.annualDeltaV_mps, 2), unit: "m/s", hint: `総ΔV ${formatNumber(result.kpi.missionDeltaV_mps, 1)} m/s` },
    {
      label: "必要推進剤",
      value: formatNumber(result.kpi.requiredPropellantWithMarginKg, 2),
      unit: "kg",
      hint: `搭載 ${formatNumber(result.kpi.availablePropellantKg, 1)} kg（マージン込み）`,
      tone: verdictTone,
    },
    { label: "高度低下", value: formatNumber(result.kpi.annualAltitudeLossKm, 2), unit: "km/yr", hint: `平均高度 ${formatNumber(result.kpi.initialAltitudeKm, 1)} km` },
  ] : [];

  const metricItems: Array<[string, string]> = result ? [
    ["総ΔV", `${formatNumber(result.kpi.missionDeltaV_mps, 2)} m/s`],
    ["必要推進剤（マージン前）", `${formatNumber(result.kpi.requiredPropellantKg, 2)} kg`],
    ["初期近地点 / 遠地点", `${formatNumber(result.kpi.initialPerigeeAltitudeKm, 1)} / ${formatNumber(result.kpi.initialApogeeAltitudeKm, 1)} km`],
    ["初期離心率", formatNumber(result.kpi.initialEccentricity, 4)],
    ["F10.7 / Ap", `${formatNumber(result.kpi.f107, 0)} / ${formatNumber(result.kpi.ap, 0)}`],
    ["平均密度", `${formatDensity(result.kpi.meanDensityKgPerM3)} kg/m^3`],
    ["最悪プリセット", result.worstScenario.label],
  ] : [];

  const updateInput = <K extends keyof MaintenanceAnalysisInput>(field: K, value: MaintenanceAnalysisInput[K]) => {
    setInput((current) => ({ ...current, [field]: value }));
  };

  const applyTemplate = (nextTemplateId: string) => {
    setTemplateId(nextTemplateId);
    const selected = templates.find((item) => item.id === nextTemplateId);
    if (!selected) return;
    const meanAltitudeKm = Number(getDefaultReferenceAltitudeKm(selected.spec, startTime).toFixed(1));
    const eccentricity = selected.spec.type === "elements" ? selected.spec.elements.eccentricity : 0;
    const inclinationDeg = selected.spec.type === "elements" ? selected.spec.elements.inclinationDeg : 0;
    setCaseName(`${selected.label} ベース設計ケース`);
    setInput((current) => ({
      ...current,
      orbitType: eccentricity > 0.001 ? "elliptical" : "circular",
      meanAltitudeKm,
      eccentricity,
      inclinationDeg: Number((inclinationDeg || 0).toFixed(2)),
    }));
  };

  const applyAtmospherePreset = (preset: AtmospherePresetKey) => {
    const defaults = getAtmospherePresetDefaults(preset);
    setInput((current) => ({
      ...current,
      atmospherePreset: preset,
      f107: defaults.f107,
      ap: defaults.ap,
    }));
  };

  const runAnalysis = async () => {
    setIsAnalyzing(true);
    setError("");
    await new Promise((resolve) => setTimeout(resolve, 10));

    try {
      const designSpec = createDesignSatelliteSpec(
        {
          meanAltitudeKm: input.meanAltitudeKm,
          eccentricity: input.orbitType === "circular" ? 0 : input.eccentricity,
          inclinationDeg: input.inclinationDeg,
        },
        startTime,
      );
      const analysis = analyzeOrbitMaintenance(designSpec, caseName, startTime, input);
      setLastRun({ input, caseName });
      setResult(analysis);
    } catch (analysisError) {
      setError(analysisError instanceof Error ? analysisError.message : "軌道維持燃料解析でエラーが発生しました");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const dateStr = useMemo(() => startTime.toISOString().slice(0, 10), [startTime]);
  const altitudeOption = useMemo(() => result ? createAltitudeTimelineOption(result, theme) : {}, [result, theme]);
  const deltaVOption = useMemo(() => result ? createDeltaVOption(result, theme) : {}, [result, theme]);
  const propellantOption = useMemo(() => result ? createCumulativePropellantOption(result, theme) : {}, [result, theme]);
  const scenarioOption = useMemo(() => result ? createScenarioOption(result, theme) : {}, [result, theme]);
  const sweepDvOption = useMemo(() => result ? createSweepOption(result, theme, "annualDeltaV_mps") : {}, [result, theme]);
  const sweepPropOption = useMemo(() => result ? createSweepOption(result, theme, "requiredPropellantKg") : {}, [result, theme]);

  const downloadChartSetAsHTML = () => {
    if (!result) return;
    const refs = comparisonMode === "scenario"
      ? [altitudeChartRef, budgetChartRef, propellantChartRef, comparisonChartRef]
      : [altitudeChartRef, budgetChartRef, propellantChartRef, sweepDvChartRef, sweepPropChartRef];
    const options = refs.flatMap((ref) => (ref.current ? [ref.current.getEchartsInstance().getOption()] : []));
    if (options.length === 0) return;
    downloadMultiChartHTML(
      options,
      "軌道維持燃料解析",
      `orbit-maintenance-analysis-${dateStr}.html`,
      createSummaryHtml(result),
    );
  };

  const downloadDataCsv = () => {
    if (!result) return;
    const headers = ["section", "label", "atmosphereModel", "preset", "f107", "ap", "altitudeKm", "perigeeAltitudeKm", "apogeeAltitudeKm", "eccentricity", "densityReferenceAltitudeKm", "densityKgPerM3", "deltaV_mps", "propellantKg"];
    const metadataRows = [
      ["metadata", result.satelliteLabel, result.kpi.atmosphereModelLabel, result.currentScenarioLabel, result.kpi.f107, result.kpi.ap, "", "", "", "", "", "", "", ""],
    ];
    const timelineRows = result.timeline.map((point) => ["timeline", formatNumber(point.elapsedYears, 3), result.kpi.atmosphereModelLabel, result.currentScenarioLabel, result.kpi.f107, result.kpi.ap, point.altitudeKm, point.perigeeAltitudeKm, point.apogeeAltitudeKm, point.eccentricity, point.densityReferenceAltitudeKm, point.densityKgPerM3, "", ""]);
    const budgetRows = result.annualBudget.map((point) => ["annualBudget", point.label, result.kpi.atmosphereModelLabel, result.currentScenarioLabel, result.kpi.f107, result.kpi.ap, point.altitudeLossKm, "", "", "", "", "", point.deltaV_mps, point.propellantKg]);
    const scenarioRows = result.scenarioComparisons.map((point) => ["scenario", point.label, "Harris-Priester", point.label, "", "", point.annualAltitudeLossKm, "", "", "", "", "", point.missionDeltaV_mps, point.requiredPropellantKg]);
    downloadCSV(headers, [...metadataRows, ...timelineRows, ...budgetRows, ...scenarioRows], `orbit-maintenance-data-${dateStr}.csv`);
  };

  const downloadReportJson = () => {
    if (!result) return;
    downloadJSON(result, `orbit-maintenance-report-${dateStr}.json`);
  };

  const handleDownloadPng = () => {
    downloadPNG(altitudeChartRef, `orbit-maintenance-altitude-${dateStr}.png`);
    downloadPNG(budgetChartRef, `orbit-maintenance-deltav-${dateStr}.png`);
    downloadPNG(propellantChartRef, `orbit-maintenance-propellant-${dateStr}.png`);
    downloadPNG(comparisonChartRef, `orbit-maintenance-scenarios-${dateStr}.png`);
    downloadPNG(sweepDvChartRef, `orbit-maintenance-sweep-deltav-${dateStr}.png`);
    downloadPNG(sweepPropChartRef, `orbit-maintenance-sweep-propellant-${dateStr}.png`);
  };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div className="analysis-toolbar">
        <label className="analysis-input-label">
          ケース名:
          <input className="analysis-input" value={caseName} onChange={(event) => setCaseName(event.target.value)} style={{ minWidth: 220 }} />
        </label>
        <label className="analysis-input-label">
          テンプレート:
          <select className="analysis-input" value={templateId} onChange={(event) => applyTemplate(event.target.value)} style={{ minWidth: 220 }}>
            <option value="">未使用</option>
            {templates.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <button onClick={runAnalysis} disabled={isAnalyzing} className="analysis-primary-button">{isAnalyzing ? "解析中..." : "解析開始"}</button>
        {result && (
          <ReportDownloads
            png={handleDownloadPng}
            html={downloadChartSetAsHTML}
            csv={downloadDataCsv}
            json={downloadReportJson}
          />
        )}
        {error && <span role="alert" className="analysis-error">{error}</span>}
      </div>

      <div style={{ flex: 1, minHeight: 0, position: "relative", overflow: "auto", padding: 12 }}>
        {isAnalyzing && <AnalysisLoading />}

        <AnalysisSplit result={result}>
          <section className="solar-panel">
            <div className="solar-panel-header">
              <div>
                <h4 className="solar-panel-title">設計入力</h4>
                <div className="solar-panel-subtitle">軌道と機体の条件を入力します。登録済みの衛星から軌道の初期値を読み込めます。</div>
              </div>
            </div>

            <div className="solar-section-block">
              <div className="solar-section-title">軌道タイプ</div>
              <div className="solar-form-grid">
                <div className="solar-input-row">
                  <HelpLabel label="軌道種別" help="円軌道なら e=0 固定、楕円軌道なら離心率 e を入力します。" />
                  <select className="analysis-input solar-number-input" value={input.orbitType} onChange={(event) => updateInput("orbitType", event.target.value as OrbitType)}>
                    <option value="circular">円軌道</option>
                    <option value="elliptical">楕円軌道</option>
                  </select>
                </div>
                <div className="solar-input-row">
                  <HelpLabel label="大気プリセット" help="Quiet / Nominal / Active / Storm の代表条件です。選ぶと F10.7 と Ap の初期値を更新します。" />
                  <select className="analysis-input solar-number-input" value={input.atmospherePreset} onChange={(event) => applyAtmospherePreset(event.target.value as AtmospherePresetKey)}>
                    {(["quiet", "nominal", "active", "storm"] as AtmospherePresetKey[]).map((key) => (
                      <option key={key} value={key}>{getAtmosphereScenarioLabel(key)}</option>
                    ))}
                  </select>
                </div>
                <div className="solar-input-row">
                  <HelpLabel label="モデル" help="現在は Harris-Priester 系簡易モデルを使います。LEO 概念設計向けです。" />
                  <input className="analysis-input solar-number-input" value="Harris-Priester" disabled />
                </div>
              </div>
            </div>

            {Object.entries(SECTIONS).map(([section, fields]) => (
              <FormSection key={section} title={section}>
                {fields.map((field) => (
                  <NumberInputRow
                    key={field.key}
                    label={field.label}
                    help={field.help}
                    value={input[field.key]}
                    step={field.step}
                    disabled={field.key === "eccentricity" && input.orbitType === "circular"}
                    onChange={(next) => updateInput(field.key, next)}
                  />
                ))}
              </FormSection>
            ))}

            <div className="solar-section-block">
              <div className="solar-section-title">感度解析</div>
              <div className="solar-section-note">比較グラフを「感度解析」に切り替えたときに使用します。</div>
              <div className="solar-form-grid">
                <div className="solar-input-row">
                  <HelpLabel label="掃引対象" help="どの設計変数を変えたときに年間ΔVと必要推進剤がどう変わるかを見ます。" />
                  <select className="analysis-input solar-number-input" value={input.sweepParameter} onChange={(event) => updateInput("sweepParameter", event.target.value as MaintenanceSweepParameter)}>
                    {Object.entries(SWEEP_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                <NumberInputRow label="掃引開始値" help="感度解析で最初に試す値です。" value={input.sweepStart} step={0.1} onChange={(next) => updateInput("sweepStart", next)} />
                <NumberInputRow label="掃引終了値" help="感度解析で最後に試す値です。" value={input.sweepEnd} step={0.1} onChange={(next) => updateInput("sweepEnd", next)} />
                <NumberInputRow label="分割数" help="何点評価するかです。" value={input.sweepSteps} step={1} onChange={(next) => updateInput("sweepSteps", next)} />
              </div>
            </div>

            {result && (
              <div className="solar-section-block">
                <div className="solar-section-title">大気モデル</div>
                <div className="solar-section-note">{createAtmosphereModelSummary(result)}</div>
              </div>
            )}
          </section>

          <div className="flex min-w-0 flex-col gap-3">
            {result ? (
              <>
                {(lastRun?.input !== input || lastRun.caseName !== caseName) && <PreviousResult />}
                <Verdict tone={verdictTone} label={verdictLabel} detail={verdictDetail} />
                <KpiStrip items={kpiItems} />

                <ChartCard
                  title="高度推移（自然減衰）"
                  caption={circularOrbit
                    ? "ほぼ円軌道のため近地点・遠地点は平均高度と重なるので、平均高度のみ表示しています。"
                    : "実線は平均高度、帯は近地点〜遠地点の範囲です。"}
                >
                  <ReactECharts ref={altitudeChartRef} option={altitudeOption} notMerge style={{ height: 280, width: "100%" }} />
                </ChartCard>

                <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  <ChartCard title="年間ΔV" caption="運用年ごとの軌道維持ΔV（平均高度へ戻す等価リブースト）。">
                    <ReactECharts ref={budgetChartRef} option={deltaVOption} notMerge style={{ height: 240, width: "100%" }} />
                  </ChartCard>
                  <ChartCard title="累積推進剤" caption="マージン込みの必要量は上の判定を参照。破線が搭載推進剤です。">
                    <ReactECharts ref={propellantChartRef} option={propellantOption} notMerge style={{ height: 240, width: "100%" }} />
                  </ChartCard>
                </div>

                <ChartCard
                  title={comparisonMode === "scenario" ? "大気シナリオ別 必要推進剤" : `感度解析（${SWEEP_LABELS[result.analysisInput.sweepParameter]}）`}
                  caption={comparisonMode === "scenario"
                    ? "Quiet / Nominal / Active / Storm で搭載推進剤に収まるかを比較します。赤は搭載量を超過。"
                    : "掃引対象を変えたときの年間ΔVと必要推進剤の変化です。"}
                  actions={(
                    <div className="solar-segmented-control">
                      <button type="button" className={`solar-segment-button ${comparisonMode === "scenario" ? "is-active" : ""}`} onClick={() => setComparisonMode("scenario")}>シナリオ比較</button>
                      <button type="button" className={`solar-segment-button ${comparisonMode === "sweep" ? "is-active" : ""}`} onClick={() => setComparisonMode("sweep")}>感度解析</button>
                    </div>
                  )}
                >
                  {comparisonMode === "scenario" ? (
                    <ReactECharts ref={comparisonChartRef} option={scenarioOption} notMerge style={{ height: 220, width: "100%" }} />
                  ) : (
                    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                      <ReactECharts ref={sweepDvChartRef} option={sweepDvOption} notMerge style={{ height: 240, width: "100%" }} />
                      <ReactECharts ref={sweepPropChartRef} option={sweepPropOption} notMerge style={{ height: 240, width: "100%" }} />
                    </div>
                  )}
                </ChartCard>

                <ChartCard title="詳細指標">
                  <MetricList items={metricItems} />
                </ChartCard>
              </>
            ) : (
              <EmptyState title="軌道を維持できる期間と推進剤の見積もり">
                「解析開始」で、高度の変化と必要な推進剤を計算し、搭載量で足りるか判定します。
              </EmptyState>
            )}
          </div>
        </AnalysisSplit>
      </div>
    </div>
  );
}
