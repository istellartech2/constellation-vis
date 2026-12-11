import { cn } from "../../lib/utils";

/** Keep related settings mounted so moving between groups preserves drafts. */
export default function PanelNavigation<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="mb-4 flex border-b border-line">
      {options.map(option => (
        <button key={option.value} type="button" data-slot="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn("min-h-10 flex-1 border-b-2 text-[13px] font-medium transition-colors hover:text-fg",
            option.value === value ? "border-brand text-brand-text" : "border-transparent text-fg-muted")}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
