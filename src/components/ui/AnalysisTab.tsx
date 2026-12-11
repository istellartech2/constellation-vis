import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useState, useRef, type Dispatch, type SetStateAction } from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Radio, Globe2, Rocket, Sun, Columns3, Calculator, SignalHigh, ShieldAlert, Waypoints, Search, ChevronRight, X } from "lucide-react";
import StationAccessAnalysis from "../analysis/StationAccessAnalysis";
import GlobalAccessAnalysis from "../analysis/GlobalAccessAnalysis";
import OrbitMaintenanceAnalysis from "../analysis/OrbitMaintenanceAnalysis";
import SolarImpactAnalysis from "../analysis/SolarImpactAnalysis";
import IslRoutingAnalysis from "../analysis/IslRoutingAnalysis";
import PanelSection from "./PanelSection";
import EntryButton from "./EntryButton";
import { matchingAnalyses, missingInput, type AnalysisType } from "./analysisMenu";
export type { AnalysisType } from "./analysisMenu";
import type { SatelliteFovCriteria } from "../../lib/visibility";
import type { SatelliteSpec } from "../../lib/satellites";
import type { SatelliteAttitudeSettings, SolarArrayType } from "../../lib/attitude/types";
import { parseGroundStationsToml } from "../../lib/config";
import type { IslSettings, IslShellRange } from "../../lib/isl/types";

import { type ComparisonDocument, type ComparisonScenario } from "../../lib/constellationComparison";
const ConstellationComparisonAnalysis = lazy(() => import("../analysis/ConstellationComparisonAnalysis"));
const OrbitalCalculator = lazy(() => import("../analysis/OrbitalCalculator"));
const LinkBudgetAnalysis = lazy(() => import("../analysis/LinkBudgetAnalysis"));
const ConjunctionAnalysis = lazy(() => import("../analysis/ConjunctionAnalysis"));

interface Props {
  comparison: ComparisonDocument;
  setComparison: Dispatch<SetStateAction<ComparisonDocument>>;
  onEditScenario: () => void;
  onEditLinks: () => void;
  onComparisonPreview: (scenario: ComparisonScenario, timestampMs: number, fov: SatelliteFovCriteria | null) => void;
  satText: string;
  constText: string;
  gsText: string;
  startTime: Date;
  /** Shared satellite sensor FOV (通信タブ › 衛星の姿勢とセンサ), used by 地上局アクセス設計. */
  fovConeHalfAngleDeg: number;
  fovConeAlongTrackDeg: number;
  fovConeCrossTrackDeg: number;
  /** The currently active (committed) satellite array — matches islShellRanges exactly. */
  satellites: SatelliteSpec[];
  islSettings: IslSettings;
  islShellRanges: IslShellRange[];
  /** Global satellite attitude law (通信タブ › 姿勢); used by 地上局アクセス設計 and 日照・電力成立性評価, which apply each satellite's shell / satellite override on top. */
  attitude?: SatelliteAttitudeSettings;
  /** 地上局アクセス設計 「衛星の視野も可視条件に加える」 (remembered with the view) and its change handler. */
  stationAccessUseSatelliteFov?: boolean;
  onStationAccessUseSatelliteFovChange?: (on: boolean) => void;
  /** Global solar panel type (shared with the 3D model) and its change handler. */
  solarArrayType?: SolarArrayType;
  onSolarArrayTypeChange?: (type: SolarArrayType) => void;
  /** Satellite selected in 3D (index into satellites-then-constellation order), default for the power analysis. */
  selectedSatelliteIndex?: number | null;
  onAnalysisStart?: () => void;
  onAnalysisEnd?: () => void;
  /** External request to open a specific analysis modal (e.g. from the 通信 tab's result card). */
  requestedAnalysis?: { type: AnalysisType; nonce: number } | null;
  /** Called once the requested analysis has been opened, so the parent can clear the request. */
  onRequestedAnalysisHandled?: () => void;
}

const icons = {
  "コンステレーション設計比較": Columns3,
  "地上局アクセス設計": Radio,
  "全球アクセス設計": Globe2,
  "軌道寿命・推進剤設計": Rocket,
  "日照・電力成立性評価": Sun,
  "ISL経路タイムライン解析": Waypoints,
  "軌道計算機": Calculator,
  "RF回線設計": SignalHigh,
  "近接接近評価": ShieldAlert,
};

export default function AnalysisTab({
  comparison,
  setComparison,
  onComparisonPreview,
  onEditScenario,
  onEditLinks,
  satText,
  constText,
  gsText,
  startTime,
  fovConeHalfAngleDeg,
  fovConeAlongTrackDeg,
  fovConeCrossTrackDeg,
  satellites,
  islSettings,
  islShellRanges,
  attitude,
  stationAccessUseSatelliteFov,
  onStationAccessUseSatelliteFovChange,
  solarArrayType,
  onSolarArrayTypeChange,
  selectedSatelliteIndex,
  onAnalysisStart,
  onAnalysisEnd,
  requestedAnalysis,
  onRequestedAnalysisHandled,
}: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [analysisType, setAnalysisType] = useState<AnalysisType>("");

  function handleAnalysisClick(type: AnalysisType) {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAnalysisType(type);
    setAnalysisOpen(true);
    onAnalysisStart?.();
  }

  const [handledRequest, setHandledRequest] = useState<typeof requestedAnalysis>(null);
  if (requestedAnalysis !== handledRequest) {
    setHandledRequest(requestedAnalysis);
    if (requestedAnalysis?.type) {
      setAnalysisType(requestedAnalysis.type);
      setAnalysisOpen(true);
    }
  }
  // Effect Events read the latest parent callbacks without reopening the modal
  // when callback identities change. Local state is synchronized before paint.
  const acknowledgeRequest = useEffectEvent(() => {
    onAnalysisStart?.();
    onRequestedAnalysisHandled?.();
  });
  useEffect(() => {
    if (requestedAnalysis?.type) acknowledgeRequest();
  }, [requestedAnalysis]);

  function handleAnalysisClose() {
    setAnalysisOpen(false);
    setAnalysisType("");
    onAnalysisEnd?.();
  }

  const groundStations = useMemo(() => (gsText ? parseGroundStationsToml(gsText) : []), [gsText]);

  const [query, setQuery] = useState("");
  const groups = useMemo(() => matchingAnalyses(query), [query]);
  const missing = missingInput(analysisType, satellites.length, groundStations.length, islSettings);
  const needsLinks = analysisType === "ISL経路タイムライン解析" && satellites.length > 0;
  const renderAnalysisComponent = () => {
    if (missing) return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
        <p className="text-sm text-fg">{missing}</p>
        <button className="analysis-primary-button" onClick={() => {
          handleAnalysisClose();
          if (needsLinks) onEditLinks();
          else onEditScenario();
        }}>
          {needsLinks ? "衛星間リンクを設定" : "シナリオを編集"}
        </button>
      </div>
    );
    switch (analysisType) {
      case "コンステレーション設計比較":
        return <Suspense fallback={<p className="p-4">比較画面を読み込み中…</p>}>
          <ConstellationComparisonAnalysis satText={satText} constText={constText} gsText={gsText}
            sceneFov={{ halfAngleDeg: fovConeHalfAngleDeg, alongTrackDeg: fovConeAlongTrackDeg, crossTrackDeg: fovConeCrossTrackDeg }}
            doc={comparison} setDoc={setComparison} onEditScenario={() => { handleAnalysisClose(); onEditScenario(); }} onPreview={(scenario, timestampMs) => { onComparisonPreview(scenario, timestampMs, comparison.conditions.fov); handleAnalysisClose(); }} />
        </Suspense>;
      case "地上局アクセス設計":
        return <StationAccessAnalysis
          satText={satText}
          constText={constText}
          gsText={gsText}
          startTime={startTime}
          fovHalfAngleDeg={fovConeHalfAngleDeg}
          fovAlongTrackDeg={fovConeAlongTrackDeg}
          fovCrossTrackDeg={fovConeCrossTrackDeg}
          attitude={attitude}
          useSatelliteFov={stationAccessUseSatelliteFov}
          onUseSatelliteFovChange={onStationAccessUseSatelliteFovChange}
        />;
      case "全球アクセス設計":
        return <GlobalAccessAnalysis
          satText={satText}
          constText={constText}
          startTime={startTime}
        />;
      case "軌道寿命・推進剤設計":
        return <OrbitMaintenanceAnalysis
          satText={satText}
          constText={constText}
          startTime={startTime}
        />;
      case "日照・電力成立性評価":
        return <SolarImpactAnalysis
          satText={satText}
          constText={constText}
          startTime={startTime}
          attitude={attitude}
          groundStations={groundStations}
          solarArrayType={solarArrayType}
          onSolarArrayTypeChange={onSolarArrayTypeChange}
          selectedSatelliteIndex={selectedSatelliteIndex}
        />;
      case "ISL経路タイムライン解析":
        return <IslRoutingAnalysis
          satellites={satellites}
          islSettings={islSettings}
          islShellRanges={islShellRanges}
          startTime={startTime}
        />;
      case "軌道計算機":
        return <Suspense fallback={<p className="p-4">読み込み中…</p>}><OrbitalCalculator /></Suspense>;
      case "RF回線設計":
        return <Suspense fallback={<p className="p-4">読み込み中…</p>}>
          <LinkBudgetAnalysis satText={satText} constText={constText} gsText={gsText} startTime={startTime} />
        </Suspense>;
      case "近接接近評価":
        return <Suspense fallback={<p className="p-4">読み込み中…</p>}>
          <ConjunctionAnalysis satText={satText} constText={constText} startTime={startTime} />
        </Suspense>;
      default:
        return null;
    }
  };

  return (
    <>
      <div className="mb-3 space-y-2">
        <label className="relative block">
          <Search className="absolute left-3 top-3 size-4 text-fg-muted" aria-hidden />
          <input type="search" data-slot="search" aria-label="解析を検索" placeholder="目的や用語で検索（例 通信、燃料）"
            className="h-10 w-full rounded-lg border border-line-strong bg-sunken pl-9 pr-3 text-[13px]"
            value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <p className="text-xs text-fg-muted">シナリオの衛星 {satellites.length.toLocaleString()} 機 ・ 地上局 {groundStations.length} 局</p>
      </div>
      {groups.map(({ title, tools }) => (
        <PanelSection key={title} title={title}>
          {tools.map(tool => {
            const Icon = icons[tool.name];
            const hint = missingInput(tool.name, satellites.length, groundStations.length, islSettings);
            return (
              <EntryButton key={tool.name} icon={<Icon className="size-4" />} title={tool.name}
                subtitle={tool.question} hint={hint} badge={<ChevronRight className="size-4 text-fg-muted" />}
                onClick={() => handleAnalysisClick(tool.name)} />
            );
          })}
        </PanelSection>
      ))}
      {!groups.length && (
        <div className="py-6 text-center text-sm text-fg-muted" role="status">
          該当する解析はありません
          <button type="button" data-slot="button" className="mx-auto mt-3 block text-brand-text" onClick={() => setQuery("")}>すべて表示</button>
        </div>
      )}
      <Dialog open={analysisOpen} onOpenChange={(next) => { if (!next) handleAnalysisClose(); }}>
        <DialogContent className="analysis-modal gap-0" showCloseButton={false} aria-describedby={undefined}
          onOpenAutoFocus={(e) => { e.preventDefault(); titleRef.current?.focus(); }}
          onCloseAutoFocus={(e) => { if (openerRef.current?.isConnected) { e.preventDefault(); openerRef.current.focus(); } }}
          onInteractOutside={(e) => e.preventDefault()}>
          <div className="analysis-modal-header shrink-0">
            <DialogTitle ref={titleRef} tabIndex={-1} className="flex min-w-0 items-center gap-2 text-base outline-none">
              {analysisType && <ToolIcon type={analysisType} />}
              {analysisType}
            </DialogTitle>
            <button type="button" onClick={handleAnalysisClose} aria-label="解析を閉じる" className="analysis-close-button"><X className="size-5" /></button>
          </div>
          <div className="min-h-0 flex-1">{analysisOpen && renderAnalysisComponent()}</div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function ToolIcon({ type }: { type: Exclude<AnalysisType, ""> }) {
  const Icon = icons[type];
  return <Icon className="size-5 shrink-0 text-brand-text" aria-hidden />;
}
