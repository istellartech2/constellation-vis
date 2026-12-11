import type { GroundStationDraft, GroundStationValidationError } from "../../lib/groundStationSerializer";
import { VISIBILITY_MODE_OPTIONS } from "../../lib/groundStationSerializer";
import type { VisibilityMode } from "../../lib/groundStations";
import { numericInputValue, parseNumericInput } from "../../lib/numericInput";


interface Props {
  station: GroundStationDraft;
  index: number;
  errors: GroundStationValidationError[];
  onChange: (updates: Partial<GroundStationDraft>) => void;
}

export default function GroundStationForm({ station, index, errors, onChange }: Props) {
  const fieldError = (name: string) =>
    errors.find((e) => e.stationId === station.id && e.field === `station.${index}.${name}`);

  const inputCls = (hasErr: boolean) =>
    `w-full px-2 py-1 text-sm bg-sunken border rounded focus:outline-none text-fg ${
      hasErr ? "border-danger" : "border-line-strong focus:border-brand"
    }`;

  return (
    <div className="p-3 space-y-3">
      <h4 className="text-sm font-semibold">位置</h4>
      <Field label="地上局名" error={fieldError("name")?.message}>
        <input
          type="text"
          value={station.name}
          onChange={(e) => onChange({ name: e.target.value })}
          className={inputCls(!!fieldError("name"))}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="緯度（北＋ / 南−）°" error={fieldError("latitudeDeg")?.message}>
          <input
            type="number"
            step="0.0001"
            value={numericInputValue(station.latitudeDeg)}
            onChange={(e) => onChange({ latitudeDeg: parseNumericInput(e.target.value) })}
            className={inputCls(!!fieldError("latitudeDeg"))}
          />
        </Field>
        <Field label="経度（東＋ / 西−）°" error={fieldError("longitudeDeg")?.message}>
          <input
            type="number"
            step="0.0001"
            value={numericInputValue(station.longitudeDeg)}
            onChange={(e) => onChange({ longitudeDeg: parseNumericInput(e.target.value) })}
            className={inputCls(!!fieldError("longitudeDeg"))}
          />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="高度（km）" error={fieldError("heightKm")?.message}>
          <input
            type="number"
            step="0.001"
            value={numericInputValue(station.heightKm)}
            onChange={(e) => onChange({ heightKm: parseNumericInput(e.target.value) })}
            className={inputCls(!!fieldError("heightKm"))}
          />
        </Field>
        <Field label="最低仰角（°）" error={fieldError("minElevationDeg")?.message}>
          <input
            type="number"
            step="0.1"
            value={numericInputValue(station.minElevationDeg)}
            onChange={(e) => onChange({ minElevationDeg: parseNumericInput(e.target.value) })}
            className={inputCls(!!fieldError("minElevationDeg"))}
          />
        </Field>
      </div>

      <h4 className="border-t border-line pt-3 text-sm font-semibold">可視条件</h4>
      <p className="text-xs leading-relaxed text-fg-muted">{station.visibilityMode === "off_nadir_only" || station.visibilityMode === "and"
          ? "オフナディア角は、衛星の真下と地上局の方向がなす角です。"
          : "最低仰角を上げると、地平線に近い衛星を除外します。"}</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="可視判定モード">
          <select
            value={station.visibilityMode ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              onChange({ visibilityMode: v === "" ? undefined : (v as VisibilityMode) });
            }}
            className={inputCls(false)}
          >
            {VISIBILITY_MODE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="最大オフナディア角（°）" error={fieldError("maxOffNadirDeg")?.message}>
          <input
            type="number"
            step="0.1"
            value={station.maxOffNadirDeg ?? ""}
            placeholder="(未指定)"
            onChange={(e) => {
              const v = e.target.value;
              onChange({ maxOffNadirDeg: v === "" ? undefined : parseFloat(v) });
            }}
            className={inputCls(!!fieldError("maxOffNadirDeg"))}
          />
        </Field>
      </div>
    </div>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="text-xs text-fg-muted mb-1 block">{label}</span>
      {children}
      {error && <span className="block text-xs text-danger mt-1">{error}</span>}
    </label>
  );
}
