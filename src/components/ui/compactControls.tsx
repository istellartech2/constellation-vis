import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { Checkbox } from "./checkbox";
import { Label } from "./label";
import { parseNumericInput } from "../../lib/numericInput";

/**
 * Compact control primitives shared by the 通信 / 表示 tabs.
 * Long explanations live behind a HelpTip (ⓘ) instead of always-visible
 * paragraphs, so sections stay short in the narrow side panel.
 */

const HELP_BUBBLE_W = 256;
/** Rough bubble height used to decide whether to flip above the icon. */
const HELP_BUBBLE_EST_H = 120;

/** ⓘ button that shows an explanation in an overlay bubble on hover/click. */
export function HelpTip({ text }: { text: string }) {
  const tipId = useId();
  // position: fixed + ビューポート内へのクランプで、パネルの overflow に
  // クリップされて右側が見切れる問題を避ける。
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  function open() {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - HELP_BUBBLE_W - 8));
    if (r.bottom + HELP_BUBBLE_EST_H > window.innerHeight) {
      setPos({ left, bottom: window.innerHeight - r.top + 4 }); // 下に入らなければ上へ
    } else {
      setPos({ left, top: r.bottom + 4 });
    }
  }
  const close = () => setPos(null);

  return (
    <span className="inline-flex shrink-0" onMouseEnter={open} onMouseLeave={close}>
      <button
        ref={btnRef}
        type="button"
        data-slot="icon-button"
        aria-label="説明を表示"
        aria-describedby={pos ? tipId : undefined}
        onFocus={open}
        onBlur={close}
        onClick={() => (pos ? close() : open())}
        className="p-0.5 bg-transparent border-0 text-fg-subtle hover:text-fg-muted transition-colors"
      >
        <Info className="h-3 w-3" />
      </button>
      {pos && createPortal(
        <span
          id={tipId}
          role="tooltip"
          style={{
            position: "fixed",
            left: pos.left,
            top: pos.top,
            bottom: pos.bottom,
            width: HELP_BUBBLE_W,
            // 祖先の font-size(em 連鎖)・whitespace-nowrap に影響されないよう明示する
            fontSize: 12,
            lineHeight: 1.6,
            whiteSpace: "normal",
            textAlign: "left",
          }}
          className="pointer-events-none z-[400] rounded-md border border-line-strong bg-sunken p-2 text-fg shadow-lg"
        >
          {text}
        </span>, document.body
      )}
    </span>
  );
}

/** 1 行に収まるコンパクトなラベル + スライダー + 値の表示。 */
export function InlineSlider({
  label,
  labelW = "w-14",
  value,
  min,
  max,
  step,
  format,
  help,
  onChange,
}: {
  label: string;
  /** Tailwind width class for the label column (aligns rows within a section). */
  labelW?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  help?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span
        className={`text-xs text-fg-muted ${labelW} shrink-0 inline-flex items-center gap-0.5 whitespace-nowrap`}
      >
        {label}
        {help && <HelpTip text={help} />}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex-1 min-w-0"
      />
      <span className="text-xs text-fg-muted tabular-nums w-[72px] text-right shrink-0">
        {format(value)}
      </span>
    </div>
  );
}

/**
 * Small numeric field for exact values next to a slider. Keeps the typed
 * text as a draft (so it can be cleared or hold "-" mid-edit), commits only
 * finite values clamped to [min, max], and shows the committed value again
 * on blur.
 */
export function CompactNumberInput({
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  ariaLabel: string;
  onChange: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      inputMode="decimal"
      data-slot="input"
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={step}
      value={draft ?? String(value)}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = parseNumericInput(e.target.value);
        if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") setDraft(null);
      }}
      className="w-16 rounded border border-line-strong bg-sunken px-1.5 py-0.5 text-right text-xs tabular-nums text-fg focus:border-brand focus:outline-none"
    />
  );
}

/** ラベルと値を上の行、スライダーを全幅で下の行に置く、読みやすさ優先のスライダー。 */
export function FieldSlider({
  label,
  value,
  min,
  max,
  step,
  format,
  help,
  onChange,
  numberInput,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  help?: string;
  onChange: (v: number) => void;
  /** Show a number field (with this unit after it) instead of the formatted value, for typing exact values. */
  numberInput?: { unit: string; step?: number };
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-0.5 text-xs text-fg">
          {label}
          {help && <HelpTip text={help} />}
        </span>
        {numberInput ? (
          <span className="inline-flex items-center gap-1 text-xs text-fg">
            <CompactNumberInput
              value={value}
              min={min}
              max={max}
              step={numberInput.step ?? step}
              ariaLabel={`${label}（${numberInput.unit}）`}
              onChange={onChange}
            />
            {numberInput.unit}
          </span>
        ) : (
          <span className="text-xs font-medium tabular-nums text-fg">{format(value)}</span>
        )}
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full"
      />
    </div>
  );
}

/**
 * A titled block inside a section. `analysis` marks values that feed the
 * visibility checks and analyses, so they read apart from look-only settings.
 */
export function FieldGroup({
  title,
  analysis = false,
  children,
}: {
  title: string;
  analysis?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 border-b border-line pb-1">
        <span className="text-[11px] font-semibold text-fg-muted">{title}</span>
        {analysis && <AnalysisBadge />}
      </div>
      {children}
    </div>
  );
}

/** Label on the left, colour swatch on the right: one full row per colour. */
export function ColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (color: string) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-sm text-fg">
      {label}
      <input
        type="color"
        className="option-color-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={label.endsWith("色") ? label : `${label}の色`}
      />
    </label>
  );
}

/** ラベル + カラースウォッチのコンパクトな 1 組(横に並べて使う)。 */
export function ColorChip({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (color: string) => void;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
      {label}
      <input
        type="color"
        className="option-color-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={label.endsWith("色") ? label : `${label}の色`}
      />
    </label>
  );
}

/** Segmented control (2–4 mutually exclusive options) used across the panel. */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="flex w-full gap-1 rounded-lg border border-line bg-sunken p-[3px]"
    >
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-slot="button"
            onClick={() => onChange(o.value)}
            className={`h-7 flex-1 rounded-md px-2 text-xs font-medium transition-colors ${
              selected ? "bg-seg-active text-fg shadow-sm" : "text-fg-muted hover:text-fg"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Checkbox + label row; `trailing` (e.g. a colour swatch) sits at the right edge. */
export function CheckRow({
  id,
  checked,
  onChange,
  label,
  trailing,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="min-w-0 flex-1 cursor-pointer text-sm font-normal text-fg">
        {label}
      </Label>
      {trailing}
    </div>
  );
}

/** Marks a section whose values change analysis and visibility results, not just the look. */
export function AnalysisBadge() {
  return (
    <span
      className="shrink-0 rounded-full bg-brand-soft px-1.5 py-0.5 text-[10px] leading-none text-brand-text"
      title="この値は解析・可視判定の結果に影響します"
    >
      解析に使用
    </span>
  );
}
