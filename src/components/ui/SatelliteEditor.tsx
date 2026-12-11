import { remoteDisplaySnapshot, type RemoteDisplaySettings } from "../../lib/remoteDisplay";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { SatelliteSpec } from "../../lib/satellites";
import type { CommittedScenario } from "../../lib/scenario";
import type SatelliteScene from "../../lib/visualization";
import {
  parseSatellitesToml,
  parseGroundStationsToml,
  parseConfigBundle,
  buildConfigBundle,
  downloadFile,
} from "../../lib/config";
import { buildConstellation } from "../../lib/tomlParsers";
import EditorTab from "./EditorTab";
import AiSessionPanel from "./AiSessionPanel";
import NoticeDialog from "./NoticeDialog";
import AnalysisTab, { type AnalysisType } from "./AnalysisTab";
import OptionTab, { type DisplaySection } from "./OptionTab";
import type { TrajectoryTrack } from "../../lib/trajectory/types";
import type { TrajectoryPlayback } from "./TrajectorySection";
import type { DemoEntry } from "../../lib/tour/types";
import CommTab, { type CommSection } from "./CommTab";
import ExternalDataDialog, { type ImportSource } from "./ExternalDataDialog";
import type { PlacedFiling } from "./import/FilingPanel";
import { type NewLayer } from "./import/importTargets";
import { MAX_CATALOG_LAYERS, type CatalogLayer, type LayerColorMode } from "../../lib/catalogLayers";
import { MASS_MODE_THRESHOLD } from "../../lib/massSatelliteLayer";
import { replaceFilingText } from "../../lib/filings/replace";
import type { FilingDataset } from "../../lib/filings/types";
import type { IslPathResult, IslSettings, IslShellRange } from "../../lib/isl/types";
import { mergeImportedIntoScenarioText } from "../../lib/scenarioImport";
import { validateSatellites, validateGroundStations } from "../../utils/validators";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./tabs";
import { Button } from "./button";
import { Menu, Moon, Sun, X } from "lucide-react";
import { useUiTheme } from "../../lib/uiTheme";
import { useSheetDrag } from "./useSheetDrag";
import type { DisplayOptions, ViewSettings } from "../../lib/viewState";
import type { SatelliteFovCriteria } from "../../lib/visibility";
import type { GroundStation } from "../../lib/groundStations";

import { defaultComparisonConditions, DEFAULT_COMPARISON_TARGET, type ComparisonDocument, type ComparisonScenario } from "../../lib/constellationComparison";
import { comparisonScenarioInputs } from "../../lib/comparison/outages";
import { satellitesToToml } from "../../utils/celestrakUtils";
import { countAttitudeOverrides } from "../../lib/attitude/resolve";
import { serializeGroundStations } from "../../lib/groundStationSerializer";

/**
 * Editor side panel allowing the user to load, edit and save TOML files
 * describing satellites, constellations and ground stations. The parsed
 * data is fed back into the visualization via the provided `onUpdate`
 * callback.
 */

/**
 * External request to open the panel on a tab (e.g. from the ISL HUD or the
 * satellite card). `anchor` scrolls to an element id inside the tab once it
 * is shown (e.g. "comm-attitude"); `analysis` opens that analysis modal.
 */
export interface OpenTabRequest {
  tab: "editor" | "analysis" | "isl" | "option";
  nonce: number;
  anchor?: string;
  analysis?: AnalysisType;
  /** 表示 › 3Dモデル: expand the section ("reveal") or open the import dialog ("import"). */
  model?: "reveal" | "import";
}

interface Props {
  /** Called when the user clicks Update, with the newly committed scenario. */
  onUpdate: (scenario: CommittedScenario) => void;
  /** Display settings shown on the 表示 and 通信 tabs */
  display: DisplayOptions;
  onDisplayChange: (patch: Partial<DisplayOptions>) => void;
  /** Minimum satellite FOV cone height (Earth radii) */
  fovConeMinHeight: number;
  /** Ground stations of the committed scenario (what the 3D view and visibility use) */
  groundStations: GroundStation[];
  /** Called when analysis is started (to pause animation) */
  onAnalysisStart?: () => void;
  /** Called when analysis is closed (to resume animation) */
  onAnalysisEnd?: () => void;
  onPausePlayback: () => void;
  /** Reference to the satellite scene for KML loading */
  sceneRef?: RefObject<SatelliteScene | null>;
  /** Capture the current view (camera + display settings) on demand */
  getCurrentView: () => ViewSettings;
  /** Apply a previously saved view */
  onApplyView: (settings: ViewSettings) => void;
  onApplyDisplay: (settings: RemoteDisplaySettings) => void;
  /** The currently active (committed) satellite array, for analyses that must match islShellRanges exactly */
  satellites: SatelliteSpec[];
  /** Current ISL routing settings */
  islSettings: IslSettings;
  /** Called when ISL routing settings change */
  onIslSettingsChange: (next: IslSettings) => void;
  /** Shell index ranges for `satellites`, resolved at the same Update click that produced it */
  islShellRanges: IslShellRange[];
  /** Latest computed ISL path result (null when disabled or not yet computed) */
  islResult: IslPathResult | null;
  /** User-facing message from the last ISL routing worker error, or null */
  islError: string | null;
  /** Cumulative count of path switches since ISL was enabled */
  islSwitchCount: number;
  /** Sim-time (ms) of the last path switch, or null if none yet */
  islLastSwitchSimMs: number | null;
  /** Current simulation time (ms), used to compute elapsed time since last switch */
  currentSimMs: number;
  /** External request to open the panel on a specific tab (e.g. from the ISL HUD). */
  openTabRequest?: OpenTabRequest | null;
  /** Editor satellite selected in 3D (null for none or a display-layer row); default of the power analysis. */
  selectedSatelliteIndex?: number | null;
  /** Display layers drawn by the GPU overlay after the editor satellites. */
  catalogLayers: CatalogLayer[];
  onCatalogLayerAdd: (layer: NewLayer) => void;
  onCatalogLayerChange: (id: string, patch: Partial<Pick<CatalogLayer, "visible" | "color">>) => void;
  onCatalogLayerRemove: (id: string) => void;
  layerColorMode: LayerColorMode;
  onLayerColorModeChange: (mode: LayerColorMode) => void;
  /** Tabulated trajectory tracks shown on the globe (表示 tab). */
  trajectories: TrajectoryTrack[];
  onTrajectoriesChange: (tracks: TrajectoryTrack[]) => void;
  /** Trajectory seek / follow / playback controls (owned by App). */
  trajectoryPlayback: TrajectoryPlayback;
  /** Start a guided tour from the 表示 tab's 「デモ」 section. */
  onStartDemo?: (demo: DemoEntry) => void;
  /**
   * Presentation mode (guided tour): the panel is closed and hidden but stays
   * mounted (it owns the scenario text); its open state comes back afterwards.
   */
  presentation?: boolean;
}

/** Analyses and ISL routing only see editor satellites; say so when that matters. */
function ScopeNote({ editorCount, catalogCount }: { editorCount: number; catalogCount: number }) {
  if (catalogCount === 0 && editorCount <= MASS_MODE_THRESHOLD) return null;
  return (
    <p className="mb-2 rounded border border-line bg-raised px-3 py-2 text-[11px] text-fg-muted" role="note">
      {catalogCount > 0 && <>表示レイヤー（{catalogCount.toLocaleString()}機）は対象外です。シミュレーション対象の衛星{editorCount.toLocaleString()}機のみを扱います。</>}
      {editorCount > MASS_MODE_THRESHOLD && <>エディタの衛星が{MASS_MODE_THRESHOLD.toLocaleString()}機を超えているため、計算に時間がかかります。</>}
    </p>
  );
}

export default function SatelliteEditor({
  onUpdate,
  display,
  onDisplayChange,
  fovConeMinHeight,
  groundStations,
  onAnalysisStart,
  onAnalysisEnd,
  onPausePlayback,
  sceneRef,
  getCurrentView,
  onApplyView,
  onApplyDisplay,
  satellites,
  islSettings,
  onIslSettingsChange,
  islShellRanges,
  islResult,
  islError,
  islSwitchCount,
  islLastSwitchSimMs,
  currentSimMs,
  openTabRequest,
  catalogLayers,
  onCatalogLayerAdd,
  onCatalogLayerChange,
  onCatalogLayerRemove,
  layerColorMode,
  onLayerColorModeChange,
  trajectories,
  onTrajectoriesChange,
  trajectoryPlayback,
  onStartDemo,
  presentation = false,
  selectedSatelliteIndex = null,
}: Props) {
  const [importSource, setImportSource] = useState<ImportSource>("celestrak");
  // 通信タブ note: satellites using a shell / satellite attitude of their own.
  const attitudeOverrideCount = useMemo(() => countAttitudeOverrides(satellites), [satellites]);
  const [uiTheme, setUiTheme] = useUiTheme();
  const catalogCount = catalogLayers.reduce((sum, l) => sum + l.catalog.count, 0);
  const remoteAppliedRef = useRef(false);
  const remoteStartTimeRef = useRef<string | null>(null);
  const [satText, setSatText] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [constText, setConstText] = useState("");
  const [gsText, setGsText] = useState("");
  const [startText, setStartText] = useState(() => {
    const d = new Date();
    d.setSeconds(0, 0);
    return d.toISOString().slice(0, 16);
  });
  // Own the workspace above TabsContent: editing a different scenario must not unmount it.
  const [comparison, setComparison] = useState<ComparisonDocument>(() => ({
    format: "constellation-comparison", version: 1,
    conditions: defaultComparisonConditions(new Date(startText + "Z")), target: DEFAULT_COMPARISON_TARGET, cases: [],
  }));
  function previewComparison(scenario: ComparisonScenario, timestampMs: number, fov: SatelliteFovCriteria | null) {
    const { satellites: activeSatellites, stations } = comparisonScenarioInputs(scenario);
    const time = new Date(timestampMs);
    onPausePlayback();
    onDisplayChange({ showSatelliteFovCones: fov !== null, ...(fov ? {
      fovConeHalfAngleDeg: fov.halfAngleDeg, fovConeAlongTrackDeg: fov.alongTrackDeg, fovConeCrossTrackDeg: fov.crossTrackDeg,
    } : {}) });
    setSatText(satellitesToToml(activeSatellites));
    setConstText("");
    setGsText(serializeGroundStations(stations));
    setStartText(time.toISOString().slice(0, -1));
    setPending(false);
    onUpdate({ satellites: activeSatellites, groundStations: stations, startTime: time, islShellRanges: [] });
  }
  const [open, setOpen] = useState(false);
  const sheet = useSheetDrag(() => setOpen(false));
  // Presentation mode closes the panel (clearing the HUD offsets set below)
  // and reopens it afterwards if it was open.
  const [openBeforePresentation, setOpenBeforePresentation] = useState<boolean | null>(null);
  if (presentation && openBeforePresentation === null) {
    setOpenBeforePresentation(open);
    setOpen(false);
  } else if (!presentation && openBeforePresentation !== null) {
    setOpen(openBeforePresentation);
    setOpenBeforePresentation(null);
  }

  // Let floating HUD elements (playback bar, satellite card) slide right of
  // the open panel on wide screens instead of being covered by it.
  useEffect(() => {
    const root = document.documentElement;
    const update = () => {
      const wide = window.matchMedia("(min-width: 769px)").matches;
      root.style.setProperty("--panel-offset", open && wide ? "360px" : "0px");
      // Centre the globe in the area right of the panel.
      if (open && wide) root.dataset.viewInsetLeft = "360";
      else delete root.dataset.viewInsetLeft;
      // On phones the panel is a bottom sheet covering the HUD; let CSS hide it.
      if (open && !wide) {
        root.dataset.sheetOpen = "";
        // Height the half sheet covers (matches --sheet-half: 56dvh).
        root.dataset.sheetInset = String(Math.round(window.innerHeight * 0.56));
      } else {
        delete root.dataset.sheetOpen;
        delete root.dataset.sheetInset;
      }
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open]);
  const [tab, setTab] = useState<"editor" | "analysis" | "option" | "isl">("editor");
  const [notice, setNotice] = useState<string | null>(null);
  const [updateFeedback, setUpdateFeedback] = useState<"idle" | "success">("idle");
  // Analysis-modal open request forwarded to AnalysisTab (e.g. 「タイムライン解析を開く」 from the 通信 tab)
  const [analysisRequest, setAnalysisRequest] = useState<{ type: AnalysisType; nonce: number } | null>(
    null,
  );

  const [commSection, setCommSection] = useState<CommSection>("stations");
  const [displaySection, setDisplaySection] = useState<DisplaySection>("earth");
  const panelContent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelContent.current?.scrollTo(0, 0);
  }, [tab, commSection, displaySection]);

  function openAnalysis(type: AnalysisType) {
    setAnalysisRequest(p => ({ type, nonce: (p?.nonce ?? 0) + 1 }));
    setTab("analysis");
  }

  const [modelRequest, setModelRequest] = useState<{ kind: "reveal" | "import"; nonce: number } | null>(null);
  if (tab !== "option" && modelRequest) setModelRequest(null);
  const [anchorRequest, setAnchorRequest] = useState<string | null>(null);
  const [handledTabRequest, setHandledTabRequest] = useState<typeof openTabRequest>(undefined);
  if (openTabRequest !== handledTabRequest) {
    setHandledTabRequest(openTabRequest);
    if (openTabRequest) {
      setOpen(true);
      setTab(openTabRequest.tab);
      if (openTabRequest.tab === "isl") {
        setCommSection(openTabRequest.anchor === "comm-attitude" ? "sensor" : "links");
      } else if (openTabRequest.anchor) {
        setAnchorRequest(openTabRequest.anchor);
      }
      if (openTabRequest.model) setDisplaySection("satellites");
      const analysis = openTabRequest.analysis;
      if (analysis) setAnalysisRequest((p) => ({ type: analysis, nonce: (p?.nonce ?? 0) + 1 }));
      const model = openTabRequest.model;
      if (model) setModelRequest((p) => ({ kind: model, nonce: (p?.nonce ?? 0) + 1 }));
    }
  }

  // Scroll to the requested anchor once the tab content is mounted; a missing
  // id is ignored.
  useEffect(() => {
    if (!anchorRequest) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(anchorRequest)?.scrollIntoView({ block: "start" });
      setAnchorRequest(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [anchorRequest, tab]);

  // Reset the transient "更新しました" badge after it's had a moment to be seen.
  useEffect(() => {
    if (updateFeedback !== "success") return;
    const timer = window.setTimeout(() => setUpdateFeedback("idle"), 1400);
    return () => window.clearTimeout(timer);
  }, [updateFeedback]);


  useEffect(() => {
    let cancelled = false;
    // Load satellites.toml
    fetch(import.meta.env.BASE_URL + 'satellites.toml')
      .then((r) => {
        if (!r.ok) throw new Error(`satellites.toml の読み込みに失敗しました: ${r.status}`);
        return r.text();
      })
      .then((text) => { if (!cancelled && !remoteAppliedRef.current) setSatText((prev) => prev || text); })
      .catch((error) => {
        console.error("satellites.toml の読み込みでエラー:", error);
        if (!cancelled && !remoteAppliedRef.current) setSatText("# デフォルトの satellites.toml を読み込めませんでした\n# 衛星データを手動で入力してください");
      });

    // Load constellation.toml
    fetch(import.meta.env.BASE_URL + 'constellation.toml')
      .then((r) => {
        if (!r.ok) throw new Error(`constellation.toml の読み込みに失敗しました: ${r.status}`);
        return r.text();
      })
      .then((text) => { if (!cancelled && !remoteAppliedRef.current) setConstText((prev) => prev || text); })
      .catch((error) => {
        console.error("constellation.toml の読み込みでエラー:", error);
        if (!cancelled && !remoteAppliedRef.current) setConstText("# デフォルトの constellation.toml を読み込めませんでした\n# このファイルは任意です");
      });

    // Load groundstations.toml
    fetch(import.meta.env.BASE_URL + 'groundstations.toml')
      .then((r) => {
        if (!r.ok) throw new Error(`groundstations.toml の読み込みに失敗しました: ${r.status}`);
        return r.text();
      })
      .then((text) => { if (!cancelled && !remoteAppliedRef.current) setGsText((prev) => prev || text); })
      .catch((error) => {
        console.error("groundstations.toml の読み込みでエラー:", error);
        if (!cancelled && !remoteAppliedRef.current) setGsText("# デフォルトの groundstations.toml を読み込めませんでした\n# 地上局データを手動で入力してください");
      });
    return () => { cancelled = true; };
  }, []);

  // True when the editor holds edits the 3D view does not show yet (a new
  // start time, or an apply that failed validation).
  const [pending, setPending] = useState(false);

  /**
   * Validates the scenario (current texts overridden by `next`), pushes it
   * to the 3D view and keeps it in the editor. Every editor save, import and
   * file load goes through here so changes always land in one step. The text
   * is kept even when it fails, so nothing typed is lost.
   */
  function applyScenario(next: { satText?: string; constText?: string; gsText?: string; startText?: string }) {
    const nextSat = next.satText ?? satText;
    const nextConst = next.constText ?? constText;
    const nextGs = next.gsText ?? gsText;
    const nextStart = next.startText ?? startText;
    setSatText(nextSat);
    setConstText(nextConst);
    setGsText(nextGs);
    setStartText(nextStart);
    try {
      const base = parseSatellitesToml(nextSat);
      // Parsed and generated in a single pass — `con` and `shellRanges`
      // are guaranteed to describe the same generated array, rather than
      // relying on two independent parses of the same text happening to agree.
      const { satellites: con, ranges: shellRanges } = nextConst
        ? buildConstellation(nextConst, base.length)
        : { satellites: [], ranges: [] };
      const gs = parseGroundStationsToml(nextGs);
      validateSatellites(base, "satellites.toml");
      validateSatellites(con, "constellation.toml");
      validateGroundStations(gs);
      onUpdate({
        satellites: [...base, ...con],
        groundStations: gs,
        startTime: new Date(nextStart + "Z"),
        islShellRanges: shellRanges,
      });
      setPending(false);
      setUpdateFeedback("success");
    } catch (e) {
      setPending(true);
      setNotice("3D ビューに反映できませんでした: " + (e as Error).message);
    }
  }

  const handleSaveBundle = () => {
    const bundle = buildConfigBundle(
      satText,
      constText,
      gsText,
      new Date(startText + "Z"),
    );
    downloadFile("settings.toml", bundle);
  };

  async function handleBundleFile(file: File) {
    const text = await file.text();
    try {
      const parsed = parseConfigBundle(text);
      validateSatellites(parsed.satellites);
      validateGroundStations(parsed.groundStations);
      applyScenario({
        satText: parsed.satText,
        constText: parsed.constText,
        gsText: parsed.gsText,
        startText: parsed.startTime.toISOString().slice(0, 16),
      });
    } catch (e) {
      setNotice("ファイルが不正です: " + (e as Error).message);
    }
  }

  const placedFilings = useMemo(() => {
    const placed: Record<string, PlacedFiling> = {};
    if (!importOpen) return placed;
    try {
      for (const sat of parseSatellitesToml(satText)) {
        const key = sat.meta?.dataStatus === "filing" ? sat.meta.filingKey : undefined;
        if (!key) continue;
        placed[key] ??= { configuration: sat.meta?.filingConfiguration ?? "", count: 0 };
        placed[key].count++;
      }
    } catch { /* an invalid draft has no placed filings to replace */ }
    return placed;
  }, [importOpen, satText]);

  /**
   * Imports into the scenario apply at once, like layers do: validate the
   * new satellite text together with the current constellation and ground
   * stations, push it to the 3D view, then keep it in the editor. Unlike
   * {@link applyScenario} a failure throws, so the import dialog can show it.
   */
  function commitSatText(nextText: string, startTime = new Date(startText + "Z")) {
    const base = parseSatellitesToml(nextText);
    const { satellites: con, ranges } = constText ? buildConstellation(constText, base.length) : { satellites: [], ranges: [] };
    const groundStations = parseGroundStationsToml(gsText);
    validateSatellites(base);
    validateSatellites(con);
    validateGroundStations(groundStations);
    onUpdate({ satellites: [...base, ...con], groundStations, startTime, islShellRanges: ranges });
    setSatText(nextText);
    setStartText(startTime.toISOString().slice(0, 16));
    setPending(false);
    setUpdateFeedback("success");
  }

  /** Clearing has nothing to validate, so apply the empty scenario at once. */
  function clearAll() {
    onUpdate({ satellites: [], groundStations: [], startTime: new Date(startText + "Z"), islShellRanges: [] });
    setSatText("");
    setConstText("");
    setGsText("");
    setPending(false);
    setUpdateFeedback("success");
  }

  function applyFiling(dataset: FilingDataset, configuration: string, epoch: Date) {
    commitSatText(replaceFilingText(satText, dataset, configuration, epoch), epoch);
  }

  function addToScenario(specs: SatelliteSpec[]) {
    if (specs.length === 0) throw new Error("追加できる衛星がありません");
    commitSatText(mergeImportedIntoScenarioText(satText, specs));
  }

  return (
    <div className={presentation ? "hidden" : "contents"}>
      <NoticeDialog open={notice !== null} onClose={() => setNotice(null)} title="お知らせ" description={notice ?? ""} />
      <ExternalDataDialog
        open={importOpen}
        source={importSource}
        onSourceChange={setImportSource}
        onClose={() => setImportOpen(false)}
        targets={{
          editorCount: satellites.length,
          layerCount: catalogLayers.length,
          layerLimit: MAX_CATALOG_LAYERS,
          startText,
          addToScenario,
          addLayer: onCatalogLayerAdd,
        }}
        placedFilings={placedFilings}
        onApplyFiling={applyFiling}
      />
      {!open && (
        <button
          className="side-panel-button"
          onClick={() => setOpen(true)}
          aria-label="メニューを開く"
        >
          <Menu className="h-5 w-5" />
        </button>
      )}
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as typeof tab)}
        inert={!open}
        className={`side-panel gap-0 ${open ? "" : "closed"} ${sheet.snap === "full" ? "sheet-full" : ""} ${
          sheet.dragOffset !== null ? "sheet-dragging" : ""
        }`}
        style={
          sheet.dragOffset !== null
            ? ({ "--sheet-drag": `${sheet.dragOffset}px` } as CSSProperties)
            : undefined
        }
      >
        <div className="sheet-handle" {...sheet.handleProps}>
          <button
            type="button"
            data-slot="icon-button"
            className="sheet-grabber"
            aria-label={sheet.snap === "full" ? "パネルを縮める" : "パネルを広げる"}
            onClick={() => sheet.setSnap(sheet.snap === "full" ? "half" : "full")}
          />
        </div>
        <div className="side-panel-header" {...sheet.handleProps}>
          <div className="min-w-0 flex-1">
            <TabsList aria-label="メニュー" className="grid w-full grid-cols-[1.4fr_1fr_1fr_1fr] h-10">
              <TabsTrigger value="editor" className="min-w-0 px-0 text-[13px] data-[state=active]:text-brand-text">シナリオ</TabsTrigger>
              <TabsTrigger value="isl" className="min-w-0 px-0 text-[13px] data-[state=active]:text-brand-text">通信</TabsTrigger>
              <TabsTrigger value="analysis" className="min-w-0 px-0 text-[13px] data-[state=active]:text-brand-text">解析</TabsTrigger>
              <TabsTrigger value="option" className="min-w-0 px-0 text-[13px] data-[state=active]:text-brand-text">表示</TabsTrigger>
            </TabsList>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            onClick={() => setUiTheme(uiTheme === "dark" ? "light" : "dark")}
            aria-label={uiTheme === "dark" ? "ライトテーマに切り替え" : "ダークテーマに切り替え"}
            title={uiTheme === "dark" ? "ライトテーマに切り替え" : "ダークテーマに切り替え"}
          >
            {uiTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            onClick={() => setOpen(false)}
            aria-label="閉じる"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div ref={panelContent} className="side-panel-content">
          <div className="w-full">
            <TabsContent value="editor" className="mt-0">
              <EditorTab
                satText={satText}
                constText={constText}
                gsText={gsText}
                startText={startText}
                onApplySatText={(text) => applyScenario({ satText: text })}
                onApplyConstText={(text) => applyScenario({ constText: text })}
                onApplyGsText={(text) => applyScenario({ gsText: text })}
                onStartTextChange={(text) => { setStartText(text); setPending(true); }}
                onImportClick={() => setImportOpen(true)}
                layers={catalogLayers}
                onLayerChange={onCatalogLayerChange}
                onLayerRemove={onCatalogLayerRemove}
                pending={pending}
                onUpdate={() => applyScenario({})}
                onClearAll={clearAll}
                updateFeedback={updateFeedback}
                onSaveBundle={handleSaveBundle}
                onLoadBundle={handleBundleFile}
              />
            </TabsContent>
            
            <TabsContent value="analysis" className="mt-0">
              <ScopeNote editorCount={satellites.length} catalogCount={catalogCount} />
              <AnalysisTab
                onEditLinks={() => { setCommSection("links"); setTab("isl"); }}
                comparison={comparison} setComparison={setComparison} onComparisonPreview={previewComparison} onEditScenario={() => setTab("editor")}
                satText={satText}
                constText={constText}
                gsText={gsText}
                startTime={new Date(startText + "Z")}
                fovConeHalfAngleDeg={display.fovConeHalfAngleDeg}
                fovConeAlongTrackDeg={display.fovConeAlongTrackDeg}
                fovConeCrossTrackDeg={display.fovConeCrossTrackDeg}
                satellites={satellites}
                islSettings={islSettings}
                islShellRanges={islShellRanges}
                attitude={display.satelliteAttitude}
                stationAccessUseSatelliteFov={display.stationAccessUseSatelliteFov}
                onStationAccessUseSatelliteFovChange={(stationAccessUseSatelliteFov) => onDisplayChange({ stationAccessUseSatelliteFov })}
                solarArrayType={display.solarArrayType}
                onSolarArrayTypeChange={(solarArrayType) => onDisplayChange({ solarArrayType })}
                selectedSatelliteIndex={selectedSatelliteIndex}
                onAnalysisStart={onAnalysisStart}
                onAnalysisEnd={onAnalysisEnd}
                requestedAnalysis={analysisRequest}
                onRequestedAnalysisHandled={() => setAnalysisRequest(null)}
              />
            </TabsContent>

            <TabsContent value="isl" className="mt-0">
              <CommTab
                section={commSection}
                onSectionChange={setCommSection}
                onApplyStations={gsText => applyScenario({ gsText })}
                onStationAnalysis={() => openAnalysis("地上局アクセス設計")}
                islScopeNote={<ScopeNote editorCount={satellites.length} catalogCount={catalogCount} />}
                attitudeOverrideCount={attitudeOverrideCount}
                display={display}
                onDisplayChange={onDisplayChange}
                fovConeMinHeight={fovConeMinHeight}
                groundStations={groundStations}
                hasLayers={catalogLayers.length > 0}
                layerColorMode={layerColorMode}
                onLayerColorModeChange={onLayerColorModeChange}
                gsText={gsText}
                islSettings={islSettings}
                onIslSettingsChange={onIslSettingsChange}
                islShellRanges={islShellRanges}
                islResult={islResult}
                islError={islError}
                islSwitchCount={islSwitchCount}
                islLastSwitchSimMs={islLastSwitchSimMs}
                currentSimMs={currentSimMs}
                onOpenTimelineAnalysis={() => openAnalysis("ISL経路タイムライン解析")}
              />
            </TabsContent>

            <TabsContent value="option" className="mt-0">
              <OptionTab
                section={displaySection}
                onSectionChange={setDisplaySection}
                display={display}
                onDisplayChange={onDisplayChange}
                sceneRef={sceneRef}
                getCurrentView={getCurrentView}
                onApplyView={onApplyView}
                trajectories={trajectories}
                onTrajectoriesChange={onTrajectoriesChange}
                trajectoryPlayback={trajectoryPlayback}
                currentSimMs={currentSimMs}
                onStartDemo={onStartDemo}
                modelRequest={modelRequest}
              />
            </TabsContent>
          </div>
          <div hidden={tab !== "editor"} className="mt-4">
              <AiSessionPanel
                getScenario={() => ({ satText, constText, gsText, startTime: new Date(startText + "Z").toISOString(), display: remoteDisplaySnapshot(getCurrentView().display) })}
                onApply={(remote, committed) => {
                  remoteAppliedRef.current = true;
                  setSatText(remote.satText);
                  setConstText(remote.constText);
                  setGsText(remote.gsText);
                  setStartText(remote.startTime.slice(0, 16));
                  const domainChanged = remote.satText !== satText || remote.constText !== constText || remote.gsText !== gsText
                    || remote.startTime.slice(0, 16) !== startText
                    || remote.startTime !== (remoteStartTimeRef.current ?? new Date(startText + "Z").toISOString());
                  if (domainChanged) {
                    onUpdate(committed);
                    setPending(false);
                  }
                  remoteStartTimeRef.current = remote.startTime;
                  if (remote.display) onApplyDisplay(remote.display);
                  setUpdateFeedback("success");
                }}
              />
          </div>
        </div>
      </Tabs>
    </div>
  );
}
