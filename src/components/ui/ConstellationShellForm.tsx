import { useEffect, useMemo, useRef, useState } from "react";
import type { ConstellationShell } from "../../lib/constellationTypes";
import type { ValidationError } from "../../lib/constellationSerializer";
import type { PatternId, ShellDerived } from "../../lib/constellationPatterns";
import { patternIdOf, planShellFailures } from "../../lib/constellationPatterns";
import { migrateShellPattern, safeDerived } from "../../lib/constellationPatterns/migrate";
import CollapsibleSubsection from "./CollapsibleSubsection";
import DerivedInfoStrip, { type DerivedInfoItem } from "./DerivedInfoStrip";
import PatternFieldGroup from "./PatternFieldGroup";
import PatternSelect from "./PatternSelect";
import RgtConstraintSection from "./RgtConstraintSection";
import ShellFailureSection from "./ShellFailureSection";
import ShellFormBanner, { type ShellFormBannerItem } from "./ShellFormBanner";
import { Label } from "./label";
import AttitudeOverrideFields from "./AttitudeOverrideFields";
import { ATTITUDE_TOML_KEYS, attitudeOverrideSummary } from "../../lib/attitude/resolve";
import type { SatelliteAttitudeOverride } from "../../lib/attitude/types";

interface Props {
  shell: ConstellationShell;
  /** Index in `config.shells`; seeds the `shell.${index}.${key}` error ids. */
  shellIndex: number;
  errors: ValidationError[];
  onChange: (updates: Partial<ConstellationShell>) => void;
  /** Reopens the mission wizard prefilled from this shell's `mission_*` fields. */
  onRedesign?: (shell: ConstellationShell) => void;
  /** Ground station names of the scenario, for the 姿勢 section. */
  stationNames?: readonly string[];
}

/** Patterns whose orbit is a repeat-ground-track solution, so RGT is primary. */
const FLOWER_FAMILY: readonly PatternId[] = ["flower", "lattice_flower", "necklace_flower"];

const MIGRATION_NOTE_MS = 4000;

/**
 * Per-shell parameter form, driven entirely by
 * `constellationPatterns/uiMeta.ts`: the pattern picker chooses a field table,
 * `PatternFieldGroup` renders it, and everything read-only comes from
 * `computeShellDerived`. No hand-rolled `<input>`s remain — adding a TOML key
 * is a `uiMeta` entry, and `tests/constellationUiMeta.test.ts` fails if one is
 * forgotten.
 */
export default function ConstellationShellForm({
  shell,
  shellIndex,
  errors,
  onChange,
  onRedesign,
  stationNames = [],
}: Props) {
  const pattern = patternIdOf(shell);
  const [migrationNote, setMigrationNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [previousShellId, setPreviousShellId] = useState(shell.id);
  if (previousShellId !== shell.id) {
    setPreviousShellId(shell.id);
    setMigrationNote(null);
  }

  useEffect(
    () => () => {
      if (noteTimer.current) clearTimeout(noteTimer.current);
    },
    [],
  );

  const derived: ShellDerived | null = useMemo(() => safeDerived(shell), [shell]);

  const handlePatternChange = (next: PatternId) => {
    if (next === pattern) return;
    const { updates, note } = migrateShellPattern(shell, next);
    onChange({ ...updates, pattern: next });
    setMigrationNote(note);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setMigrationNote(null), MIGRATION_NOTE_MS);
  };

  // Cross-field errors (`shell.${i}` with no key) plus the pattern's own
  // advisory warnings. Field-level errors render next to their input.
  const bannerItems: ShellFormBannerItem[] = [
    ...errors
      .filter((e) => e.field === `shell.${shellIndex}`)
      .map((e) => ({ message: e.message, severity: e.severity })),
    ...(derived?.warnings ?? []).map((w) => ({
      message: w.message,
      severity: "warning" as const,
    })),
  ];
  const bannerSeen = new Set<string>();
  const banner = bannerItems.filter((item) => {
    if (bannerSeen.has(item.message)) return false;
    bannerSeen.add(item.message);
    return true;
  });

  const rgtInBasic = FLOWER_FAMILY.includes(pattern);
  const rgtSection = (
    <RgtConstraintSection
      shellId={shell.id}
      altitudeKm={shell.apogee_altitude ?? 0}
      inclinationDeg={shell.inclination ?? 0}
      eccentricity={shell.eccentricity ?? 0}
      onApply={onChange}
      alwaysOpen={rgtInBasic}
      defaultOpen={false}
    />
  );

  const details = derived ? derivedItems(derived, shell) : [];
  const summary = details.slice(0, 4);

  return (
    <div className="h-full min-h-0 overflow-y-auto max-md:h-auto max-md:overflow-visible xl:overflow-hidden xl:grid xl:grid-cols-[minmax(0,1fr)_18rem]">
      <section aria-label="シェルの設定" className="min-w-0 space-y-5 p-4 xl:overflow-y-auto">
        <ShellFormBanner items={banner} />
        {derived && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md bg-brand-soft px-3 py-2 text-xs text-brand-text xl:hidden">
            {summary.map(item => <span key={item.label}>{item.label} <strong>{item.value}</strong></span>)}
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor={`shell-name-${shell.id}`} className="text-xs text-fg-muted">名前</Label>
          <input
            id={`shell-name-${shell.id}`}
            type="text"
            value={shell.name ?? ""}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="例: LEO-550km-53deg"
            className="w-full px-3 py-2 text-sm bg-sunken border border-line-strong rounded-md focus:border-brand focus:outline-none text-fg"
          />
        </div>
        <PatternSelect id={`shell-pattern-${shell.id}`} value={pattern} onChange={handlePatternChange} />
        {migrationNote && (
          <p role="status" className="text-xs text-brand-text bg-brand-soft border border-brand/40 rounded px-2 py-1">{migrationNote}</p>
        )}
        {shell.mission_objective && <MissionProvenance shell={shell} onRedesign={onRedesign} />}
        <section className="space-y-3" aria-label="基本設定">
          <h4 className="text-sm font-medium text-fg">軌道と衛星の配置</h4>
          <PatternFieldGroup pattern={pattern} group="basic" shell={shell} shellIndex={shellIndex}
            errors={errors} derived={derived} onChange={onChange} />
          {rgtInBasic && <div className="rounded border border-line bg-sunken p-3">{rgtSection}</div>}
        </section>
        <CollapsibleSubsection title="軌道の詳細・故障モデル">
          <PatternFieldGroup pattern={pattern} group="advanced" shell={shell} shellIndex={shellIndex}
            errors={errors} derived={derived} onChange={onChange} />
          <div className="pt-1">
            <ShellFailureSection shell={shell} totalSats={derived?.totalSats ?? null}
              shellIndex={shellIndex} errors={errors} onChange={onChange} />
          </div>
          {!rgtInBasic && <div className="pt-1">{rgtSection}</div>}
        </CollapsibleSubsection>
        <ShellAttitudeSection shell={shell} shellIndex={shellIndex} errors={errors}
          stationNames={stationNames} onChange={onChange} />
      </section>

      <aside aria-label="シェルの計算結果" className="min-w-0 border-t xl:border-t-0 xl:border-l border-line bg-sunken p-4 space-y-4 xl:overflow-y-auto">
        <div>
          <h3 className="text-sm font-semibold text-fg">配置のプレビュー</h3>
          <p className="mt-1 text-xs text-fg-muted">入力に合わせて自動更新します</p>
        </div>
        {derived ? (
          <>
            <dl className="grid grid-cols-2 gap-2">
              {summary.map((item) => (
                <div key={item.label} className="rounded-lg border border-line bg-raised p-3">
                  <dt className="text-xs text-fg-muted">{item.label}</dt>
                  <dd className="mt-1 text-base font-semibold text-fg tabular-nums">{item.value}</dd>
                </div>
              ))}
            </dl>
            <SocFeasibilityBadge derived={derived} />
            <DerivedInfoStrip title="軌道の概要" columns={1} items={details.slice(4, 9)} />
            <CollapsibleSubsection title="方式ごとの計算詳細">
              <DerivedInfoStrip columns={1} items={details.slice(9)} />
            </CollapsibleSubsection>
          </>
        ) : (
          <p role="status" className="rounded border border-line p-3 text-sm text-fg-muted">基本設定を入力すると計算結果が表示されます。</p>
        )}
      </aside>
    </div>
  );
}

/** The shell's `attitude_*` keys as an override, unvalidated (the form shows what is stored). */
function shellAttitude(shell: ConstellationShell): SatelliteAttitudeOverride | undefined {
  const record = shell as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [field, key] of Object.entries(ATTITUDE_TOML_KEYS)) {
    if (record[key] !== undefined && record[key] !== "") out[field] = record[key];
  }
  return Object.keys(out).length > 0 ? (out as SatelliteAttitudeOverride) : undefined;
}

/** 姿勢 (per-shell attitude override), collapsed with a one-line summary badge. */
function ShellAttitudeSection({
  shell,
  shellIndex,
  errors,
  stationNames,
  onChange,
}: {
  shell: ConstellationShell;
  shellIndex: number;
  errors: ValidationError[];
  stationNames: readonly string[];
  onChange: (updates: Partial<ConstellationShell>) => void;
}) {
  const value = shellAttitude(shell);
  const hasError = errors.some((e) => e.field.startsWith(`shell.${shellIndex}.attitude_`));
  const summary = attitudeOverrideSummary(value) ?? "全体設定";
  const handleChange = (next: SatelliteAttitudeOverride | undefined) => {
    // Every key is written (undefined clears it), so leaving a mode drops its fields.
    const updates: Record<string, unknown> = {};
    for (const [field, key] of Object.entries(ATTITUDE_TOML_KEYS)) {
      updates[key] = next?.[field as keyof SatelliteAttitudeOverride];
    }
    onChange(updates as Partial<ConstellationShell>);
  };
  return (
    <CollapsibleSubsection
      title="姿勢"
      defaultOpen={hasError}
      badge={<span className={`rounded px-1.5 py-0.5 text-[11px] font-normal ${value ? "bg-brand-soft text-brand-text" : "bg-sunken text-fg-subtle"}`}>{summary}</span>}
    >
      <AttitudeOverrideFields
        value={value}
        onChange={handleChange}
        stationNames={stationNames}
        scope="このシェルの全衛星"
        errorFor={(key) => errors.find((e) => e.field === `shell.${shellIndex}.${key}`)?.message}
      />
    </CollapsibleSubsection>
  );
}

const REGION_LABELS: Record<string, string> = {
  global: "全球",
  latitudeBand: "緯度帯",
};

const OBJECTIVE_LABELS: Record<string, string> = {
  minSatellites: "衛星数最小化",
  paretoCountVsAltitude: "衛星数 vs 高度",
  fixedBudget: "固定機数でカバレッジ最大化",
};

/** One line recording that the shell came out of the mission-design wizard. */
function MissionProvenance({
  shell,
  onRedesign,
}: {
  shell: ConstellationShell;
  onRedesign?: (shell: ConstellationShell) => void;
}) {
  const objective = OBJECTIVE_LABELS[shell.mission_objective ?? ""] ?? shell.mission_objective;
  const region = REGION_LABELS[shell.mission_region ?? ""] ?? shell.mission_region ?? "-";
  const band =
    shell.mission_region === "latitudeBand" &&
    shell.mission_lat_min !== undefined &&
    shell.mission_lat_max !== undefined
      ? `${shell.mission_lat_min}–${shell.mission_lat_max}°`
      : null;

  return (
    <p className="text-xs text-fg-muted bg-sunken border border-line rounded px-2 py-1">
      ミッション設計で作成（仰角 {shell.mission_min_elevation ?? "-"}° / 多重度{" "}
      {shell.mission_fold ?? "-"} / 目標 {Number(((shell.mission_availability_target ?? 0.9999) * 100).toFixed(4))}%・{shell.mission_availability_basis === "worstLatitude" ? "最悪緯度" : "領域平均"} / {region}
      {band ? ` ${band}` : ""}{objective ? ` / ${objective}` : ""}）
      {onRedesign && (
        <>
          {" "}
          <button
            type="button"
            onClick={() => onRedesign(shell)}
            className="text-brand-text hover:text-brand-text underline"
          >
            設計をやり直す
          </button>
        </>
      )}
    </p>
  );
}

function SocFeasibilityBadge({ derived }: { derived: ShellDerived | null }) {
  if (!derived || derived.pattern !== "streets_of_coverage") return null;
  const { design } = derived;

  if (design.feasible) {
    return (
      <p className="text-xs inline-flex items-center gap-2 rounded border border-success/40 bg-success-soft text-success px-2 py-1">
        <span>成立</span>
        <span className="text-success">
          {design.planes} 面 × {design.satsPerPlane} 機 = {design.count} 機
        </span>
      </p>
    );
  }

  return (
    <p className="text-xs inline-flex items-center gap-2 rounded border border-brand/40 bg-brand-soft text-brand-text px-2 py-1">
      <span>不成立</span>
      <span className="text-brand-text">
        {Number.isFinite(design.requiredSpanDeg)
          ? `必要 RAAN 範囲 ${design.requiredSpanDeg.toFixed(1)}° を満たす面数が見つかりません`
          : "被覆円が面内でつながりません"}
      </span>
    </p>
  );
}

function num(value: number, digits = 2, unit = ""): string {
  if (!Number.isFinite(value)) return "-";
  return `${Number(value.toFixed(digits))}${unit}`;
}

/** Common derived readout plus the pattern-specific extras. */
function derivedItems(derived: ShellDerived, shell: ConstellationShell): DerivedInfoItem[] {
  // With the failure model active the nominal total is no longer what flies,
  // so the strip shows both (the breakdown lives in `ShellFailureSection`).
  const failure = planShellFailures(shell, derived.totalSats);
  const items: DerivedInfoItem[] = [
    failure.failedCount > 0
      ? {
          label: "総衛星数",
          value: `${derived.totalSats} 機 (稼働 ${failure.activeCount})`,
          help: "公称機数と、故障モデル適用後に実際に配置される機数。",
        }
      : { label: "総衛星数", value: num(derived.totalSats, 0, " 機") },
    { label: "軌道面数", value: num(derived.planes, 0, " 面") },
    {
      label: "1面あたり",
      value: num(derived.satsPerPlane, 2, " 機"),
      help: "総衛星数 ÷ 軌道面数。整数でない場合は面ごとの機数が不均等です。",
    },
    {
      label: "軌道周期",
      value: num(derived.periodMin, 2, " 分"),
      help: "ケプラー周期(摂動なし)。",
    },
    { label: "半長軸", value: num(derived.semiMajorAxisKm, 2, " km") },
    {
      label: "近/遠地点高度",
      value: `${num(derived.perigeeAltitudeKm, 0)} / ${num(derived.apogeeAltitudeKm, 0, " km")}`,
    },
    {
      label: "RAAN間隔",
      value: num(derived.raanSpacingDeg, 3, "°"),
      help: "隣接する軌道面の昇交点赤経の差。",
    },
    {
      label: "面間位相",
      value: num(derived.interPlaneOffsetDeg, 3, "°"),
      help: "次の軌道面へ移るときの平均近点角のオフセット。",
    },
    {
      label: "面内間隔",
      value: num(derived.inPlaneSpacingDeg, 3, "°"),
      help: "同一面内で隣り合う衛星の平均近点角の差。",
    },
  ];

  if (derived.rgt) {
    items.push({
      label: "最寄り回帰比",
      value: `${derived.rgt.repeatOrbits}/${derived.rgt.repeatDays} (誤差 ${derived.rgt.error.toExponential(1)})`,
      help: "この高度・傾斜角に最も近い回帰軌道比 N_S/N_D。",
      tone: derived.rgt.error < 1e-3 ? "ok" : "normal",
    });
  }

  switch (derived.pattern) {
    case "walker_delta":
      items.push(
        { label: "Walker記法", value: derived.walkerNotation },
        {
          label: "等価 N_c (2D-LFC)",
          value: derived.lfcNc === null ? "-" : String(derived.lfcNc),
          help: "この配置を 2D-LFC で表したときの構成番号。整数格子でない場合は -。",
        },
      );
      break;
    case "walker_star":
      items.push(
        { label: "Walker記法", value: derived.walkerNotation },
        {
          label: "RAAN範囲",
          value: "180° (固定)",
          help: "スター配置は半周だけを使うため、RAAN範囲は 180° に固定されます。",
        },
        { label: "Δco (同方向間隔)", value: num(derived.coSpacingDeg, 3, "°") },
        {
          label: "シーム幅",
          value: num(derived.seamDeg, 3, "°"),
          help: "最初と最後の軌道面の間隔。ここだけ逆行方向のすれ違いになります。",
          tone: derived.seamDeg < 0 ? "warn" : "normal",
        },
        {
          label: "極軌道判定",
          value: derived.inclinationPolar ? "OK (80–100°)" : "傾斜角が極軌道から外れています",
          tone: derived.inclinationPolar ? "ok" : "warn",
        },
      );
      break;
    case "streets_of_coverage": {
      const d = derived.design;
      items.push(
        {
          label: "被覆半角 θ",
          value: num(d.thetaDeg, 3, "°"),
          help: "地心から見た被覆円の半径。高度と最低仰角で決まります。",
        },
        {
          label: "ストリート半幅 c₁/c_n",
          value: `${num(d.c1Deg, 2)} / ${num(d.cnDeg, 2, "°")}`,
        },
        {
          label: "必要/実現 RAAN範囲",
          value: `${num(d.requiredSpanDeg, 2)} / ${num(d.achievedSpanDeg, 2, "°")}`,
          tone: d.feasible ? "ok" : "warn",
        },
        { label: "Δco / Δseam", value: `${num(d.deltaCoDeg, 2)} / ${num(d.deltaSeamDeg, 2, "°")}` },
        { label: "面間位相 ω", value: num(d.omegaDeg, 3, "°") },
        {
          label: "多重度 N",
          value: String(d.foldRequested),
          tone: d.foldRequested > 1 ? "warn" : "normal",
          help: "2以上の設計式は近似です。検証結果とずれる可能性があります。",
        },
      );
      break;
    }
    case "flower":
      items.push(
        { label: "回帰比 N_p/N_d", value: `${derived.np}/${derived.nd}` },
        { label: "位相 F_n/F_d/F_h", value: `${derived.fn}/${derived.fd}/${derived.fh}` },
        {
          label: "N_s / N_s,max",
          value: `${num(derived.ns, 0)} / ${num(derived.nsMax, 0)}`,
          tone: derived.ns > derived.nsMax ? "warn" : "normal",
          help: "N_s,max = N_d·F_d/gcd(N_d, N_p·F_n + F_d·F_h)。超えるとスロットが重複します。",
        },
        {
          label: "解かれた半長軸",
          value:
            derived.solvedSemiMajorAxisKm === null
              ? "解なし"
              : num(derived.solvedSemiMajorAxisKm, 3, " km"),
          tone: derived.solvedSemiMajorAxisKm === null ? "warn" : "normal",
        },
        {
          label: "高度の不一致",
          value:
            derived.apogeeAltitudeMismatchKm === null
              ? "-"
              : num(derived.apogeeAltitudeMismatchKm, 3, " km"),
          tone:
            (derived.apogeeAltitudeMismatchKm ?? 0) > 0.01 ? "warn" : "ok",
          help: "格納された高度と回帰条件から解いた高度の差。",
        },
      );
      break;
    case "lattice_flower":
      items.push(
        { label: "格子 N_o × N_so", value: `${num(derived.no, 0)} × ${num(derived.nso, 2)}` },
        { label: "構成番号 N_c", value: String(derived.nc) },
        {
          label: "Walker 等価",
          value: derived.walkerNotation,
          help: "円軌道では Walker Delta と等価です(F = (N_o − N_c) mod N_o)。",
        },
        { label: "等価 F", value: num(derived.walkerF, 0) },
        {
          label: "N_c 範囲判定",
          value: derived.ncAdmissible ? "OK" : "範囲外 (0..N_o−1)",
          tone: derived.ncAdmissible ? "ok" : "warn",
        },
        { label: "ΔM", value: num(derived.deltaMDeg, 3, "°") },
      );
      break;
    case "necklace_flower":
      items.push(
        { label: "格子 N_o × N_so", value: `${num(derived.no, 0)} × ${num(derived.nso, 0)}` },
        { label: "占有パール", value: `${derived.necklace.join(", ") || "-"} (${derived.occupied})` },
        { label: "構成番号 N_c", value: String(derived.nc) },
        {
          label: "Sym(G)",
          value: num(derived.symmetry, 0),
          help: "ネックレスを自分自身に重ねる最小の回転量。k·N_o − N_c を割り切る必要があります。",
        },
        {
          label: "シフト k の許容",
          value: derived.admissible ? `OK (k=${derived.shift})` : `不許容 (k=${derived.shift})`,
          tone: derived.admissible ? "ok" : "warn",
        },
        {
          label: "許容される k",
          value: derived.admissibleShifts.join(", ") || "なし",
        },
        { label: "ΔM", value: num(derived.deltaMDeg, 3, "°") },
        {
          label: "満格子の Walker 記法",
          value: derived.walkerNotation,
          help: "全パールを占有した場合の等価 Walker 記法(参考値)。",
        },
      );
      break;
  }

  return items;
}
