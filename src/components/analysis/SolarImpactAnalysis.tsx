import { useMemo, useRef, useState } from "react";
import { FieldGroup, HelpTip, SegmentedControl } from "../ui/compactControls";
import type { GroundStation } from "../../lib/groundStations";
import {
  DEFAULT_SATELLITE_ATTITUDE,
  DEFAULT_SOLAR_ARRAY_TYPE,
  type SatelliteAttitudeMode,
  type SatelliteAttitudeSettings,
  type SolarArrayType,
} from "../../lib/attitude/types";
import { attitudeOverrideLabel, resolveSatelliteAttitude } from "../../lib/attitude/resolve";
import ReactECharts from "echarts-for-react";
import {
  analyzeSolarPower,
  createDefaultSolarPowerInput,
  type SolarPowerAnalysisInput,
  type SolarPowerAnalysisResult,
  type SolarSweepParameter,
} from "../../lib/solarPowerAnalysis";
import { useSatelliteChoices } from "./utils/useSatelliteChoices";
import {
  downloadCSV,
  downloadJSON,
  downloadMultiChartHTML,
  downloadPNG,
} from "./utils/downloadUtils";
import { useChartTheme } from "./utils/chartTheme";
import { formatNumber } from "./utils/chartBase";
import { FormSection, HelpLabel, NumberInputRow, type NumericField } from "./FormFields";
import { designVerdict } from "./utils/designVerdict";
import {
  SWEEP_LABELS,
  verdictDetail,
  createSocOption,
  createPowerOption,
  createRepresentativeMinSocOption,
  createRepresentativeNetOption,
  createSweepOption,
  createSummaryHtml,
  buildKpis,
  buildMetrics,
} from "./utils/solarReport";
import {
  ChartCard,
  EmptyState,
  KpiStrip,
  MetricList,
  Verdict,
  AnalysisLoading,
  ReportDownloads,
} from "./AnalysisLayout";

interface Props {
  satText: string;
  constText: string;
  startTime: Date;
  /** Satellite attitude (通信タブ › 姿勢), used when 発電係数 is 姿勢から計算. */
  attitude?: SatelliteAttitudeSettings;
  /** Ground stations for the 地上局指向 attitude. */
  groundStations?: GroundStation[];
  /** Global panel type (shared with the 3D model). */
  solarArrayType?: SolarArrayType;
  onSolarArrayTypeChange?: (type: SolarArrayType) => void;
  /** Index (satellites then constellation order) of the satellite selected in 3D; default pick. */
  selectedSatelliteIndex?: number | null;
}

const ATTITUDE_LABELS: Record<SatelliteAttitudeMode, string> = {
  lvlh: "地球指向",
  yawSteering: "地球指向＋ヨー制御",
  station: "地上局指向",
  sun: "太陽指向",
  inertial: "慣性指向",
};

const ARRAY_TYPE_LABELS: Record<SolarArrayType, string> = {
  fixed: "固定（−Z面）",
  singleAxis: "1軸追尾（Y軸まわり）",
};

type ComparisonMode = "representative" | "sweep";

const SECTIONS: Record<string, NumericField<SolarPowerAnalysisInput>[]> = {
  発電系: [
    {
      key: "solarArrayPowerBOL_W",
      label: "BOL太陽電池出力 [W]",
      help: "衛星寿命初期に取り出せる太陽電池の最大出力です。100kg級小型衛星の初期値として250Wを置いています。",
    },
    {
      key: "sunTrackingFactor",
      label: "追尾/姿勢係数",
      help: "姿勢制約、入射角損失、実運用のパネル向きの悪化をまとめて表す係数です。1.0で理想追尾です。",
      step: 0.01,
    },
    {
      key: "powerPathEfficiency",
      label: "電力経路効率",
      help: "太陽電池から電力バスまでの変換・配電損失を含んだ効率です。",
      step: 0.01,
    },
    {
      key: "degradationPerYear",
      label: "年間劣化率",
      help: "太陽電池出力が毎年どれだけ低下するかの近似値です。0.025 は年2.5%を意味します。",
      step: 0.001,
    },
    {
      key: "missionYears",
      label: "運用年数 [年]",
      help: "寿命末期条件を見るための年数です。劣化率と組み合わせてEOL発電能力に反映します。",
      step: 0.1,
    },
  ],
  負荷系: [
    {
      key: "baseLoadW",
      label: "ベース負荷 [W]",
      help: "常時ONのバス機器、OBC、ADCS、TT&C などの基本消費電力です。",
    },
    {
      key: "sunlightExtraLoadW",
      label: "日照時追加負荷 [W]",
      help: "太陽指向運用や発電時のみ有効な系の追加負荷です。",
    },
    {
      key: "eclipseExtraLoadW",
      label: "日陰時追加負荷 [W]",
      help: "ヒータや夜間運用など、日陰中に増える追加負荷です。",
    },
    {
      key: "payloadLoadW",
      label: "ペイロード負荷 [W]",
      help: "観測機器や通信ミッション機器がONのときの追加消費電力です。",
    },
    {
      key: "payloadDutyCycle",
      label: "ペイロードDuty",
      help: "ペイロード負荷が有効な時間率です。0.25なら平均25%稼働として扱います。",
      step: 0.01,
    },
  ],
  バッテリ系: [
    {
      key: "batteryCapacityWh",
      label: "バッテリ容量 [Wh]",
      help: "バッテリの総エネルギー容量です。日陰通過時の成立性に強く効きます。",
    },
    {
      key: "initialSocPercent",
      label: "初期SOC [%]",
      help: "解析開始時点のバッテリ残量です。通常は高めから評価を始めます。",
    },
    {
      key: "minSocPercent",
      label: "最低SOC [%]",
      help: "バッテリ保護や寿命の観点で下回りたくない残量下限です。",
    },
    {
      key: "chargeEfficiency",
      label: "充電効率",
      help: "太陽電池の余剰電力がバッテリに充電されるときの効率です。",
      step: 0.01,
    },
    {
      key: "dischargeEfficiency",
      label: "放電効率",
      help: "バッテリから負荷へ電力を供給する際の効率です。",
      step: 0.01,
    },
    {
      key: "designMarginPercent",
      label: "設計マージン [%]",
      help: "負荷見積りに対して上乗せする余裕です。不確定性の吸収に使います。",
    },
  ],
  解析設定: [
    {
      key: "orbitStepSeconds",
      label: "周回刻み [s]",
      help: "周回タイムラインのサンプリング刻みです。細かいほど滑らかですが重くなります。",
    },
    {
      key: "dayStepSeconds",
      label: "1日刻み [s]",
      help: "24時間SOC推移と日次KPIの計算刻みです。",
    },
  ],
};

const SWEEP_FIELDS: NumericField<SolarPowerAnalysisInput>[] = [
  {
    key: "sweepStart",
    label: "掃引開始値",
    help: "感度解析で最初に試す入力値です。現在の比較グラフが感度モードのときに使います。",
  },
  {
    key: "sweepEnd",
    label: "掃引終了値",
    help: "感度解析で最後に試す入力値です。",
  },
  {
    key: "sweepSteps",
    label: "分割数",
    help: "開始値から終了値まで何点評価するかです。大きいほど滑らかですが計算量が増えます。",
  },
];

type ChartRef = InstanceType<typeof ReactECharts>;

const SOC_CHART_HEIGHT = 280;
const POWER_CHART_HEIGHT = 260;
const SMALL_CHART_HEIGHT = 220;

const SOURCE_GROUP_LABELS = { satellites: "個別衛星", constellation: "コンステレーション" } as const;
const RUN_BUTTON_LABEL = "解析開始";

export default function SolarImpactAnalysis({
  satText,
  constText,
  startTime,
  attitude = DEFAULT_SATELLITE_ATTITUDE,
  groundStations,
  solarArrayType: solarArrayTypeProp,
  onSolarArrayTypeChange,
  selectedSatelliteIndex,
}: Props) {
  const satellites = useSatelliteChoices(satText, constText, "throw");
  const [selectedSatelliteId, setSelectedSatelliteId] = useState<string>(
    () => satellites[selectedSatelliteIndex ?? 0]?.id ?? satellites[0]?.id ?? "",
  );
  const [localArrayType, setLocalArrayType] = useState<SolarArrayType>(DEFAULT_SOLAR_ARRAY_TYPE);
  const solarArrayType = solarArrayTypeProp ?? localArrayType;
  const setSolarArrayType = (next: SolarArrayType) => {
    setLocalArrayType(next);
    onSolarArrayTypeChange?.(next);
  };
  const [input, setInput] = useState<SolarPowerAnalysisInput>(createDefaultSolarPowerInput);
  const attitudeDriven = input.generationFactorMode === "attitude";
  const [result, setResult] = useState<SolarPowerAnalysisResult | null>(null);
  const [error, setError] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [comparisonMode, setComparisonMode] = useState<ComparisonMode>("representative");
  const theme = useChartTheme();
  const socChartRef = useRef<ChartRef | null>(null);
  const powerChartRef = useRef<ChartRef | null>(null);
  const compareSocChartRef = useRef<ChartRef | null>(null);
  const compareNetChartRef = useRef<ChartRef | null>(null);

  const selectedSatellite = satellites.find((item) => item.id === selectedSatelliteId) ?? satellites[0];
  // The selected satellite's own attitude: the global one unless its shell /
  // satellite entry overrides it.
  const satelliteAttitude = resolveSatelliteAttitude(selectedSatellite?.spec, attitude);
  const attitudeSourceLabel = attitudeOverrideLabel(selectedSatellite?.spec);
  const [resultAttitudeSource, setResultAttitudeSource] = useState<string | null>(null);

  const resolvedSatelliteId = selectedSatellite?.id ?? "";
  if (selectedSatelliteId !== resolvedSatelliteId) setSelectedSatelliteId(resolvedSatelliteId);

  // Everything the result depends on; a result computed with another key is stale.
  // startTime is a fresh Date on every render, so it enters as its ISO string.
  const conditionsKey = JSON.stringify({
    input,
    attitude: satelliteAttitude,
    solarArrayType,
    satelliteId: selectedSatellite?.id ?? null,
    spec: selectedSatellite?.spec ?? null,
    start: startTime.toISOString(),
    stations: groundStations ?? [],
  });
  const [resultKey, setResultKey] = useState<string | null>(null);
  const stale = result !== null && resultKey !== conditionsKey;

  const updateInput = <K extends keyof SolarPowerAnalysisInput>(field: K, value: SolarPowerAnalysisInput[K]) => {
    setInput((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const runAnalysis = async () => {
    if (!selectedSatellite) {
      setError("解析対象の衛星がありません");
      return;
    }

    const runKey = conditionsKey;
    setIsAnalyzing(true);
    setError("");
    await new Promise((resolve) => setTimeout(resolve, 10));

    try {
      const analysis = analyzeSolarPower(
        selectedSatellite.spec,
        selectedSatellite.label,
        startTime,
        { ...input, attitude: satelliteAttitude, solarArrayType },
        { stations: groundStations },
      );
      setResult(analysis);
      setResultAttitudeSource(attitudeSourceLabel);
      setResultKey(runKey);
    } catch (analysisError) {
      setError(analysisError instanceof Error ? analysisError.message : "太陽光影響解析でエラーが発生しました");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const dateStr = startTime.toISOString().slice(0, 10);

  const mountedCharts = (): ChartRef[] =>
    [socChartRef, powerChartRef, compareSocChartRef, compareNetChartRef]
      .map((ref) => ref.current)
      .filter((chart): chart is ChartRef => chart !== null);

  const downloadChartSetAsHTML = () => {
    if (!result) return;
    const charts = mountedCharts();
    if (charts.length === 0) return;
    downloadMultiChartHTML(
      charts.map((chart) => chart.getEchartsInstance().getOption()),
      "太陽光影響解析",
      `solar-impact-analysis-${dateStr}.html`,
      createSummaryHtml(result),
    );
  };

  const downloadDataCsv = () => {
    if (!result) return;
    const headers = [
      "timestamp",
      "time",
      "elapsedMinutes",
      "inSunlight",
      "generationW",
      "loadW",
      "netPowerW",
      "socPercent",
      "batteryEnergyWh",
    ];
    const rows = result.daySamples.map((sample) => [
      sample.timestamp,
      sample.timeLabel,
      sample.elapsedMinutes,
      sample.inSunlight ? 1 : 0,
      sample.generationW,
      sample.loadW,
      sample.netPowerW,
      sample.socPercent,
      sample.batteryEnergyWh,
    ]);
    downloadCSV(headers, rows, `solar-impact-data-${dateStr}.csv`);
  };

  const downloadReportJson = () => {
    if (!result) return;
    downloadJSON(result, `solar-impact-report-${dateStr}.json`);
  };

  const handleDownloadPng = () => {
    const suffix = comparisonMode === "representative" ? "seasons" : "sweep";
    downloadPNG(socChartRef, `solar-power-soc-${dateStr}.png`);
    downloadPNG(powerChartRef, `solar-power-orbit-${dateStr}.png`);
    downloadPNG(compareSocChartRef, `solar-power-${suffix}-min-soc-${dateStr}.png`);
    downloadPNG(compareNetChartRef, `solar-power-${suffix}-net-${dateStr}.png`);
  };

  const socOption = useMemo(() => (result ? createSocOption(result, theme) : null), [result, theme]);
  const powerOption = useMemo(() => (result ? createPowerOption(result, theme) : null), [result, theme]);
  const compareSocOption = useMemo(() => {
    if (!result) return null;
    return comparisonMode === "representative"
      ? createRepresentativeMinSocOption(result, theme)
      : createSweepOption(result, theme, "minSoc");
  }, [result, theme, comparisonMode]);
  const compareNetOption = useMemo(() => {
    if (!result) return null;
    return comparisonMode === "representative"
      ? createRepresentativeNetOption(result, theme)
      : createSweepOption(result, theme, "net");
  }, [result, theme, comparisonMode]);

  const kpis = useMemo(() => (result ? buildKpis(result) : []), [result]);
  const metrics = useMemo(() => (result ? buildMetrics(result) : []), [result]);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div className="analysis-toolbar">
        <label className="analysis-input-label">
          衛星:
          <select
            className="analysis-input"
            value={selectedSatellite?.id ?? ""}
            onChange={(event) => setSelectedSatelliteId(event.target.value)}
            disabled={isAnalyzing || satellites.length === 0}
            style={{ minWidth: 220, maxWidth: "100%" }}
          >
            {(["satellites", "constellation"] as const).map((source) => {
              const items = satellites.filter((item) => item.source === source);
              if (items.length === 0) return null;
              return (
                <optgroup key={source} label={SOURCE_GROUP_LABELS[source]}>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </label>

        <button onClick={runAnalysis} disabled={isAnalyzing || satellites.length === 0} className="analysis-primary-button">
          {isAnalyzing ? "解析中..." : RUN_BUTTON_LABEL}
        </button>

        {result && (
          <ReportDownloads
            png={handleDownloadPng}
            html={downloadChartSetAsHTML}
            csv={downloadDataCsv}
            json={downloadReportJson}
          />
        )}
        {error && <span className="analysis-error">{error}</span>}
      </div>

      <div style={{ flex: 1, minHeight: 0, position: "relative", overflow: "auto", padding: 12 }}>
        {isAnalyzing && <AnalysisLoading />}

        {!selectedSatellite && (
          <div className="analysis-error">解析対象の衛星がありません</div>
        )}

        <div className="analysis-split" style={{ display: "grid", gridTemplateColumns: "minmax(320px, 400px) minmax(0, 1fr)", gap: 12 }}>
          <section className="solar-panel">
            <div className="solar-panel-header">
              <div>
                <h4 className="solar-panel-title">設計入力</h4>
                <div className="solar-panel-subtitle">100kg級衛星の初期仮定値を入れています。必要に応じて更新してください。</div>
              </div>
            </div>

            {Object.entries(SECTIONS).map(([section, fields]) => (
              <FormSection key={section} title={section}>
                {section === "発電系" && (
                  <>
                    <FieldGroup title="太陽電池パネル" analysis>
                      <SegmentedControl<SolarArrayType>
                        ariaLabel="太陽電池パネル"
                        value={solarArrayType}
                        options={[
                          { value: "fixed", label: ARRAY_TYPE_LABELS.fixed },
                          { value: "singleAxis", label: ARRAY_TYPE_LABELS.singleAxis },
                        ]}
                        onChange={setSolarArrayType}
                      />
                    </FieldGroup>
                    <FieldGroup title="発電係数" analysis>
                      <div className="flex items-center gap-1">
                        <SegmentedControl<SolarPowerAnalysisInput["generationFactorMode"]>
                          ariaLabel="発電係数"
                          value={input.generationFactorMode}
                          options={[
                            { value: "manual", label: "手入力" },
                            { value: "attitude", label: "姿勢から計算" },
                          ]}
                          onChange={(next) => updateInput("generationFactorMode", next)}
                        />
                        <HelpTip text="手入力は下の追尾/姿勢係数を一定値で使います。姿勢から計算は、通信タブの姿勢とパネル種別から各時刻の太陽入射角（cos）を求めて使います。" />
                      </div>
                      <div className="solar-section-note">固定パネル＋地球指向は 0.3〜0.5 程度</div>
                    </FieldGroup>
                  </>
                )}
                {fields.map((field) => {
                  const greyed = attitudeDriven && field.key === "sunTrackingFactor";
                  return (
                    <div key={field.key} style={greyed ? { opacity: 0.45 } : undefined}
                      title={greyed ? "姿勢から計算 のときは使いません" : undefined}>
                      <NumberInputRow
                        label={field.label}
                        help={field.help}
                        value={input[field.key]}
                        step={field.step}
                        disabled={greyed}
                        onChange={(next) => updateInput(field.key, next)}
                      />
                    </div>
                  );
                })}
                {section === "発電系" && attitudeDriven && (
                  <NumberInputRow
                    label="その他の損失係数"
                    help="入射角以外の損失（温度・ポインティング誤差・遮蔽など）をまとめた係数です。姿勢から計算した入射角 cos に掛けます。1.0で損失なし。"
                    value={input.otherLossFactor}
                    step={0.01}
                    onChange={(next) => updateInput("otherLossFactor", next)}
                  />
                )}
              </FormSection>
            ))}

            <div className="solar-section-block">
              <div className="solar-section-title">感度解析</div>
              <div className="solar-section-note">比較グラフを「感度解析」に切り替えたときに使用します。</div>
              <div className="solar-form-grid">
                <div className="solar-input-row">
                  <HelpLabel
                    label="掃引対象"
                    help="どの設計変数を動かしたときに成立性がどう変わるかを調べます。"
                  />
                  <select
                    className="analysis-input solar-number-input"
                    value={input.sweepParameter}
                    onChange={(event) => updateInput("sweepParameter", event.target.value as SolarSweepParameter)}
                  >
                    {Object.entries(SWEEP_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
                {SWEEP_FIELDS.map((field) => (
                  <NumberInputRow
                    key={field.key}
                    label={field.label}
                    help={field.help}
                    value={input[field.key]}
                    step={field.step}
                    onChange={(next) => updateInput(field.key, next)}
                  />
                ))}
              </div>
            </div>
          </section>

          <div className="grid min-w-0 content-start gap-3">
            {!result || !socOption || !powerOption || !compareSocOption || !compareNetOption ? (
              <EmptyState title="解析結果はまだありません">
                左の設計入力を確認して「解析開始」を押すと、24時間の電力収支とSOC推移、日陰区間、
                代表日（春分・夏至・秋分・冬至）比較と感度解析を計算します。
              </EmptyState>
            ) : (
              <>
                {stale && (
                  <div role="status" className="rounded-md bg-warning-soft px-2 py-1.5 text-xs text-warning">
                    {`条件が変わりました。「${RUN_BUTTON_LABEL}」で再計算してください`}
                  </div>
                )}
                <div
                  className={`grid min-w-0 content-start gap-3 transition-opacity ${stale ? "opacity-50" : ""}`}
                  aria-disabled={stale || undefined}
                >
                <div className="solar-section-note" data-testid="solar-conditions">
                  <div>{`条件: 姿勢 ${ATTITUDE_LABELS[result.analysisInput.attitude.mode]}${resultAttitudeSource ? `（${resultAttitudeSource}）` : ""} · パネル ${ARRAY_TYPE_LABELS[result.analysisInput.solarArrayType]}`}</div>
                  <div>
                    {`発電係数 姿勢から計算 ${formatNumber(result.factorComparison.attitudeFactor, 2)} ／ 手入力 ${formatNumber(result.factorComparison.manualFactor, 2)}`}
                    {`（採用: ${result.factorComparison.applied === "attitude" ? "姿勢から計算" : "手入力"}）`}
                  </div>
                </div>

                <Verdict
                  {...designVerdict[result.currentDay.designStatus]}
                  detail={verdictDetail(result)}
                />

                <KpiStrip items={kpis} />

                <ChartCard
                  title="SOC 24時間推移"
                  caption={`網掛けは日陰区間。下限 ${formatNumber(result.analysisInput.minSocPercent, 0)} % 以下は赤で表示します。`}
                >
                  <ReactECharts
                    ref={socChartRef}
                    option={socOption}
                    notMerge
                    style={{ height: SOC_CHART_HEIGHT, width: "100%" }}
                  />
                </ChartCard>

                <ChartCard
                  title="周回電力"
                  caption="解析開始から1周回分の発電・消費・正味電力。網掛けは日陰区間。"
                >
                  <ReactECharts
                    ref={powerChartRef}
                    option={powerOption}
                    notMerge
                    style={{ height: POWER_CHART_HEIGHT, width: "100%" }}
                  />
                </ChartCard>

                <ChartCard
                  title={comparisonMode === "representative" ? "代表日比較" : "感度解析"}
                  caption={comparisonMode === "representative"
                    ? "春分・夏至・秋分・冬至付近での成立性を比較します。"
                    : `${SWEEP_LABELS[result.analysisInput.sweepParameter]} を掃引したときの成立性変化。破線は現設計値です。`}
                  actions={(
                    <div className="solar-segmented-control" role="group" aria-label="比較モード">
                      <button
                        type="button"
                        aria-pressed={comparisonMode === "representative"}
                        className={`solar-segment-button ${comparisonMode === "representative" ? "is-active" : ""}`}
                        onClick={() => setComparisonMode("representative")}
                      >
                        代表日比較
                      </button>
                      <button
                        type="button"
                        aria-pressed={comparisonMode === "sweep"}
                        className={`solar-segment-button ${comparisonMode === "sweep" ? "is-active" : ""}`}
                        onClick={() => setComparisonMode("sweep")}
                      >
                        感度解析
                      </button>
                    </div>
                  )}
                >
                  <div className="analysis-chart-pair grid gap-3" style={{ gridTemplateColumns: "1fr 1fr" }}>
                    <div className="min-w-0">
                      <div className="solar-section-title">最小SOC</div>
                      <ReactECharts
                        key={`soc-${comparisonMode}`}
                        ref={compareSocChartRef}
                        option={compareSocOption}
                        notMerge
                        style={{ height: SMALL_CHART_HEIGHT, width: "100%" }}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="solar-section-title">正味収支/日</div>
                      <ReactECharts
                        key={`net-${comparisonMode}`}
                        ref={compareNetChartRef}
                        option={compareNetOption}
                        notMerge
                        style={{ height: SMALL_CHART_HEIGHT, width: "100%" }}
                      />
                    </div>
                  </div>
                </ChartCard>

                <ChartCard title="その他の指標">
                  <MetricList items={metrics} />
                </ChartCard>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
