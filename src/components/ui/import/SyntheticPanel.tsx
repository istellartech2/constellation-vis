import { useState } from "react";
import { cn } from "../../../lib/utils";
import {
  SYNTHETIC_COUNTS,
  SYNTHETIC_PRESETS,
  type SyntheticPreset,
} from "../../../lib/syntheticCatalogs";
import { DestinationPicker, ImportFooter, ImportStatus } from "./ImportParts";
import { destinationBlock, type ImportTargets } from "./importTargets";
import { useCatalogWorker } from "./useCatalogWorker";

export default function SyntheticPanel({ targets }: { targets: ImportTargets }) {
  const [preset, setPreset] = useState<SyntheticPreset>("starmind");
  const [count, setCount] = useState<number>(SYNTHETIC_COUNTS[1]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const worker = useCatalogWorker();
  const info = SYNTHETIC_PRESETS.find((p) => p.id === preset)!;
  const epoch = new Date(targets.startText + "Z");

  async function generate() {
    setError(null);
    setBusy(`${info.label}を${count.toLocaleString()}機生成中…`);
    const result = await worker.run({ kind: "synthetic", preset, count, epochMs: epoch.getTime() });
    setBusy(null);
    if (!result.ok) { setError(result.message); return; }
    targets.addLayer({
      name: `${info.label} ${count.toLocaleString()}機`,
      kind: "synthetic",
      detail: preset === "starmind"
        ? `FCC公称軌道に基づく合成 · 低傾斜＋太陽同期系 · 基準 ${targets.startText.replace("T", " ")} UTC`
        : "負荷試験用 · 実在しない衛星",
      catalog: result.catalog,
    });
    targets.close();
  }

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 space-y-4">
        <p className="text-xs text-fg-muted">公開情報からの推定や負荷試験のための、実在しない衛星群を生成します。生成した衛星は表示専用で、実在の衛星と区別して描きます。</p>
        <section>
          <h3 className="text-sm font-semibold">プリセット</h3>
          <div role="radiogroup" aria-label="プリセット" className="mt-1.5 grid gap-1.5">
            {SYNTHETIC_PRESETS.map((p) => {
              const selected = preset === p.id;
              return (
                <button key={p.id} type="button" role="radio" aria-checked={selected} disabled={busy !== null} onClick={() => setPreset(p.id)}
                  className={cn("rounded-md border px-3 py-2 text-left transition-colors", selected ? "border-brand bg-brand-soft" : "border-line bg-raised hover:bg-raised-hover hover:border-line-strong")}>
                  <span className="block text-sm font-medium">{p.label}</span>
                  <span className="block text-[11px] leading-snug text-fg-muted">{p.summary}</span>
                </button>
              );
            })}
          </div>
        </section>

        {preset === "starmind" && (
          <details className="rounded-md border border-line px-3 py-2 text-xs text-fg-muted">
            <summary className="cursor-pointer text-fg">推定の根拠と仮定</summary>
            <ul className="mt-2 list-disc space-y-1 pl-4 leading-relaxed">
              <li>FCCの2026年11月25日付決定書にある公称高度550–1,002 kmの6群を使います。600 km超での配備には最終デブリ対策を含む変更申請が必要です。 <a href="https://docs.fcc.gov/public/attachments/DA-26-1273A1.pdf" target="_blank" rel="noopener noreferrer" className="text-brand-text hover:underline">FCC決定書</a></li>
              <li>SpaceXの代表構成の収容機数に比例して配分します。低傾斜群の軌道面は全周に広げ、高傾斜群は開始時刻の昼夜境界に合わせます。</li>
              <li>円軌道とし、最下段の低傾斜群（26–32°）は30°で代表します。高傾斜群は公称傾斜角を使うため、時刻を進めると昼夜境界からずれる場合があります。</li>
            </ul>
          </details>
        )}

        <section>
          <h3 className="text-sm font-semibold">機数</h3>
          <div role="radiogroup" aria-label="機数" className="mt-1.5 grid grid-cols-3 gap-1.5">
            {SYNTHETIC_COUNTS.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={count === n} disabled={busy !== null} onClick={() => setCount(n)}
                className={cn("h-9 rounded-md border text-sm tabular-nums transition-colors", count === n ? "border-brand bg-brand-soft font-semibold" : "border-line bg-raised hover:bg-raised-hover")}>
                {n.toLocaleString()}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-fg-muted">基準日時は現在の開始時刻（{targets.startText.replace("T", " ")} UTC）です。</p>
        </section>

        <DestinationPicker value="layer" onChange={() => {}} count={count} targets={targets} fixed="layer" />
        <ImportStatus busy={busy} onCancel={() => { worker.stop(); setBusy(null); }} error={error} />
      </div>
      <ImportFooter
        hint="表示レイヤーに追加し、3Dビューにすぐ表示します。"
        primaryLabel={`${count.toLocaleString()} 機を生成して追加`}
        onPrimary={() => void generate()}
        disabled={!Number.isFinite(epoch.getTime()) || destinationBlock("layer", count, targets) !== null}
        busy={busy !== null}
        onCancel={targets.close}
      />
    </>
  );
}
