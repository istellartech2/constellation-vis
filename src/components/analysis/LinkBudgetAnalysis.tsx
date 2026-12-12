import type { GroundStation } from "../../lib/groundStations";
// RF 回線設計: 1 衛星 × 1 地上局の Eb/N0 マージンを時系列で評価し、
// パスごとの回線成立時間と送れるデータ量を出す。計算は src/lib/linkBudget.ts。
import { useMemo, useRef, useState } from "react";
import ReactECharts from "echarts-for-react";
import { useSatelliteChoices } from "./utils/useSatelliteChoices";
import { parseGroundStationsToml } from "../../lib/config";
import { toSatrec } from "../../lib/satellites";
import {
  computeLinkLedger,
  DEFAULT_LINK_BUDGET_PARAMS,
  evaluateLinkBudgetTimeline,
  LinkBudgetInputError,
  type LinkBudgetParams,
  type LinkBudgetSample,
  type LinkBudgetSummary,
} from "../../lib/linkBudget";
import { ReportDownloads, AnalysisSplit, PreviousResult, ChartCard, EmptyState, KpiStrip, Verdict, type Kpi } from "./AnalysisLayout";
import { FormSection, HelpLabel, NumberField } from "./FormFields";
import { baseOption, formatNumber, formatUtcHHMM, gridBase, legendBase, lineSeries, thresholdMarkLine, timeAxis, tooltipBase, valueAxis } from "./utils/chartBase";
import { useChartTheme } from "./utils/chartTheme";
import { downloadCSV, downloadPNG } from "./utils/downloadUtils";

interface Props {
  satText: string;
  constText: string;
  gsText: string;
  startTime: Date;
}

interface Preset {
  label: string;
  params: Partial<LinkBudgetParams>;
}

/** 代表的な構成例（初期値投入用。実機の値に置き換えて使う）。 */
const PRESETS: Record<string, Preset> = {
  "x-down": { label: "X 帯ダウンリンク（小型衛星 → 3.7 m 局）", params: { ...DEFAULT_LINK_BUDGET_PARAMS } },
  "s-ttc": {
    label: "S 帯 TT&C ダウンリンク（無指向 → 3.7 m 局）",
    params: { direction: "downlink", frequencyGHz: 2.2, txPowerW: 1, txGainDbi: 0, txLineLossDb: 1, rxGainDbi: 36, rxLineLossDb: 0.5, systemNoiseTempK: 150, miscLossDb: 2, dataRateBps: 64e3, requiredEbN0Db: 9.6, requiredMarginDb: 3, gaseousZenithLossDb: 0.04 },
  },
  "s-up": {
    label: "S 帯アップリンク（3.7 m 局 → 無指向）",
    params: { direction: "uplink", frequencyGHz: 2.05, txPowerW: 50, txGainDbi: 35, txLineLossDb: 1, rxGainDbi: 0, rxLineLossDb: 1, systemNoiseTempK: 600, miscLossDb: 2, dataRateBps: 4e3, requiredEbN0Db: 9.6, requiredMarginDb: 3, gaseousZenithLossDb: 0.04 },
  },
  "ka-down": {
    label: "Ka 帯ダウンリンク（高利得 → 5 m 局、降雨込み）",
    params: { direction: "downlink", frequencyGHz: 26, txPowerW: 10, txGainDbi: 30, txLineLossDb: 1, rxGainDbi: 60, rxLineLossDb: 0.5, systemNoiseTempK: 250, miscLossDb: 2, dataRateBps: 1e9, requiredEbN0Db: 3, requiredMarginDb: 3, gaseousZenithLossDb: 0.35, rainRateR001MmH: 50, rainHeightKm: 4.5, rainExceedancePercent: 0.1 },
  },
};

const DURATION_HOURS = 24;
const STEP_SECONDS = 10;

type NumericKey = { [K in keyof LinkBudgetParams]: LinkBudgetParams[K] extends number ? K : never }[keyof LinkBudgetParams];

interface FieldSpec {
  key: NumericKey;
  label: string;
  unit?: string;
  step?: number;
  help?: string;
  /** Display scale: shown = stored / scale (e.g. bps shown as Mbps). */
  scale?: number;
}

const FIELD_SECTIONS: Array<{ title: string; fields: FieldSpec[] }> = [
  {
    title: "送信側",
    fields: [
      { key: "frequencyGHz", label: "周波数", unit: "GHz", step: 0.1 },
      { key: "txPowerW", label: "送信電力", unit: "W", step: 0.5 },
      { key: "txGainDbi", label: "送信アンテナ利得", unit: "dBi", step: 0.5 },
      { key: "txLineLossDb", label: "送信給電損失", unit: "dB", step: 0.1 },
    ],
  },
  {
    title: "受信側",
    fields: [
      { key: "rxGainDbi", label: "受信アンテナ利得", unit: "dBi", step: 0.5 },
      { key: "rxLineLossDb", label: "受信給電損失", unit: "dB", step: 0.1 },
      { key: "systemNoiseTempK", label: "システム雑音温度", unit: "K", step: 10, help: "アンテナ雑音温度＋受信機雑音温度（LNA 入力換算）。地上局ダウンリンクで 100〜300 K、衛星側受信で 400〜1000 K 程度が目安。" },
    ],
  },
  {
    title: "変調・符号化と所要値",
    fields: [
      { key: "dataRateBps", label: "データレート", unit: "Mbps", step: 0.1, scale: 1e6 },
      { key: "requiredEbN0Db", label: "所要 Eb/N0", unit: "dB", step: 0.1, help: "目標 BER/FER を満たす Eb/N0。例: BPSK/QPSK 無符号 BER 1e-5 で 9.6 dB、QPSK＋LDPC(1/2) で 1〜2 dB 程度、DVB-S2 QPSK 3/4 で約 4 dB。" },
      { key: "requiredMarginDb", label: "確保するマージン", unit: "dB", step: 0.5, help: "Eb/N0 − 所要 Eb/N0 がこの値以上の時間を「回線成立」とします。" },
      { key: "miscLossDb", label: "その他損失", unit: "dB", step: 0.1, help: "偏波損失・指向損失・実装損失などをまとめた値。" },
    ],
  },
  {
    title: "大気（地上局側）",
    fields: [
      { key: "gaseousZenithLossDb", label: "大気ガス天頂減衰", unit: "dB", step: 0.01, help: "海面付近の天頂方向の酸素・水蒸気減衰。目安: S 帯 0.04、X 帯 0.05、Ku 帯 0.1、Ka 帯 0.3〜0.5（22 GHz 付近は水蒸気で 0.6 以上）。斜め経路は ÷ sin(仰角)。" },
      { key: "rainRateR001MmH", label: "降雨強度 R0.01", unit: "mm/h", step: 1, help: "年間 0.01 % の時間で超える降雨強度（ITU-R P.837）。0 で降雨減衰なし。東京付近は約 50 mm/h。" },
      { key: "rainHeightKm", label: "降雨高", unit: "km", step: 0.1, help: "ITU-R P.839 の 0℃ 高度 + 0.36 km。中緯度で 3〜5 km。" },
      { key: "rainExceedancePercent", label: "降雨の時間率 p", unit: "%", step: 0.01, help: "この時間率で超える降雨減衰を見込みます。0.1 % なら年間可用度 99.9 % 相当。" },
      { key: "polarizationTiltDeg", label: "偏波の傾き τ", unit: "°", step: 1, help: "水平偏波 0°、垂直偏波 90°、円偏波 45°。" },
    ],
  },
];

function formatDataVolume(bits: number): string {
  const bytes = bits / 8;
  if (bytes >= 1e12) return `${formatNumber(bytes / 1e12, 2)} TB`;
  if (bytes >= 1e9) return `${formatNumber(bytes / 1e9, 2)} GB`;
  if (bytes >= 1e6) return `${formatNumber(bytes / 1e6, 1)} MB`;
  return `${formatNumber(bytes / 1e3, 1)} kB`;
}

function formatRate(bps: number): string {
  if (bps >= 1e9) return `${formatNumber(bps / 1e9, 2)} Gbps`;
  if (bps >= 1e6) return `${formatNumber(bps / 1e6, 2)} Mbps`;
  return `${formatNumber(bps / 1e3, 1)} kbps`;
}

export default function LinkBudgetAnalysis({ satText, constText, gsText, startTime }: Props) {
  const satellites = useSatelliteChoices(satText, constText, "empty");
  const stations = useMemo(() => {
    try {
      return gsText ? parseGroundStationsToml(gsText) : [];
    } catch {
      return [];
    }
  }, [gsText]);
  const [satelliteId, setSatelliteId] = useState(() => satellites[0]?.id ?? "");
  const [stationIndex, setStationIndex] = useState(0);
  /** Elevation mask for this analysis; null = the station's own minimum elevation. */
  const [elevationMaskDeg, setElevationMaskDeg] = useState<number | null>(null);
  const [presetId, setPresetId] = useState("x-down");
  const [params, setParams] = useState<LinkBudgetParams>(DEFAULT_LINK_BUDGET_PARAMS);
  const [result, setResult] = useState<{ samples: LinkBudgetSample[]; summary: LinkBudgetSummary; params: LinkBudgetParams; label: string; maskDeg: number; station: GroundStation; satelliteId: string } | null>(null);
  const [error, setError] = useState("");
  const theme = useChartTheme();
  const chartRef = useRef<InstanceType<typeof ReactECharts> | null>(null);

  const satellite = satellites.find((s) => s.id === satelliteId) ?? satellites[0];
  const station = stations[stationIndex] ?? stations[0];

  const stale = result && (result.satelliteId !== satellite?.id || result.station !== station ||
    result.maskDeg !== (elevationMaskDeg ?? station?.minElevationDeg) || result.params !== params);

  const applyPreset = (id: string) => {
    setPresetId(id);
    setParams({ ...DEFAULT_LINK_BUDGET_PARAMS, ...PRESETS[id].params });
  };

  const run = () => {
    setError("");
    try {
      if (!satellite) throw new Error("衛星がありません");
      if (!station) throw new Error("地上局がありません");
      const maskDeg = elevationMaskDeg ?? station.minElevationDeg;
      if (!Number.isFinite(maskDeg) || maskDeg < 0 || maskDeg >= 90) throw new Error("最低仰角は 0〜90° 未満で入力してください。");
      const { samples, summary } = evaluateLinkBudgetTimeline({
        satrec: toSatrec(satellite.spec),
        station: { ...station, minElevationDeg: maskDeg },
        start: startTime,
        durationS: DURATION_HOURS * 3600,
        stepS: STEP_SECONDS,
        params,
      });
      setResult({ samples, summary, params, station, satelliteId: satellite.id, label: `${satellite.label} ⇄ ${station.name}`, maskDeg });
    } catch (err) {
      setResult(null);
      setError(err instanceof LinkBudgetInputError || err instanceof Error ? err.message : "解析エラーが発生しました");
    }
  };

  const option = useMemo(() => {
    if (!result) return null;
    const marginData = result.samples.map((s) => [s.timeMs, s.visible && s.marginDb !== undefined ? Number(s.marginDb.toFixed(3)) : null]);
    const elevationData = result.samples.map((s) => [s.timeMs, s.visible ? Number(s.elevationDeg.toFixed(2)) : null]);
    return {
      ...baseOption(theme),
      grid: gridBase({ bottom: 28, right: 48 }),
      tooltip: {
        ...tooltipBase(theme),
        valueFormatter: (v: number | null) => (v === null || v === undefined ? "—" : formatNumber(v, 2)),
      },
      legend: legendBase(theme),
      xAxis: timeAxis(theme),
      yAxis: [
        valueAxis(theme, { name: "マージン [dB]" }),
        valueAxis(theme, { name: "仰角 [°]", min: 0, max: 90, splitLine: { show: false }, nameTextStyle: { color: theme.fgMuted, fontSize: 11, align: "right" } }),
      ],
      series: [
        lineSeries(theme.series[0], {
          name: "Eb/N0 マージン",
          data: marginData,
          connectNulls: false,
          markLine: thresholdMarkLine(theme, result.params.requiredMarginDb, `確保するマージン ${result.params.requiredMarginDb} dB`),
        }),
        lineSeries(theme.series[2], { name: "仰角", data: elevationData, yAxisIndex: 1, connectNulls: false, lineStyle: { width: 1, color: theme.series[2], type: "dashed" } }),
      ],
    };
  }, [result, theme]);

  // A classic link-budget table at the highest-elevation sample of the whole run.
  const peakLedger = useMemo(() => {
    if (!result) return null;
    let best: LinkBudgetSample | null = null;
    for (const s of result.samples) if (s.visible && (!best || s.elevationDeg > best.elevationDeg)) best = s;
    if (!best) return null;
    const worstVisible = result.samples.filter((s) => s.visible);
    const minElSample = worstVisible.reduce((a, b) => (b.elevationDeg < a.elevationDeg ? b : a), worstVisible[0]);
    const site = result.station;
    return {
      peak: { sample: best, ledger: computeLinkLedger(best.rangeKm, best.elevationDeg, site, result.params) },
      low: { sample: minElSample, ledger: computeLinkLedger(minElSample.rangeKm, minElSample.elevationDeg, site, result.params) },
    };
  }, [result]);

  const kpis: Kpi[] = useMemo(() => {
    if (!result) return [];
    const s = result.summary;
    const days = s.durationS / 86400;
    return [
      { label: "回線成立時間", value: formatNumber(s.closedTimeS / 60 / days, 1), unit: "分/日", hint: `可視 ${formatNumber(s.contactTimeS / 60 / days, 1)} 分/日` },
      { label: "固定レートで送れる量", value: formatDataVolume(s.fixedRateVolumeBits / days), unit: "/日", hint: formatRate(result.params.dataRateBps) },
      { label: "可変レートの上限", value: formatDataVolume(s.adaptiveVolumeBits / days), unit: "/日", hint: "各時刻の最大レート（設定の 4 倍まで）" },
      { label: "最悪マージン", value: s.worstMarginDb === null ? "—" : formatNumber(s.worstMarginDb, 1), unit: "dB", hint: "可視中の最小値", tone: s.worstMarginDb === null ? undefined : s.worstMarginDb >= result.params.requiredMarginDb ? "ok" : s.bestMarginDb !== null && s.bestMarginDb >= result.params.requiredMarginDb ? "warn" : "ng" },
    ];
  }, [result]);

  const verdict = useMemo(() => {
    if (!result) return null;
    const s = result.summary;
    const req = result.params.requiredMarginDb;
    if (s.passes.length === 0) {
      const maxEl = result.samples.reduce((m, x) => (Number.isFinite(x.elevationDeg) ? Math.max(m, x.elevationDeg) : m), -90);
      return <Verdict tone="ng" label="可視パスがありません" detail={`期間中の最大仰角 ${formatNumber(maxEl, 1)}° が最低仰角 ${result.maskDeg}° に届きません。`} />;
    }
    if (s.worstMarginDb !== null && s.worstMarginDb >= req) return <Verdict tone="ok" label="設定条件では全可視区間で回線成立の見込み" detail={`最悪マージン ${formatNumber(s.worstMarginDb, 1)} dB ≥ ${req} dB`} />;
    if (s.closedTimeS > 0) return <Verdict tone="warn" label="一部の可視区間でマージンが不足する見込み" detail={`可視時間の ${formatNumber((100 * s.closedTimeS) / s.contactTimeS, 0)} % で成立。レートを下げるか利得・電力を上げてください。`} />;
    return <Verdict tone="ng" label="設定条件では回線不成立の見込み" detail={`最良マージン ${formatNumber(s.bestMarginDb ?? Number.NaN, 1)} dB < ${req} dB`} />;
  }, [result]);

  const dateTag = startTime.toISOString().slice(0, 10);
  const downloadSamples = () => {
    if (!result) return;
    const headers = ["UTC", "elevation_deg", "range_km", "visible", "fspl_db", "gaseous_db", "rain_db", "cn0_dbhz", "ebn0_db", "margin_db", "max_rate_bps", "closed"];
    const rows = result.samples.filter((s) => s.visible).map((s) => [
      new Date(s.timeMs).toISOString(), s.elevationDeg.toFixed(3), s.rangeKm.toFixed(3), s.visible ? 1 : 0,
      s.fsplDb?.toFixed(3) ?? "", s.gaseousLossDb?.toFixed(3) ?? "", s.rainLossDb?.toFixed(3) ?? "", s.cn0DbHz?.toFixed(3) ?? "",
      s.ebN0Db?.toFixed(3) ?? "", s.marginDb?.toFixed(3) ?? "", s.maxDataRateBps?.toFixed(0) ?? "", s.closed ? 1 : 0,
    ]);
    downloadCSV(headers, rows, `link-budget-${dateTag}.csv`);
  };
  const downloadPasses = () => {
    if (!result) return;
    const headers = ["AOS(UTC)", "LOS(UTC)", "duration_s", "max_elevation_deg", "min_range_km", "min_margin_db", "max_margin_db", "closed_s", "fixed_rate_MB", "adaptive_MB"];
    const rows = result.summary.passes.map((p) => [
      new Date(p.startMs).toISOString(), new Date(p.endMs).toISOString(), p.durationS, p.maxElevationDeg.toFixed(2), p.minRangeKm.toFixed(1),
      p.minMarginDb.toFixed(2), p.maxMarginDb.toFixed(2), p.closedDurationS, (p.fixedRateVolumeBits / 8e6).toFixed(2), (p.adaptiveVolumeBits / 8e6).toFixed(2),
    ]);
    downloadCSV(headers, rows, `link-budget-passes-${dateTag}.csv`);
  };

  const setParam = (key: NumericKey, value: number) => setParams((prev) => ({ ...prev, [key]: value }));
  const directionLabel = params.direction === "downlink" ? "衛星 → 地上局" : "地上局 → 衛星";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <p className="shrink-0 px-3 pb-2 text-xs leading-relaxed text-fg-muted">
        衛星1機と地上局1局の通信時間とデータ量を概算します。アンテナ利得は一定とし、衛星の姿勢や他の電波との干渉は考慮しません。
      </p>
      <div className="analysis-toolbar">
        <label className="analysis-input-label">
          衛星:
          <select className="analysis-input" value={satellite?.id ?? ""} onChange={(e) => setSatelliteId(e.target.value)} style={{ minWidth: 200 }}>
            {satellites.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        <label className="analysis-input-label">
          地上局:
          <select className="analysis-input" value={stationIndex} onChange={(e) => { setStationIndex(Number(e.target.value)); setElevationMaskDeg(null); }}>
            {stations.map((s, i) => <option key={`${s.name}-${i}`} value={i}>{s.name}</option>)}
          </select>
        </label>
        <button onClick={run} className="analysis-primary-button">解析開始</button>
        {result && (
          <ReportDownloads png={() => downloadPNG(chartRef, `link-budget-${dateTag}.png`)} csv={downloadSamples} />
        )}
        {error && <span role="alert" className="analysis-error">{error}</span>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <AnalysisSplit result={result}>
          <section className="solar-panel">
            <div className="solar-panel-header">
              <div>
                <h4 className="solar-panel-title">回線諸元</h4>
                <div className="solar-panel-subtitle">構成例は初期値の投入用です。実機の値に置き換えてください。</div>
              </div>
            </div>
            <FormSection title="構成">
              <NumberField
                key={`mask-${stationIndex}`}
                id="lb-mask"
                label="最低仰角"
                unit="°"
                step={1}
                value={elevationMaskDeg ?? station?.minElevationDeg ?? 10}
                onChange={(v) => setElevationMaskDeg(v)}
                help="回線評価に使う仰角マスク。初期値は地上局の設定値。RF 回線では 5〜10° がよく使われます。"
              />
              <div className="solar-input-row">
                <HelpLabel label="構成例" htmlFor="lb-preset" />
                <select id="lb-preset" className="analysis-input solar-number-input" value={presetId} onChange={(e) => applyPreset(e.target.value)}>
                  {Object.entries(PRESETS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
                </select>
              </div>
              <div className="solar-input-row">
                <HelpLabel label="方向" htmlFor="lb-direction" help="幾何と大気損失は向きによらず同じです。表示ラベルと送受の割り当ての確認用。" />
                <select id="lb-direction" className="analysis-input solar-number-input" value={params.direction} onChange={(e) => setParams((prev) => ({ ...prev, direction: e.target.value as LinkBudgetParams["direction"] }))}>
                  <option value="downlink">ダウンリンク（衛星 → 地上局）</option>
                  <option value="uplink">アップリンク（地上局 → 衛星）</option>
                </select>
              </div>
            </FormSection>
            {FIELD_SECTIONS.map((section) => (
              <FormSection key={section.title} title={section.title === "送信側" ? `送信側（${params.direction === "downlink" ? "衛星" : "地上局"}）` : section.title === "受信側" ? `受信側（${params.direction === "downlink" ? "地上局" : "衛星"}）` : section.title}>
                {section.fields.map((f) => (
                  <NumberField
                    key={f.key}
                    id={`lb-${f.key}`}
                    label={f.label}
                    unit={f.unit}
                    help={f.help}
                    step={f.step}
                    value={(params[f.key] as number) / (f.scale ?? 1)}
                    onChange={(v) => setParam(f.key, v * (f.scale ?? 1))}
                  />
                ))}
              </FormSection>
            ))}
          </section>

          <div className="flex min-w-0 flex-col gap-3">
            {!result ? (
              <EmptyState title={`回線マージンの時系列（${directionLabel}）`}>
                開始時刻から {DURATION_HOURS} 時間を {STEP_SECONDS} 秒刻みで伝搬し、地上局の可視条件を満たす間の自由空間損失・大気ガス・降雨（ITU-R P.618/P.838）を含む Eb/N0 マージンを計算します。
                パスごとに回線成立時間と、固定レート／可変レートで送れるデータ量を集計します。
              </EmptyState>
            ) : (
              <>
                {stale && <PreviousResult />}
                {verdict}
                <KpiStrip items={kpis} />
                <ChartCard title={`Eb/N0 マージンと仰角（${result.label}）`} caption="UTC。線が途切れている区間は不可視。赤線が確保するマージン。">
                  <ReactECharts ref={chartRef} option={option!} notMerge style={{ height: 300, width: "100%" }} />
                </ChartCard>
                {peakLedger && (
                  <ChartCard title="回線計算表" caption="最高仰角の時刻と、可視中の最低仰角の時刻。">
                    <LedgerTable peak={peakLedger.peak} low={peakLedger.low} params={result.params} />
                  </ChartCard>
                )}
                <ChartCard title={`パス一覧（${result.summary.passes.length} パス）`} actions={<button onClick={downloadPasses} className="analysis-secondary-button">CSV保存</button>}>
                  <PassTable summary={result.summary} />
                </ChartCard>
                <p className="text-xs text-fg-subtle">
                  前提: 伝搬は SGP4、可視判定はここで指定した最低仰角と地上局の可視判定モード（衛星の視野・姿勢は使いません）。アンテナ利得は一定（指向誤差・パターンは「その他損失」に含める）。
                  大気損失は仰角 5° 未満でも 5° の値で評価します。雲・シンチレーション・干渉・ドップラー追従・ハンドオーバは含みません。
                  自由空間の回線式と降雨減衰（P.838-3 / P.618-14）は Orbital Engineering Lab（Apache-2.0）の実装を移植しています。
                </p>
              </>
            )}
          </div>
        </AnalysisSplit>
      </div>
    </div>
  );
}

function LedgerTable({ peak, low, params }: { peak: { sample: LinkBudgetSample; ledger: ReturnType<typeof computeLinkLedger> }; low: { sample: LinkBudgetSample; ledger: ReturnType<typeof computeLinkLedger> }; params: LinkBudgetParams }) {
  const rows: Array<[string, (l: ReturnType<typeof computeLinkLedger>, s: LinkBudgetSample) => string]> = [
    ["時刻（UTC）", (_l, s) => formatUtcHHMM(s.timeMs)],
    ["仰角 [°]", (_l, s) => formatNumber(s.elevationDeg, 1)],
    ["スラントレンジ [km]", (_l, s) => formatNumber(s.rangeKm, 0)],
    ["送信電力 [dBW]", () => formatNumber(10 * Math.log10(params.txPowerW), 2)],
    ["EIRP [dBW]", (l) => formatNumber(l.eirpDbw, 2)],
    ["自由空間損失 [dB]", (l) => formatNumber(l.fsplDb, 2)],
    ["大気ガス損失 [dB]", (l) => formatNumber(l.gaseousLossDb, 2)],
    ["降雨減衰 [dB]", (l) => formatNumber(l.rainLossDb, 2)],
    ["その他損失 [dB]", () => formatNumber(params.miscLossDb, 2)],
    ["受信 G/T [dB/K]", (l) => formatNumber(l.gOverTDbK, 2)],
    ["受信電力 [dBW]", (l) => formatNumber(l.receivedPowerDbw, 2)],
    ["C/N0 [dBHz]", (l) => formatNumber(l.cn0DbHz, 2)],
    ["Eb/N0 [dB]", (l) => formatNumber(l.ebN0Db, 2)],
    ["所要 Eb/N0 [dB]", () => formatNumber(params.requiredEbN0Db, 2)],
    ["マージン [dB]", (l) => formatNumber(l.marginDb, 2)],
    ["最大データレート", (l) => formatRate(l.maxDataRateBps)],
  ];
  const cell = "px-2 py-1 text-right tabular-nums";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[360px] border-collapse text-[0.8125rem]">
        <thead>
          <tr className="border-b border-line text-xs text-fg-muted">
            <th className="px-2 py-1 text-left font-medium">項目</th>
            <th className={`${cell} font-medium`}>最高仰角</th>
            <th className={`${cell} font-medium`}>最低仰角</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, f]) => (
            <tr key={label} className="border-b border-line last:border-b-0">
              <td className="px-2 py-1 text-fg">{label}</td>
              <td className={cell}>{f(peak.ledger, peak.sample)}</td>
              <td className={cell}>{f(low.ledger, low.sample)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PassTable({ summary }: { summary: LinkBudgetSummary }) {
  const cell = "px-2 py-1.5 text-right tabular-nums";
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full min-w-[620px] border-collapse text-[0.8125rem]">
        <thead>
          <tr className="border-b border-line text-xs text-fg-muted">
            <th className="px-2 py-1.5 text-left font-medium">AOS（UTC）</th>
            <th className={`${cell} font-medium`}>時間</th>
            <th className={`${cell} font-medium`}>最大仰角</th>
            <th className={`${cell} font-medium`}>最小マージン</th>
            <th className={`${cell} font-medium`}>成立時間</th>
            <th className={`${cell} font-medium`}>固定レート</th>
            <th className={`${cell} font-medium`}>可変レート</th>
          </tr>
        </thead>
        <tbody>
          {summary.passes.map((p) => (
            <tr key={p.startMs} className="border-b border-line last:border-b-0">
              <td className="px-2 py-1.5 text-fg">{new Date(p.startMs).toISOString().slice(5, 16).replace("T", " ")}</td>
              <td className={cell}>{formatNumber(p.durationS / 60, 1)} 分</td>
              <td className={cell}>{formatNumber(p.maxElevationDeg, 1)}°</td>
              <td className={cell}>{formatNumber(p.minMarginDb, 1)} dB</td>
              <td className={cell}>{formatNumber(p.closedDurationS / 60, 1)} 分</td>
              <td className={cell}>{formatDataVolume(p.fixedRateVolumeBits)}</td>
              <td className={cell}>{formatDataVolume(p.adaptiveVolumeBits)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
