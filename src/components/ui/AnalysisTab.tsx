import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useState, useRef, type Dispatch, type SetStateAction } from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Radio, Globe2, Rocket, Sun, Columns3, Calculator, SignalHigh, ShieldAlert } from "lucide-react";
import StationAccessAnalysis from "../analysis/StationAccessAnalysis";
import GlobalAccessAnalysis from "../analysis/GlobalAccessAnalysis";
import OrbitMaintenanceAnalysis from "../analysis/OrbitMaintenanceAnalysis";
import SolarImpactAnalysis from "../analysis/SolarImpactAnalysis";
import IslRoutingAnalysis from "../analysis/IslRoutingAnalysis";
import PanelSection from "./PanelSection";
import EntryButton from "./EntryButton";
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

export type AnalysisType =
  | "コンステレーション設計比較"
  | "地上局アクセス設計"
  | "全球アクセス設計"
  | "軌道寿命・推進剤設計"
  | "日照・電力成立性評価"
  | "ISL経路タイムライン解析"
  | "軌道計算機"
  | "RF回線設計"
  | "近接接近評価"
  | "";

export default function AnalysisTab({
  comparison,
  setComparison,
  onComparisonPreview,
  onEditScenario,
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

  const renderAnalysisComponent = () => {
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
      <PanelSection title="構想・比較" icon={<Columns3 />}>
        <EntryButton icon={<Columns3 className="h-4 w-4" />} title="コンステレーション設計比較"
          subtitle="地点・地域の要求達成率を同じ条件で比較・保存" onClick={() => handleAnalysisClick("コンステレーション設計比較")} />
      </PanelSection>
      <PanelSection title="通信・アクセス" icon={<Radio />}>
        <EntryButton
          icon={<Radio className="h-4 w-4" />}
          title="地上局アクセス設計"
          subtitle="衛星と地上局が見通せる時間帯を可視化"
          onClick={() => handleAnalysisClick("地上局アクセス設計")}
        />
        <EntryButton
          icon={<Globe2 className="h-4 w-4" />}
          title="全球アクセス設計"
          subtitle="選択した経線上の緯度別アクセスを評価"
          onClick={() => handleAnalysisClick("全球アクセス設計")}
        />
        <EntryButton
          icon={<SignalHigh className="h-4 w-4" />}
          title="RF回線設計"
          subtitle="Eb/N0 マージン・降雨減衰・パスごとのデータ量"
          onClick={() => handleAnalysisClick("RF回線設計")}
        />
      </PanelSection>

      <PanelSection title="軌道・電力" icon={<Rocket />}>
        <EntryButton
          icon={<Rocket className="h-4 w-4" />}
          title="軌道寿命・推進剤設計"
          subtitle="大気抵抗による軌道維持に必要な推進剤を試算"
          onClick={() => handleAnalysisClick("軌道寿命・推進剤設計")}
        />
        <EntryButton
          icon={<Sun className="h-4 w-4" />}
          title="日照・電力成立性評価"
          subtitle="日陰時間と発電量から電力収支を確認"
          onClick={() => handleAnalysisClick("日照・電力成立性評価")}
        />
        <EntryButton
          icon={<ShieldAlert className="h-4 w-4" />}
          title="近接接近評価"
          subtitle="衛星どうしの最接近（TCA）と衝突確率"
          onClick={() => handleAnalysisClick("近接接近評価")}
        />
        <EntryButton
          icon={<Calculator className="h-4 w-4" />}
          title="軌道計算機"
          subtitle="ΔV・SSO・食・回帰・寿命などの概算"
          onClick={() => handleAnalysisClick("軌道計算機")}
        />
      </PanelSection>

      {/* ISL経路タイムライン解析のエントリは通信タブの結果カード(「タイムライン解析を開く」)に
          集約した — requestedAnalysis 経由でのみここのモーダルが開く */}
      <Dialog open={analysisOpen} onOpenChange={(next) => { if (!next) handleAnalysisClose(); }}>
        <DialogContent className="analysis-modal gap-0" showCloseButton={false} aria-describedby={undefined}
          onOpenAutoFocus={(e) => { e.preventDefault(); titleRef.current?.focus(); }}
          onCloseAutoFocus={(e) => { if (openerRef.current?.isConnected) { e.preventDefault(); openerRef.current.focus(); } }}
          onInteractOutside={(e) => e.preventDefault()}>
          <div className="analysis-modal-header shrink-0">
            <DialogTitle ref={titleRef} tabIndex={-1} className="text-base outline-none">{analysisType}</DialogTitle>
            <button type="button" onClick={handleAnalysisClose} aria-label="解析を閉じる" className="analysis-close-button">✕</button>
          </div>
          <div className="min-h-0 flex-1">{analysisOpen && renderAnalysisComponent()}</div>
        </DialogContent>
      </Dialog>
    </>
  );
}
