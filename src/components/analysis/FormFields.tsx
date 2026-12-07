// Small form building blocks shared by the analysis input panels
// (回線設計・近接接近評価). Same look as the 軌道寿命 / 日照・電力 forms.
import { useState, type ReactNode } from "react";
import { numericInputValue, parseNumericInput } from "../../lib/numericInput";

export function HelpLabel({ label, help, htmlFor }: { label: string; help?: string; htmlFor?: string }) {
  return (
    <div className="solar-input-label">
      <label htmlFor={htmlFor}>{label}</label>
      {help && (
        <span className="solar-help">
          <button type="button" className="solar-help-button" aria-label={`${label}の説明`}>?</button>
          <span className="solar-help-tooltip">{help}</span>
        </span>
      )}
    </div>
  );
}

/**
 * Number input that keeps the raw text while typing (so "" or "-" are not
 * coerced to 0) and reports NaN for in-progress states. Callers validate.
 */
export function NumberField({ id, label, unit, help, value, step, disabled, onChange }: {
  id: string;
  label: string;
  unit?: string;
  help?: string;
  value: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(numericInputValue(value)));
  const [seen, setSeen] = useState(value);
  // Follow external changes (presets, reset) without fighting the user's typing.
  if (!Object.is(seen, value)) {
    setSeen(value);
    if (!Object.is(parseNumericInput(draft), value)) setDraft(String(numericInputValue(value)));
  }
  return (
    <div className="solar-input-row">
      <HelpLabel label={unit ? `${label} [${unit}]` : label} help={help} htmlFor={id} />
      <input
        id={id}
        className="analysis-input solar-number-input"
        type="number"
        step={step}
        value={draft}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(parseNumericInput(e.target.value));
        }}
      />
    </div>
  );
}

export function FormSection({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="solar-section-block">
      <div className="solar-section-title">{title}</div>
      {note && <div className="solar-section-note">{note}</div>}
      <div className="solar-form-grid">{children}</div>
    </div>
  );
}
