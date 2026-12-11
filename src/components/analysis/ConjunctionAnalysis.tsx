// 近接接近評価: 読み込んだ衛星どうしの最接近（TCA）を探し、ミス距離と
// 2 次元衝突確率で並べる。計算は src/lib/conjunction.ts。
import { useMemo, useRef, useState } from "react";
import ReactECharts from "echarts-for-react";
import type * as satellite from "satellite.js";
import { useSatelliteChoices } from "./utils/useSatelliteChoices";
import { toSatrec } from "../../lib/satellites";
import {
  altitudeBandsOverlap,
  assessConjunction,
  sampleStates,
  screenSampledPair,
  type CloseApproach,
  type ConjunctionAssessment,
  type SampledStates,
  type Vec3,
} from "../../lib/conjunction";
import { AnalysisSplit, PreviousResult, BusyOverlay, ChartCard, EmptyState, KpiStrip, Verdict, type Kpi } from "./AnalysisLayout";
import { FormSection, NumberField } from "./FormFields";
import { baseOption, formatNumber, gridBase, timeAxis, tooltipBase, valueAxis } from "./utils/chartBase";
import { useChartTheme } from "./utils/chartTheme";
import { downloadCSV } from "./utils/downloadUtils";

interface Props {
  satText: string;
  constText: string;
  startTime: Date;
}

type Mode = "primary" | "all";

/** 全ペア探索で扱う最大機数（状態列のメモリと時間の上限）。 */
const MAX_ALL_PAIRS_SATELLITES = 400;
/** 一般的な回避判断の目安（運用者・機関で異なる）。 */
const PC_RED = 1e-4;
const PC_YELLOW = 1e-5;

interface Settings {
  durationHours: number;
  stepS: number;
  thresholdKm: number;
  hardBodyRadiusM: number;
  primarySigma: Vec3;
  secondarySigma: Vec3;
}

const DEFAULT_SETTINGS: Settings = {
  durationHours: 24,
  stepS: 30,
  thresholdKm: 20,
  hardBodyRadiusM: 10,
  primarySigma: [50, 200, 50],
  secondarySigma: [100, 1000, 100],
};

interface Event {
  primaryLabel: string;
  secondaryLabel: string;
  approach: CloseApproach;
  assessment: ConjunctionAssessment | null;
  error?: string;
}

function formatPc(pc: number | undefined): string {
  if (pc === undefined || !Number.isFinite(pc)) return "—";
  if (pc === 0) return "< 1e-30";
  return pc.toExponential(2);
}

function pcTone(pc: number | undefined): "ok" | "warn" | "ng" {
  if (pc === undefined) return "ok";
  return pc >= PC_RED ? "ng" : pc >= PC_YELLOW ? "warn" : "ok";
}

export default function ConjunctionAnalysis({ satText, constText, startTime }: Props) {
  const satellites = useSatelliteChoices(satText, constText, "empty");
  const [mode, setMode] = useState<Mode>("primary");
  const [primaryId, setPrimaryId] = useState(() => satellites[0]?.id ?? "");
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [events, setEvents] = useState<Event[] | null>(null);
  const [runInfo, setRunInfo] = useState<{ primaryId: string; pairs: number; skipped: number; mode: Mode; settings: Settings } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const cancelRef = useRef(false);
  const theme = useChartTheme();

  const primary = satellites.find((s) => s.id === primaryId) ?? satellites[0];
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings((prev) => ({ ...prev, [key]: value }));
  const updateSigma = (which: "primarySigma" | "secondarySigma", index: number, value: number) =>
    setSettings((prev) => {
      const next = [...prev[which]] as Vec3;
      next[index] = value;
      return { ...prev, [which]: next };
    });

  const run = async () => {
    setError("");
    const s = settings;
    const invalid = [s.durationHours, s.stepS, s.thresholdKm, s.hardBodyRadiusM, ...s.primarySigma, ...s.secondarySigma].some((v) => !(Number.isFinite(v) && v > 0));
    if (invalid) {
      setError("入力はすべて正の値にしてください。");
      return;
    }
    if (s.durationHours > 24 * 7) {
      setError("期間は 7 日（168 時間）以内にしてください。");
      return;
    }
    if (satellites.length < 2) {
      setError("衛星が 2 機以上必要です。");
      return;
    }
    if (mode === "all" && satellites.length > MAX_ALL_PAIRS_SATELLITES) {
      setError(`全ペア探索は ${MAX_ALL_PAIRS_SATELLITES} 機までです（現在 ${satellites.length} 機）。「選択した衛星と他の全衛星」を使ってください。`);
      return;
    }
    cancelRef.current = false;
    setProgress(0);
    setEvents(null);
    try {
      const startMs = startTime.getTime();
      const durationS = s.durationHours * 3600;
      const options = { startMs, durationS, stepS: s.stepS, thresholdKm: s.thresholdKm };
      const recs: satellite.SatRec[] = satellites.map((item) => toSatrec(item.spec));
      const samples: Array<SampledStates | null> = recs.map(() => null);
      const samplesOf = (i: number) => (samples[i] ??= sampleStates(recs[i], startMs, durationS, s.stepS));
      const pairs: Array<[number, number]> = [];
      if (mode === "primary") {
        const p = satellites.findIndex((x) => x.id === primary?.id);
        for (let j = 0; j < satellites.length; j += 1) if (j !== p) pairs.push([p, j]);
      } else {
        for (let i = 0; i < satellites.length; i += 1) for (let j = i + 1; j < satellites.length; j += 1) pairs.push([i, j]);
      }
      const found: Event[] = [];
      let skipped = 0;
      let lastYield = performance.now();
      for (let n = 0; n < pairs.length; n += 1) {
        const [i, j] = pairs[n];
        if (!altitudeBandsOverlap(recs[i], recs[j], s.thresholdKm)) {
          skipped += 1;
        } else {
          for (const approach of screenSampledPair(recs[i], samplesOf(i), recs[j], samplesOf(j), options)) {
            let assessment: ConjunctionAssessment | null = null;
            let err: string | undefined;
            try {
              assessment = assessConjunction({ approach, primarySigmaRicM: s.primarySigma, secondarySigmaRicM: s.secondarySigma, combinedHardBodyRadiusM: s.hardBodyRadiusM });
            } catch (e) {
              err = e instanceof Error ? e.message : String(e);
            }
            found.push({ primaryLabel: satellites[i].label, secondaryLabel: satellites[j].label, approach, assessment, error: err });
          }
        }
        if (performance.now() - lastYield > 40) {
          setProgress((n + 1) / pairs.length);
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
          if (cancelRef.current) return;
        }
      }
      found.sort((a, b) => (b.assessment?.probability ?? -1) - (a.assessment?.probability ?? -1) || a.approach.missDistanceKm - b.approach.missDistanceKm);
      setEvents(found);
      setRunInfo({ primaryId, pairs: pairs.length, skipped, mode, settings: s });
    } catch (e) {
      setError(e instanceof Error ? e.message : "解析エラーが発生しました");
    } finally {
      setProgress(null);
    }
  };

  const kpis: Kpi[] = useMemo(() => {
    if (!events || !runInfo) return [];
    const minMiss = events.reduce((m, e) => Math.min(m, e.approach.missDistanceKm), Infinity);
    const maxPc = events.reduce((m, e) => Math.max(m, e.assessment?.probability ?? 0), 0);
    const red = events.filter((e) => (e.assessment?.probability ?? 0) >= PC_RED).length;
    return [
      { label: "接近イベント", value: String(events.length), unit: "件", hint: `閾値 ${runInfo.settings.thresholdKm} km 未満` },
      { label: "最小ミス距離", value: events.length ? formatNumber(minMiss, 3) : "—", unit: events.length ? "km" : undefined },
      { label: "最大衝突確率", value: events.length ? formatPc(maxPc) : "—", tone: events.length ? pcTone(maxPc) : undefined },
      { label: `Pc ≥ ${PC_RED.toExponential(0)}`, value: String(red), unit: "件", tone: red > 0 ? "ng" : "ok" },
    ];
  }, [events, runInfo]);

  const option = useMemo(() => {
    if (!events || events.length === 0) return null;
    const data = events.map((e) => ({ value: [e.approach.tcaMs, Number(e.approach.missDistanceKm.toFixed(4))], itemStyle: { color: pcTone(e.assessment?.probability) === "ng" ? theme.danger : pcTone(e.assessment?.probability) === "warn" ? theme.warning : theme.series[0] }, name: `${e.primaryLabel} × ${e.secondaryLabel}`, pc: e.assessment?.probability }));
    return {
      ...baseOption(theme),
      grid: gridBase(),
      tooltip: {
        ...tooltipBase(theme, "item"),
        formatter: (p: { data: { name: string; value: [number, number]; pc?: number } }) =>
          `${p.data.name}<br/>TCA ${new Date(p.data.value[0]).toISOString().slice(0, 19).replace("T", " ")} UTC<br/>ミス距離 ${formatNumber(p.data.value[1], 3)} km<br/>Pc ${formatPc(p.data.pc)}`,
      },
      xAxis: timeAxis(theme),
      yAxis: valueAxis(theme, { name: "ミス距離 [km]", type: "log", min: (v: { min: number }) => 10 ** Math.floor(Math.log10(Math.max(v.min, 1e-3))) }),
      series: [{ type: "scatter", symbolSize: 9, data }],
    };
  }, [events, theme]);

  const verdict = useMemo(() => {
    if (!events || !runInfo) return null;
    if (events.length === 0) return <Verdict tone="ok" label={`${runInfo.settings.thresholdKm} km 未満の接近はありません`} detail={`${runInfo.pairs} 組を探索（高度帯が離れた ${runInfo.skipped} 組は省略）`} />;
    const maxPc = events[0].assessment?.probability ?? 0;
    const tone = pcTone(maxPc);
    const label = tone === "ng" ? "衝突確率が回避判断の目安を超える接近があります" : tone === "warn" ? "注意が必要な接近があります" : "衝突確率は目安を下回っています";
    return <Verdict tone={tone} label={label} detail={`最大 Pc ${formatPc(maxPc)}（目安: ${PC_YELLOW.toExponential(0)} 注意 / ${PC_RED.toExponential(0)} 回避検討）`} />;
  }, [events, runInfo]);

  const downloadEvents = () => {
    if (!events) return;
    const headers = ["TCA(UTC)", "primary", "secondary", "miss_km", "radial_km", "intrack_km", "crosstrack_km", "rel_speed_km_s", "approach_angle_deg", "sigma_major_m", "sigma_minor_m", "pc", "pc_max"];
    const rows = events.map((e) => [
      new Date(e.approach.tcaMs).toISOString(), e.primaryLabel, e.secondaryLabel, e.approach.missDistanceKm.toFixed(4),
      e.assessment?.geometry.missRicKm[0].toFixed(4) ?? "", e.assessment?.geometry.missRicKm[1].toFixed(4) ?? "", e.assessment?.geometry.missRicKm[2].toFixed(4) ?? "",
      e.approach.relativeSpeedKmS.toFixed(4), e.assessment?.geometry.approachAngleDeg.toFixed(2) ?? "",
      e.assessment?.sigmaMajorM.toFixed(2) ?? "", e.assessment?.sigmaMinorM.toFixed(2) ?? "",
      e.assessment ? e.assessment.probability.toExponential(4) : "", e.assessment ? e.assessment.maxProbability.toExponential(4) : "",
    ]);
    downloadCSV(headers, rows, `conjunction-${startTime.toISOString().slice(0, 10)}.csv`);
  };

  const busy = progress !== null;
  const sigmaLabels = ["半径方向", "進行方向", "軌道面直交"];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="analysis-toolbar">
        <label className="analysis-input-label">
          対象:
          <select className="analysis-input" value={mode} onChange={(e) => setMode(e.target.value as Mode)} disabled={busy}>
            <option value="primary">選択した衛星と他の全衛星</option>
            <option value="all">全ペア（{MAX_ALL_PAIRS_SATELLITES} 機まで）</option>
          </select>
        </label>
        {mode === "primary" && (
          <label className="analysis-input-label">
            主衛星:
            <select className="analysis-input" value={primary?.id ?? ""} onChange={(e) => setPrimaryId(e.target.value)} disabled={busy} style={{ minWidth: 200 }}>
              {satellites.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
        )}
        <button onClick={run} disabled={busy} className="analysis-primary-button">{busy ? "解析中..." : "解析開始"}</button>
        {events && events.length > 0 && <button onClick={downloadEvents} className="analysis-secondary-button">CSV保存</button>}
        {error && <span role="alert" className="analysis-error">{error}</span>}
      </div>

      <div className="relative min-h-0 flex-1">
        {busy && <BusyOverlay progress={progress} onCancel={() => { cancelRef.current = true; setProgress(null); }} />}
        <div className="h-full overflow-y-auto p-3">
          <AnalysisSplit result={events}>
            <section className="solar-panel">
              <div className="solar-panel-header">
                <div>
                  <h4 className="solar-panel-title">探索条件</h4>
                  <div className="solar-panel-subtitle">{satellites.length} 機から、指定距離より近づく衛星の組を探します。</div>
                </div>
              </div>
              <FormSection title="探索">
                <NumberField id="cj-duration" label="期間" unit="時間" step={1} value={settings.durationHours} onChange={(v) => update("durationHours", v)} />
                <NumberField id="cj-step" label="粗探索の刻み" unit="s" step={5} value={settings.stepS} onChange={(v) => update("stepS", v)} help="相対距離の変化率の符号が変わる区間を探す刻み。短いほど見逃しにくく遅い。30 s 以下を推奨。" />
                <NumberField id="cj-threshold" label="報告するミス距離" unit="km" step={1} value={settings.thresholdKm} onChange={(v) => update("thresholdKm", v)} />
              </FormSection>
              <FormSection title="衝突確率（2D Pc）" note={`位置の不確かさは各衛星の RIC（半径・進行・軌道面直交）1σ を対角で与えます。判定の目安: Pc ≥ ${PC_YELLOW.toExponential(0)} 注意、≥ ${PC_RED.toExponential(0)} 回避検討。`}>
                <NumberField id="cj-hbr" label="衝突半径（主＋副）" unit="m" step={1} value={settings.hardBodyRadiusM} onChange={(v) => update("hardBodyRadiusM", v)} help="2 機の外接球半径の和（hard-body radius）。" />
                {sigmaLabels.map((label, i) => (
                  <NumberField key={`p-${i}`} id={`cj-ps-${i}`} label={`主衛星 1σ ${label}`} unit="m" step={10} value={settings.primarySigma[i]} onChange={(v) => updateSigma("primarySigma", i, v)} />
                ))}
                {sigmaLabels.map((label, i) => (
                  <NumberField key={`s-${i}`} id={`cj-ss-${i}`} label={`副衛星 1σ ${label}`} unit="m" step={10} value={settings.secondarySigma[i]} onChange={(v) => updateSigma("secondarySigma", i, v)} help={i === 1 ? "TLE 由来の位置は進行方向に数百 m〜数 km の誤差があり得ます。自機の GNSS 軌道決定なら数十 m 以下。" : undefined} />
                ))}
              </FormSection>
            </section>

            <div className="flex min-w-0 flex-col gap-3">
              {!events ? (
                <EmptyState title="近接接近（コンジャンクション）の探索">
                  開始時刻から指定期間、{mode === "primary" ? "選択した衛星と他の全衛星" : "読み込んだ全衛星の全ペア"}について最接近時刻（TCA）を探し、ミス距離・RIC 成分・相対速度と、
                  遭遇面での 2 次元衝突確率（Pc）を計算します。コンステレーション内の軌道面交差での最小離隔の確認や、投入直後の分離計画の確認に使えます。
                </EmptyState>
              ) : (
                <>
                  {runInfo && (mode !== runInfo.mode || settings !== runInfo.settings ||
                    (mode === "primary" && primaryId !== runInfo.primaryId)) && <PreviousResult />}
                  {verdict}
                  <KpiStrip items={kpis} />
                  {option && (
                    <ChartCard title="TCA とミス距離" caption="UTC。色は Pc（赤: 回避検討、黄: 注意）。縦軸は対数。">
                      <ReactECharts option={option} notMerge style={{ height: 260, width: "100%" }} />
                    </ChartCard>
                  )}
                  {events.length > 0 && (
                    <ChartCard title={`接近イベント（${events.length} 件、Pc の高い順）`}>
                      <EventTable events={events} />
                    </ChartCard>
                  )}
                  <p className="text-xs text-fg-subtle">
                    前提: TEME 系の SGP4 伝搬で、TCA は相対距離の変化率がゼロになる時刻を 1 ms まで二分探索。共分散は RIC 対角の一定値（相関・時間発展・速度不確かさなし）、
                    Pc は遭遇面で短時間遭遇（直線相対運動）を仮定した 2 次元積分です。「最大 Pc」は共分散を一様に拡大縮小したときの最大値（不確かさが不明なときの上限の目安）。
                    教育・概念設計用で、運用のスクリーニングや回避判断の代替ではありません。遭遇面と Pc の定式化は Orbital Engineering Lab（Apache-2.0）の実装を移植しています。
                  </p>
                </>
              )}
            </div>
          </AnalysisSplit>
        </div>
      </div>
    </div>
  );
}

function EventTable({ events }: { events: Event[] }) {
  const cell = "px-2 py-1.5 text-right tabular-nums";
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full min-w-[760px] border-collapse text-[0.8125rem]">
        <thead>
          <tr className="border-b border-line text-xs text-fg-muted">
            <th className="px-2 py-1.5 text-left font-medium">TCA（UTC）</th>
            <th className="px-2 py-1.5 text-left font-medium">組み合わせ</th>
            <th className={`${cell} font-medium`}>ミス距離</th>
            <th className={`${cell} font-medium`}>R / I / C</th>
            <th className={`${cell} font-medium`}>相対速度</th>
            <th className={`${cell} font-medium`}>Pc</th>
            <th className={`${cell} font-medium`}>最大 Pc</th>
          </tr>
        </thead>
        <tbody>
          {events.slice(0, 500).map((e, i) => {
            const ric = e.assessment?.geometry.missRicKm;
            const tone = pcTone(e.assessment?.probability);
            return (
              <tr key={`${e.approach.tcaMs}-${i}`} className="border-b border-line last:border-b-0">
                <td className="px-2 py-1.5 text-fg">{new Date(e.approach.tcaMs).toISOString().slice(5, 19).replace("T", " ")}</td>
                <td className="max-w-[16rem] truncate px-2 py-1.5 text-fg" title={`${e.primaryLabel} × ${e.secondaryLabel}`}>{e.primaryLabel} × {e.secondaryLabel}</td>
                <td className={cell}>{formatNumber(e.approach.missDistanceKm * 1000, 0)} m</td>
                <td className={cell}>{ric ? ric.map((x) => formatNumber(x, 2)).join(" / ") : "—"} km</td>
                <td className={cell}>{formatNumber(e.approach.relativeSpeedKmS, 2)} km/s</td>
                <td className={`${cell} ${tone === "ng" ? "text-danger" : tone === "warn" ? "text-warning" : ""}`} title={e.error}>{formatPc(e.assessment?.probability)}</td>
                <td className={cell}>{formatPc(e.assessment?.maxProbability)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {events.length > 500 && <p className="px-2 py-1 text-xs text-fg-subtle">先頭 500 件を表示（全件は CSV 保存）。</p>}
    </div>
  );
}
