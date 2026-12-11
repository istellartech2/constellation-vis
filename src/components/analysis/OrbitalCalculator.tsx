// 軌道計算機: カテゴリ → 計算機 → 入力 → 結果。計算は入力のたびに即時。
// 計算機の中身は src/lib/orbitalCalculator/registry.ts が宣言する。
import { useMemo, useState } from "react";
import {
  CALCULATORS,
  CALCULATOR_CATEGORIES,
  defaultInputValues,
  runCalculator,
  type CalculatorCategory,
  type CalculatorDefinition,
  type CalculatorRow,
} from "../../lib/orbitalCalculator/registry";
import { numericInputValue, parseNumericInput } from "../../lib/numericInput";
import { formatNumber } from "./utils/chartBase";

function formatRowValue(row: CalculatorRow): string {
  if (row.value === null) return "—";
  if (typeof row.value === "string") return row.value;
  const abs = Math.abs(row.value);
  if (abs !== 0 && (abs < 1e-3 || abs >= 1e7)) return row.value.toExponential(Math.max(2, (row.digits ?? 3) - 1));
  return formatNumber(row.value, row.digits ?? 3);
}

export default function OrbitalCalculator() {
  const [category, setCategory] = useState<CalculatorCategory>(CALCULATOR_CATEGORIES[0]);
  const inCategory = useMemo(() => CALCULATORS.filter((d) => d.category === category), [category]);
  const [selectedId, setSelectedId] = useState(inCategory[0].id);
  const def = CALCULATORS.find((d) => d.id === selectedId && d.category === category) ?? inCategory[0];
  // Per-calculator inputs survive switching back and forth.
  const [valuesById, setValuesById] = useState<Record<string, Record<string, number>>>({});
  const values = valuesById[def.id] ?? defaultInputValues(def);
  const result = useMemo(() => runCalculator(def, values), [def, values]);

  const setValue = (key: string, value: number) => setValuesById((prev) => ({ ...prev, [def.id]: { ...values, [key]: value } }));
  // Bumped on reset so the inputs (which keep their own draft text) remount.
  const [resetNonce, setResetNonce] = useState(0);
  const resetValues = () => {
    setValuesById((prev) => ({ ...prev, [def.id]: defaultInputValues(def) }));
    setResetNonce((n) => n + 1);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="analysis-toolbar">
        <label className="analysis-input-label">
          分類
          <select
            className="analysis-input"
            value={category}
            onChange={(e) => {
              const next = e.target.value as CalculatorCategory;
              setCategory(next);
              setSelectedId(CALCULATORS.find((d) => d.category === next)!.id);
            }}
          >
            {CALCULATOR_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="analysis-input-label">
          計算項目
          <select className="analysis-input" value={def.id} onChange={(e) => setSelectedId(e.target.value)} style={{ minWidth: 260 }}>
            {inCategory.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </select>
        </label>
        <button type="button" onClick={resetValues} className="analysis-secondary-button">初期値に戻す</button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="grid gap-3 md:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
          <section className="solar-panel">
            <div className="solar-panel-header">
              <div>
                <h4 className="solar-panel-title">{def.title}</h4>
                <div className="solar-panel-subtitle">{def.description}</div>
              </div>
            </div>
            <div className="solar-section-block">
              <div className="solar-form-grid">
                {def.inputs.map((input) => (
                  <CalculatorNumberInput key={`${def.id}-${input.key}-${resetNonce}`} def={def} inputKey={input.key} value={values[input.key]} onCommit={setValue} />
                ))}
              </div>
            </div>
          </section>

          <section className="solar-panel" aria-live="polite">
            <div className="solar-panel-header">
              <h4 className="solar-panel-title">計算結果</h4>
              <span className="text-xs text-brand-text">入力に合わせて更新</span>
            </div>
            {"error" in result ? (
              <div className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">{result.error}</div>
            ) : (
              <>
                <dl className="analysis-metric-list">
                  {result.output.rows.map((row) => (
                    <div key={row.label} className="analysis-metric">
                      <dt>{row.label}</dt>
                      <dd className="tabular-nums">
                        {formatRowValue(row)}
                        {row.value !== null && row.unit ? ` ${row.unit}` : ""}
                      </dd>
                    </div>
                  ))}
                </dl>
                {result.output.notes && result.output.notes.length > 0 && (
                  <ul className="mt-2 list-disc pl-5 text-xs text-fg-muted">
                    {result.output.notes.map((note) => <li key={note}>{note}</li>)}
                  </ul>
                )}
              </>
            )}
            <p className="mt-3 text-xs text-fg-subtle">前提: {def.assumptions}</p>
          </section>
        </div>
        <p className="mt-3 text-xs text-fg-subtle">
          概念設計の当たりを付けるための概算です。時系列での評価は各解析（地上局アクセス・軌道寿命・日照電力など）を使ってください。
          式は Orbital Engineering Lab（Apache-2.0）の orbital calculator を移植しています。
        </p>
      </div>
    </div>
  );
}

/** Keeps the raw text while typing so "-" or an empty field are not coerced to 0. */
function CalculatorNumberInput({ def, inputKey, value, onCommit }: { def: CalculatorDefinition; inputKey: string; value: number; onCommit: (key: string, value: number) => void }) {
  const input = def.inputs.find((i) => i.key === inputKey)!;
  const [draft, setDraft] = useState<string>(String(numericInputValue(value)));
  const id = `calc-${def.id}-${input.key}`;
  return (
    <div className="solar-input-row">
      <label htmlFor={id} className="solar-input-label">
        <span>{input.label}{input.unit ? ` [${input.unit}]` : ""}</span>
      </label>
      <input
        id={id}
        className="analysis-input solar-number-input"
        type="number"
        step={input.step}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          onCommit(input.key, parseNumericInput(e.target.value));
        }}
      />
    </div>
  );
}
