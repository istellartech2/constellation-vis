/**
 * 衛星—地上局 RF 回線設計（リンクバジェット）。
 *
 * 自由空間の回線式は Orbital Engineering Lab（OEL, Apache-2.0, Copyright 2026
 * adamcohen8）の `sim/analysis/directed_link.py::free_space_link_ledger` と同じ順序・
 * 定義で、降雨減衰は同 `sim/pro_communications/atmosphere.py` の ITU-R P.838-3 /
 * P.618-14 §2.2.1.1 実装を TypeScript に移植したもの。大気ガス減衰は P.676 の
 * 線スペクトル計算の代わりに「天頂減衰 ÷ sin(仰角)」の簡易式を使う。
 *
 * 単位: 周波数 Hz（入力の一部は GHz）、距離 km、電力 W / dBW、利得 dBi、雑音温度 K。
 */
import { SPEED_OF_LIGHT_M_S } from "./orbitalPhysics";
import * as satellite from "satellite.js";
import type { GroundStation } from "./groundStations";
import { computeOffNadirAngleRad, passesVisibilityCriteria } from "./visibility";

export { SPEED_OF_LIGHT_M_S };
export const BOLTZMANN_J_K = 1.380649e-23;
/** 大気損失（ガス・降雨）を評価する最低仰角。OEL の P.618 実装の下限に合わせる。 */
export const ATMOSPHERE_MIN_ELEVATION_DEG = 5;

export type LinkDirection = "downlink" | "uplink";

export interface LinkBudgetParams {
  direction: LinkDirection;
  frequencyGHz: number;
  txPowerW: number;
  txGainDbi: number;
  txLineLossDb: number;
  rxGainDbi: number;
  rxLineLossDb: number;
  /** 受信系の雑音温度 [K]（アンテナ雑音＋受信機）。 */
  systemNoiseTempK: number;
  /** 偏波損失・指向損失・実装損失などのまとめ [dB]。 */
  miscLossDb: number;
  dataRateBps: number;
  /** 変調・符号化方式の所要 Eb/N0 [dB]。 */
  requiredEbN0Db: number;
  /** 回線成立とみなすのに確保したいマージン [dB]（0 なら Eb/N0 ≥ 所要値で成立）。 */
  requiredMarginDb: number;
  /** 地上局での大気ガスの天頂減衰 [dB]。斜め経路は ÷ sin(仰角)。 */
  gaseousZenithLossDb: number;
  /** 0.01 % 時間率の降雨強度 R0.01 [mm/h]。0 で降雨減衰なし。 */
  rainRateR001MmH: number;
  /** 降雨高 [km]（ITU-R P.839 の h0 + 0.36 km。中緯度でおよそ 3〜5 km）。 */
  rainHeightKm: number;
  /** 降雨減衰を評価する年間時間率 p [%]（0.001〜5）。0.1 % なら可用度 99.9 % 相当。 */
  rainExceedancePercent: number;
  /** 偏波の傾き τ [deg]（水平 0°、垂直 90°、円偏波 45°）。 */
  polarizationTiltDeg: number;
}

/** X 帯ダウンリンク（小型衛星 → 3.7 m 局）の例。 */
export const DEFAULT_LINK_BUDGET_PARAMS: LinkBudgetParams = {
  direction: "downlink",
  frequencyGHz: 8.2,
  txPowerW: 5,
  txGainDbi: 6,
  txLineLossDb: 1,
  rxGainDbi: 47,
  rxLineLossDb: 0.5,
  systemNoiseTempK: 200,
  miscLossDb: 2,
  dataRateBps: 50e6,
  requiredEbN0Db: 4.4,
  requiredMarginDb: 3,
  gaseousZenithLossDb: 0.05,
  rainRateR001MmH: 0,
  rainHeightKm: 4.5,
  rainExceedancePercent: 0.1,
  polarizationTiltDeg: 45,
};

export class LinkBudgetInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkBudgetInputError";
  }
}

export function validateLinkBudgetParams(p: LinkBudgetParams): void {
  const positive: Array<[keyof LinkBudgetParams, string]> = [
    ["frequencyGHz", "周波数"],
    ["txPowerW", "送信電力"],
    ["systemNoiseTempK", "システム雑音温度"],
    ["dataRateBps", "データレート"],
    ["rainHeightKm", "降雨高"],
  ];
  for (const [key, label] of positive) {
    const value = p[key] as number;
    if (!Number.isFinite(value) || value <= 0) throw new LinkBudgetInputError(`${label} は正の値で入力してください。`);
  }
  const nonnegative: Array<[keyof LinkBudgetParams, string]> = [
    ["txLineLossDb", "送信給電損失"],
    ["rxLineLossDb", "受信給電損失"],
    ["miscLossDb", "その他損失"],
    ["gaseousZenithLossDb", "大気ガス天頂減衰"],
    ["rainRateR001MmH", "降雨強度"],
  ];
  for (const [key, label] of nonnegative) {
    const value = p[key] as number;
    if (!Number.isFinite(value) || value < 0) throw new LinkBudgetInputError(`${label} は 0 以上で入力してください。`);
  }
  for (const [value, label] of [[p.txGainDbi, "送信アンテナ利得"], [p.rxGainDbi, "受信アンテナ利得"], [p.requiredEbN0Db, "所要 Eb/N0"], [p.requiredMarginDb, "所要マージン"], [p.polarizationTiltDeg, "偏波傾き"]] as const) {
    if (!Number.isFinite(value)) throw new LinkBudgetInputError(`${label} を入力してください。`);
  }
  if (!(p.rainExceedancePercent >= 0.001 && p.rainExceedancePercent <= 5)) throw new LinkBudgetInputError("降雨の時間率は 0.001〜5 % で入力してください。");
  if (p.rainRateR001MmH > 0 && p.frequencyGHz > 55) throw new LinkBudgetInputError("P.618 の降雨減衰は 55 GHz 以下が対象です。");
}

// ---------------------------------------------------------------- 自由空間

export function freeSpacePathLossDb(rangeKm: number, frequencyHz: number): number {
  return 20 * Math.log10((4 * Math.PI * rangeKm * 1000 * frequencyHz) / SPEED_OF_LIGHT_M_S);
}

export function noiseDensityDbwHz(systemNoiseTempK: number): number {
  return 10 * Math.log10(BOLTZMANN_J_K * systemNoiseTempK);
}

// ---------------------------------------------------------------- ITU-R P.838-3（降雨の比減衰）

type P838Table = { rows: Array<[number, number, number]>; m: number; c: number };
const P838_KH: P838Table = { rows: [[-5.3398, -0.10008, 1.13098], [-0.35351, 1.2697, 0.454], [-0.23789, 0.86036, 0.15354], [-0.94158, 0.64552, 0.16817]], m: -0.18961, c: 0.71147 };
const P838_KV: P838Table = { rows: [[-3.80595, 0.56934, 0.81061], [-3.44965, -0.22911, 0.51059], [-0.39902, 0.73042, 0.11899], [0.50167, 1.07319, 0.27195]], m: -0.16398, c: 0.63297 };
const P838_AH: P838Table = { rows: [[-0.14318, 1.82442, -0.55187], [0.29591, 0.77564, 0.19822], [0.32177, 0.63773, 0.13164], [-5.3761, -0.9623, 1.47828], [16.1721, -3.2998, 3.4399]], m: 0.67849, c: -1.95537 };
const P838_AV: P838Table = { rows: [[-0.07771, 2.3384, -0.76284], [0.56727, 0.95545, 0.54039], [-0.20238, 1.1452, 0.26809], [-48.2991, 0.791669, 0.116226], [48.5833, 0.791459, 0.116479]], m: -0.053739, c: 0.83433 };

function p838Coefficient(frequencyGHz: number, table: P838Table, log: boolean): number {
  const lf = Math.log10(frequencyGHz);
  let sum = 0;
  for (const [a, b, c] of table.rows) sum += a * Math.exp(-(((lf - b) / c) ** 2));
  const value = sum + table.m * lf + table.c;
  return log ? 10 ** value : value;
}

/** P.838-3 式 (2)〜(5): 仰角と偏波で補正した k と α。 */
export function p838RainCoefficients(frequencyGHz: number, elevationDeg: number, polarizationTiltDeg: number): { k: number; alpha: number } {
  if (!(frequencyGHz >= 1 && frequencyGHz <= 1000)) throw new LinkBudgetInputError("P.838-3 は 1〜1000 GHz が対象です。");
  const kh = p838Coefficient(frequencyGHz, P838_KH, true);
  const kv = p838Coefficient(frequencyGHz, P838_KV, true);
  const ah = p838Coefficient(frequencyGHz, P838_AH, false);
  const av = p838Coefficient(frequencyGHz, P838_AV, false);
  const geometry = Math.cos((elevationDeg * Math.PI) / 180) ** 2 * Math.cos((2 * polarizationTiltDeg * Math.PI) / 180);
  const k = 0.5 * (kh + kv + (kh - kv) * geometry);
  const alpha = (0.5 * (kh * ah + kv * av + (kh * ah - kv * av) * geometry)) / k;
  return { k, alpha };
}

export function p838SpecificRainAttenuationDbPerKm(frequencyGHz: number, rainRateMmH: number, elevationDeg: number, polarizationTiltDeg: number): number {
  const { k, alpha } = p838RainCoefficients(frequencyGHz, elevationDeg, polarizationTiltDeg);
  return k * rainRateMmH ** alpha;
}

// ---------------------------------------------------------------- ITU-R P.618-14 §2.2.1.1（降雨減衰）

export interface RainAttenuationInput {
  frequencyGHz: number;
  elevationDeg: number;
  stationLatitudeDeg: number;
  stationHeightKm: number;
  rainHeightKm: number;
  rainRateR001MmH: number;
  polarizationTiltDeg: number;
  exceedancePercent: number;
}

/** 時間率 p [%] で超過される降雨減衰 [dB]。仰角は 5° 以上で評価する。 */
export function p618RainAttenuationDb(input: RainAttenuationInput): number {
  const f = input.frequencyGHz;
  const el = Math.max(ATMOSPHERE_MIN_ELEVATION_DEG, Math.min(90, input.elevationDeg));
  const p = input.exceedancePercent;
  const lat = input.stationLatitudeDeg;
  const R = input.rainRateR001MmH;
  const dh = input.rainHeightKm - input.stationHeightKm;
  if (!(R > 0) || !(dh > 0) || f < 1) return 0;
  const theta = (el * Math.PI) / 180;
  const sinT = Math.sin(theta);
  const slant = el >= 5 ? dh / sinT : (2 * dh) / (Math.sqrt(sinT * sinT + (2 * dh) / 8500) + sinT);
  const horizontal = slant * Math.cos(theta);
  const gamma = p838SpecificRainAttenuationDbPerKm(f, R, el, input.polarizationTiltDeg);
  const r001 = 1 / (1 + 0.78 * Math.sqrt((horizontal * gamma) / f) - 0.38 * (1 - Math.exp(-2 * horizontal)));
  const zeta = (Math.atan2(dh, horizontal * r001) * 180) / Math.PI;
  const rainPath = zeta > el ? (horizontal * r001) / Math.cos(theta) : dh / sinT;
  const chi = Math.max(36 - Math.abs(lat), 0);
  const v001 = 1 / (1 + Math.sqrt(sinT) * ((31 * (1 - Math.exp(-el / (1 + chi))) * Math.sqrt(rainPath * gamma)) / f ** 2 - 0.45));
  const a001 = gamma * rainPath * v001;
  let beta = 0;
  if (p < 1 && Math.abs(lat) < 36) beta = el >= 25 ? -0.005 * (Math.abs(lat) - 36) : -0.005 * (Math.abs(lat) - 36) + 1.8 - 4.25 * sinT;
  const exponent = -(0.655 + 0.033 * Math.log(p) - 0.045 * Math.log(Math.max(a001, 1e-300)) - beta * (1 - p) * sinT);
  return a001 * (p / 0.01) ** exponent;
}

export function gaseousSlantLossDb(zenithLossDb: number, elevationDeg: number): number {
  return zenithLossDb / Math.sin((Math.max(ATMOSPHERE_MIN_ELEVATION_DEG, elevationDeg) * Math.PI) / 180);
}

// ---------------------------------------------------------------- 回線計算（1 サンプル）

export interface LinkLedger {
  fsplDb: number;
  eirpDbw: number;
  gaseousLossDb: number;
  rainLossDb: number;
  receivedPowerDbw: number;
  /** 受信 G/T [dB/K]（給電損失込み、参考値）。 */
  gOverTDbK: number;
  cn0DbHz: number;
  ebN0Db: number;
  /** Eb/N0 − 所要 Eb/N0 [dB]。 */
  marginDb: number;
  /** 所要マージンを確保したまま流せる最大データレート [bps]。 */
  maxDataRateBps: number;
}

export interface LinkSite {
  latitudeDeg: number;
  heightKm: number;
}

export function computeLinkLedger(rangeKm: number, elevationDeg: number, site: LinkSite, p: LinkBudgetParams): LinkLedger {
  const frequencyHz = p.frequencyGHz * 1e9;
  const fsplDb = freeSpacePathLossDb(rangeKm, frequencyHz);
  const eirpDbw = 10 * Math.log10(p.txPowerW) + p.txGainDbi - p.txLineLossDb;
  const gaseousLossDb = gaseousSlantLossDb(p.gaseousZenithLossDb, elevationDeg);
  const rainLossDb = p.rainRateR001MmH > 0
    ? p618RainAttenuationDb({
        frequencyGHz: p.frequencyGHz,
        elevationDeg,
        stationLatitudeDeg: site.latitudeDeg,
        stationHeightKm: site.heightKm,
        rainHeightKm: p.rainHeightKm,
        rainRateR001MmH: p.rainRateR001MmH,
        polarizationTiltDeg: p.polarizationTiltDeg,
        exceedancePercent: p.rainExceedancePercent,
      })
    : 0;
  const receivedPowerDbw = eirpDbw + p.rxGainDbi - fsplDb - p.rxLineLossDb - p.miscLossDb - gaseousLossDb - rainLossDb;
  const cn0DbHz = receivedPowerDbw - noiseDensityDbwHz(p.systemNoiseTempK);
  const ebN0Db = cn0DbHz - 10 * Math.log10(p.dataRateBps);
  return {
    fsplDb,
    eirpDbw,
    gaseousLossDb,
    rainLossDb,
    receivedPowerDbw,
    gOverTDbK: p.rxGainDbi - p.rxLineLossDb - 10 * Math.log10(p.systemNoiseTempK),
    cn0DbHz,
    ebN0Db,
    marginDb: ebN0Db - p.requiredEbN0Db,
    maxDataRateBps: 10 ** ((cn0DbHz - p.requiredEbN0Db - p.requiredMarginDb) / 10),
  };
}

// ---------------------------------------------------------------- 時系列とパス集計

export interface LinkBudgetSample extends Partial<LinkLedger> {
  timeMs: number;
  elevationDeg: number;
  rangeKm: number;
  /** 地上局の可視条件（最低仰角・可視判定モード）を満たすか。 */
  visible: boolean;
  /** 可視かつ マージン ≥ 所要マージン。 */
  closed: boolean;
}

export interface LinkPass {
  startMs: number;
  endMs: number;
  durationS: number;
  maxElevationDeg: number;
  minRangeKm: number;
  /** パス中の最小／最大マージン [dB]。 */
  minMarginDb: number;
  maxMarginDb: number;
  /** 所要マージンを満たした時間 [s]。 */
  closedDurationS: number;
  /** 固定レートで送れるデータ量 [bit]（回線成立時間 × データレート）。 */
  fixedRateVolumeBits: number;
  /** 可変レート（各時刻の最大レート、上限 = 設定レート × 可変レート上限倍率）で送れるデータ量 [bit]。 */
  adaptiveVolumeBits: number;
}

export interface LinkBudgetSummary {
  passes: LinkPass[];
  contactTimeS: number;
  closedTimeS: number;
  fixedRateVolumeBits: number;
  adaptiveVolumeBits: number;
  /** 可視中の最小マージン（可視なしなら null）。 */
  worstMarginDb: number | null;
  /** 可視中の最大マージン。 */
  bestMarginDb: number | null;
  durationS: number;
}

export interface LinkBudgetRunInput {
  satrec: satellite.SatRec;
  station: GroundStation;
  start: Date;
  durationS: number;
  stepS: number;
  params: LinkBudgetParams;
  /** 可変レートの上限（設定データレートの何倍まで上げるか）。既定 4 倍。 */
  adaptiveRateCapFactor?: number;
}

/**
 * 1 衛星 × 1 地上局の回線を時系列で評価する。伝搬は SGP4（satellite.js）、
 * 可視判定は地上局アクセス設計と同じ `passesVisibilityCriteria`。
 */
export function evaluateLinkBudgetTimeline(input: LinkBudgetRunInput): { samples: LinkBudgetSample[]; summary: LinkBudgetSummary } {
  const { satrec, station, start, durationS, stepS, params } = input;
  validateLinkBudgetParams(params);
  if (!(stepS > 0) || !(durationS > 0)) throw new LinkBudgetInputError("期間と刻みは正の値で入力してください。");
  const capFactor = input.adaptiveRateCapFactor ?? 4;
  const observer = {
    longitude: satellite.degreesToRadians(station.longitudeDeg),
    latitude: satellite.degreesToRadians(station.latitudeDeg),
    height: station.heightKm,
  };
  const stationEcf = satellite.geodeticToEcf(observer);
  const site: LinkSite = { latitudeDeg: station.latitudeDeg, heightKm: station.heightKm };
  const samples: LinkBudgetSample[] = [];
  const count = Math.floor(durationS / stepS) + 1;
  const startMs = start.getTime();
  for (let i = 0; i < count; i += 1) {
    const timeMs = startMs + i * stepS * 1000;
    const date = new Date(timeMs);
    const pv = satellite.propagate(satrec, date);
    if (!pv || !pv.position) {
      samples.push({ timeMs, elevationDeg: Number.NaN, rangeKm: Number.NaN, visible: false, closed: false });
      continue;
    }
    const gmst = satellite.gstime(date);
    const ecf = satellite.eciToEcf(pv.position, gmst);
    const look = satellite.ecfToLookAngles(observer, ecf);
    const elevationDeg = satellite.radiansToDegrees(look.elevation);
    const rangeKm = Math.hypot(ecf.x - stationEcf.x, ecf.y - stationEcf.y, ecf.z - stationEcf.z);
    const visible = passesVisibilityCriteria(look.elevation, computeOffNadirAngleRad(ecf, stationEcf), station);
    if (!visible) {
      samples.push({ timeMs, elevationDeg, rangeKm, visible, closed: false });
      continue;
    }
    const ledger = computeLinkLedger(rangeKm, elevationDeg, site, params);
    samples.push({ timeMs, elevationDeg, rangeKm, visible, closed: ledger.marginDb >= params.requiredMarginDb, ...ledger });
  }
  return { samples, summary: summarizeLinkBudget(samples, stepS, params, capFactor) };
}

export function summarizeLinkBudget(samples: LinkBudgetSample[], stepS: number, params: LinkBudgetParams, capFactor = 4): LinkBudgetSummary {
  const passes: LinkPass[] = [];
  let current: LinkPass | null = null;
  let worst: number | null = null;
  let best: number | null = null;
  const capBps = params.dataRateBps * capFactor;
  for (const s of samples) {
    if (!s.visible || s.marginDb === undefined) {
      if (current) passes.push(current);
      current = null;
      continue;
    }
    if (!current) {
      current = { startMs: s.timeMs, endMs: s.timeMs, durationS: 0, maxElevationDeg: -90, minRangeKm: Infinity, minMarginDb: Infinity, maxMarginDb: -Infinity, closedDurationS: 0, fixedRateVolumeBits: 0, adaptiveVolumeBits: 0 };
    }
    current.endMs = s.timeMs;
    current.durationS += stepS;
    current.maxElevationDeg = Math.max(current.maxElevationDeg, s.elevationDeg);
    current.minRangeKm = Math.min(current.minRangeKm, s.rangeKm);
    current.minMarginDb = Math.min(current.minMarginDb, s.marginDb);
    current.maxMarginDb = Math.max(current.maxMarginDb, s.marginDb);
    if (s.closed) {
      current.closedDurationS += stepS;
      current.fixedRateVolumeBits += params.dataRateBps * stepS;
    }
    current.adaptiveVolumeBits += Math.min(s.maxDataRateBps ?? 0, capBps) * stepS;
    worst = worst === null ? s.marginDb : Math.min(worst, s.marginDb);
    best = best === null ? s.marginDb : Math.max(best, s.marginDb);
  }
  if (current) passes.push(current);
  return {
    passes,
    contactTimeS: passes.reduce((a, p) => a + p.durationS, 0),
    closedTimeS: passes.reduce((a, p) => a + p.closedDurationS, 0),
    fixedRateVolumeBits: passes.reduce((a, p) => a + p.fixedRateVolumeBits, 0),
    adaptiveVolumeBits: passes.reduce((a, p) => a + p.adaptiveVolumeBits, 0),
    worstMarginDb: worst,
    bestMarginDb: best,
    durationS: samples.length > 0 ? samples.length * stepS : 0,
  };
}
