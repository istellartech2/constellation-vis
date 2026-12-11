/**
 * 軌道計算機（概算用）— 純関数群。
 *
 * Orbital Engineering Lab (OEL, Apache-2.0, Copyright 2026 adamcohen8) の
 * `sim/orbital_calculator/core.py` を TypeScript に移植したもの。式と前提は原典と
 * 同じで、単位は km・km/s・s・deg（ΔV の一部は m/s）。詳細は
 * docs/orbital-calculator.md、出典は docs/THIRD-PARTY.md を参照。
 *
 * どの関数も入力を検証し、範囲外なら `CalculatorInputError` を投げる。
 * 二体問題・インパルス噴射が基本の前提（SSO と J2 永年率のみ一次の J2）。
 */

import { EARTH_RADIUS_EQUATOR_KM as EARTH_RADIUS_KM } from "../orbitalPhysics";

export const EARTH_MU_KM3_S2 = 398600.4415;
export { EARTH_RADIUS_KM };
export const EARTH_J2 = 1.08262668e-3;
export const STANDARD_GRAVITY_M_S2 = 9.80665;
export const SIDEREAL_DAY_S = 86164.0905;
export const EARTH_ROTATION_RATE_RAD_S = (2 * Math.PI) / SIDEREAL_DAY_S;
export const TROPICAL_YEAR_DAYS = 365.2422;
export const USSA1976_MAX_ALTITUDE_KM = 1000;

const ECCENTRICITY_SINGULAR_TOL = 1e-8;
const INCLINATION_SINGULAR_TOL_DEG = 1e-8;
const ENERGY_PARABOLIC_TOL = 1e-12;

const DEG = Math.PI / 180;
const toDeg = (rad: number) => rad / DEG;
const toRad = (deg: number) => deg * DEG;

export class CalculatorInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalculatorInputError";
  }
}

function finite(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new CalculatorInputError(`${name} は有限の数値で入力してください。`);
  return value;
}
function positive(value: number, name: string): number {
  if (finite(value, name) <= 0) throw new CalculatorInputError(`${name} は正の値で入力してください。`);
  return value;
}
function nonnegative(value: number, name: string): number {
  if (finite(value, name) < 0) throw new CalculatorInputError(`${name} は 0 以上で入力してください。`);
  return value;
}
function positiveInt(value: number, name: string): number {
  positive(value, name);
  if (!Number.isInteger(value)) throw new CalculatorInputError(`${name} は整数で入力してください。`);
  return value;
}
function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
export function wrapDegrees(angleDeg: number): number {
  return ((angleDeg % 360) + 360) % 360;
}
export function wrapSignedDegrees(angleDeg: number): number {
  const wrapped = wrapDegrees(angleDeg + 180) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

type Vec3 = [number, number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const angleFromComponents = (y: number, x: number) => wrapDegrees(toDeg(Math.atan2(y, x)));

// ---------------------------------------------------------------- 円軌道

export interface CircularOrbitResult {
  altitudeKm: number;
  radiusKm: number;
  velocityKmS: number;
  periodS: number;
  meanMotionRadS: number;
  escapeVelocityKmS: number;
}

export function circularOrbitFromRadius(radiusKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM): CircularOrbitResult {
  const radius = positive(radiusKm, "軌道半径");
  positive(mu, "μ");
  const meanMotion = Math.sqrt(mu / radius ** 3);
  return {
    altitudeKm: radius - bodyRadiusKm,
    radiusKm: radius,
    velocityKmS: Math.sqrt(mu / radius),
    periodS: (2 * Math.PI) / meanMotion,
    meanMotionRadS: meanMotion,
    escapeVelocityKmS: Math.sqrt((2 * mu) / radius),
  };
}

export function circularOrbitFromAltitude(altitudeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM): CircularOrbitResult {
  nonnegative(altitudeKm, "高度");
  return circularOrbitFromRadius(bodyRadiusKm + altitudeKm, mu, bodyRadiusKm);
}

export function periodFromSemiMajorAxis(semiMajorAxisKm: number, mu = EARTH_MU_KM3_S2) {
  const a = positive(semiMajorAxisKm, "軌道長半径");
  const meanMotionRadS = Math.sqrt(mu / a ** 3);
  return { semiMajorAxisKm: a, periodS: (2 * Math.PI) / meanMotionRadS, meanMotionRadS };
}

export function altitudeFromPeriod(periodS: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const period = positive(periodS, "周期");
  const meanMotionRadS = (2 * Math.PI) / period;
  const semiMajorAxisKm = Math.cbrt(mu / meanMotionRadS ** 2);
  return { periodS: period, semiMajorAxisKm, altitudeKm: semiMajorAxisKm - bodyRadiusKm, meanMotionRadS };
}

export function geosynchronousOrbit(periodS = SIDEREAL_DAY_S, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const result = altitudeFromPeriod(periodS, mu, bodyRadiusKm);
  return { ...result, circularVelocityKmS: Math.sqrt(mu / result.semiMajorAxisKm) };
}

export function visVivaVelocity(radiusKm: number, semiMajorAxisKm: number, mu = EARTH_MU_KM3_S2): number {
  const r = positive(radiusKm, "半径");
  const a = positive(semiMajorAxisKm, "軌道長半径");
  const v2 = mu * (2 / r - 1 / a);
  if (v2 < 0) throw new CalculatorInputError("この半径はその軌道上にありません（r > 2a）。");
  return Math.sqrt(v2);
}

// ---------------------------------------------------------------- 楕円軌道

export function apogeePerigeeFromElements(semiMajorAxisKm: number, eccentricity: number, bodyRadiusKm = EARTH_RADIUS_KM) {
  const a = positive(semiMajorAxisKm, "軌道長半径");
  const e = nonnegative(eccentricity, "離心率");
  if (e >= 1) throw new CalculatorInputError("楕円軌道の離心率は 1 未満です。");
  const rp = a * (1 - e);
  const ra = a * (1 + e);
  return { perigeeRadiusKm: rp, apogeeRadiusKm: ra, perigeeAltitudeKm: rp - bodyRadiusKm, apogeeAltitudeKm: ra - bodyRadiusKm };
}

export function elementsFromApogeePerigeeAltitudes(perigeeAltitudeKm: number, apogeeAltitudeKm: number, bodyRadiusKm = EARTH_RADIUS_KM) {
  nonnegative(perigeeAltitudeKm, "近地点高度");
  nonnegative(apogeeAltitudeKm, "遠地点高度");
  if (apogeeAltitudeKm < perigeeAltitudeKm) throw new CalculatorInputError("遠地点高度は近地点高度以上にしてください。");
  const rp = bodyRadiusKm + perigeeAltitudeKm;
  const ra = bodyRadiusKm + apogeeAltitudeKm;
  return { perigeeRadiusKm: rp, apogeeRadiusKm: ra, semiMajorAxisKm: 0.5 * (rp + ra), eccentricity: (ra - rp) / (ra + rp) };
}

export function apsisVelocities(perigeeAltitudeKm: number, apogeeAltitudeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const el = elementsFromApogeePerigeeAltitudes(perigeeAltitudeKm, apogeeAltitudeKm, bodyRadiusKm);
  return {
    ...el,
    perigeeVelocityKmS: visVivaVelocity(el.perigeeRadiusKm, el.semiMajorAxisKm, mu),
    apogeeVelocityKmS: visVivaVelocity(el.apogeeRadiusKm, el.semiMajorAxisKm, mu),
    periodS: periodFromSemiMajorAxis(el.semiMajorAxisKm, mu).periodS,
  };
}

// ---------------------------------------------------------------- 状態量 ↔ 軌道要素

export type OrbitType = "circular" | "elliptical" | "parabolic" | "hyperbolic";

export interface RvElementsResult {
  radiusKm: number;
  speedKmS: number;
  specificAngularMomentumKm2S: number;
  specificEnergyKm2S2: number;
  semiMajorAxisKm: number | null;
  semiLatusRectumKm: number;
  eccentricity: number;
  perigeeAltitudeKm: number;
  apogeeAltitudeKm: number | null;
  periodS: number | null;
  orbitType: OrbitType;
  inclinationDeg: number;
  raanDeg: number | null;
  argpDeg: number | null;
  trueAnomalyDeg: number | null;
  argumentOfLatitudeDeg: number | null;
  longitudeOfPerigeeDeg: number | null;
  trueLongitudeDeg: number | null;
  vInfinityKmS: number | null;
  turningAngleDeg: number | null;
  notes: string[];
}

/** 位置・速度（慣性系）から、特異な角を「代わりの角」で返す頑健な軌道要素。 */
export function rvToRobustElements(r: Vec3, v: Vec3, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM): RvElementsResult {
  [...r, ...v].forEach((value, i) => finite(value, i < 3 ? "位置ベクトル" : "速度ベクトル"));
  const radius = positive(norm(r), "位置ベクトルの大きさ");
  const speed = norm(v);
  const h = cross(r, v);
  const hNorm = positive(norm(h), "角運動量");
  const hHat = scale(h, 1 / hNorm);
  const n = cross([0, 0, 1], h);
  const nNorm = norm(n);
  const eVec = sub(scale(cross(v, h), 1 / mu), scale(r, 1 / radius));
  const e = norm(eVec);
  const energy = 0.5 * speed * speed - mu / radius;
  const p = (hNorm * hNorm) / mu;
  const a = Math.abs(energy) <= ENERGY_PARABOLIC_TOL ? null : -mu / (2 * energy);
  let orbitType: OrbitType;
  if (e < ECCENTRICITY_SINGULAR_TOL) orbitType = "circular";
  else if (Math.abs(e - 1) <= 1e-6 || a === null) orbitType = "parabolic";
  else if (e < 1) orbitType = "elliptical";
  else orbitType = "hyperbolic";

  const rp = p / (1 + e);
  const ra = e < 1 ? p / (1 - e) : null;
  const periodS = a !== null && a > 0 && e < 1 ? 2 * Math.PI * Math.sqrt(a ** 3 / mu) : null;
  const inclinationDeg = toDeg(Math.atan2(nNorm, h[2]));
  const equatorial = inclinationDeg <= INCLINATION_SINGULAR_TOL_DEG || Math.abs(inclinationDeg - 180) <= INCLINATION_SINGULAR_TOL_DEG;
  const circular = e < ECCENTRICITY_SINGULAR_TOL;

  const raanDeg = !equatorial && nNorm > 0 ? angleFromComponents(n[1], n[0]) : null;
  const argpDeg = !equatorial && !circular ? angleFromComponents(dot(cross(n, eVec), hHat), dot(n, eVec)) : null;
  const trueAnomalyDeg = !circular ? angleFromComponents(dot(cross(eVec, r), hHat), dot(eVec, r)) : null;
  const argumentOfLatitudeDeg = circular && !equatorial ? angleFromComponents(dot(cross(n, r), hHat), dot(n, r)) : null;
  const longitudeOfPerigeeDeg = equatorial && !circular ? angleFromComponents(eVec[1], eVec[0]) : null;
  const trueLongitudeDeg = equatorial && circular ? angleFromComponents(r[1], r[0]) : null;
  const hyperbolic = e > 1 && energy > 0;

  const notes: string[] = [];
  if (circular) notes.push("円軌道: 近地点引数と真近点角は定義できません。");
  if (equatorial) notes.push("赤道軌道: 昇交点赤経は定義できません。");
  if (circular && !equatorial) notes.push("近地点引数＋真近点角の代わりに緯度引数を使います。");
  if (equatorial && !circular) notes.push("昇交点赤経＋近地点引数の代わりに近地点経度を使います。");
  if (equatorial && circular) notes.push("3 つの角の代わりに真経度を使います。");
  if (orbitType === "parabolic" || orbitType === "hyperbolic") notes.push("楕円でない軌道: 周期と遠地点は定義できません。");

  return {
    radiusKm: radius,
    speedKmS: speed,
    specificAngularMomentumKm2S: hNorm,
    specificEnergyKm2S2: energy,
    semiMajorAxisKm: a,
    semiLatusRectumKm: p,
    eccentricity: e,
    perigeeAltitudeKm: rp - bodyRadiusKm,
    apogeeAltitudeKm: ra === null ? null : ra - bodyRadiusKm,
    periodS,
    orbitType,
    inclinationDeg,
    raanDeg,
    argpDeg,
    trueAnomalyDeg,
    argumentOfLatitudeDeg,
    longitudeOfPerigeeDeg,
    trueLongitudeDeg,
    vInfinityKmS: hyperbolic ? Math.sqrt(2 * energy) : null,
    turningAngleDeg: hyperbolic ? toDeg(2 * Math.asin(1 / e)) : null,
    notes,
  };
}

/** 古典軌道要素 → 慣性系の位置・速度（km, km/s）。 */
export function coeToRv(
  semiMajorAxisKm: number,
  eccentricity: number,
  inclinationDeg: number,
  raanDeg: number,
  argpDeg: number,
  trueAnomalyDeg: number,
  mu = EARTH_MU_KM3_S2,
): { positionKm: Vec3; velocityKmS: Vec3 } {
  const a = positive(semiMajorAxisKm, "軌道長半径");
  const e = nonnegative(eccentricity, "離心率");
  if (e >= 1) throw new CalculatorInputError("楕円軌道の離心率は 1 未満です。");
  [inclinationDeg, raanDeg, argpDeg, trueAnomalyDeg].forEach((x) => finite(x, "角度"));
  if (inclinationDeg < 0 || inclinationDeg > 180) throw new CalculatorInputError("軌道傾斜角は 0〜180° で入力してください。");
  const p = a * (1 - e * e);
  const nu = toRad(trueAnomalyDeg);
  const rPf: Vec3 = [(p * Math.cos(nu)) / (1 + e * Math.cos(nu)), (p * Math.sin(nu)) / (1 + e * Math.cos(nu)), 0];
  const k = Math.sqrt(mu / p);
  const vPf: Vec3 = [-k * Math.sin(nu), k * (e + Math.cos(nu)), 0];
  const [cO, sO] = [Math.cos(toRad(raanDeg)), Math.sin(toRad(raanDeg))];
  const [ci, si] = [Math.cos(toRad(inclinationDeg)), Math.sin(toRad(inclinationDeg))];
  const [cw, sw] = [Math.cos(toRad(argpDeg)), Math.sin(toRad(argpDeg))];
  const R = [
    [cO * cw - sO * sw * ci, -cO * sw - sO * cw * ci, sO * si],
    [sO * cw + cO * sw * ci, -sO * sw + cO * cw * ci, -cO * si],
    [sw * si, cw * si, ci],
  ];
  const apply = (x: Vec3): Vec3 => [dot(R[0] as Vec3, x), dot(R[1] as Vec3, x), dot(R[2] as Vec3, x)];
  return { positionKm: apply(rPf), velocityKmS: apply(vPf) };
}

// ---------------------------------------------------------------- 遷移と ΔV

export interface HohmannResult {
  initialRadiusKm: number;
  finalRadiusKm: number;
  transferSemiMajorAxisKm: number;
  firstBurnKmS: number;
  secondBurnKmS: number;
  totalKmS: number;
  transferTimeS: number;
}

export function hohmannTransfer(initialAltitudeKm: number, finalAltitudeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM): HohmannResult {
  nonnegative(initialAltitudeKm, "初期高度");
  nonnegative(finalAltitudeKm, "最終高度");
  const r1 = bodyRadiusKm + initialAltitudeKm;
  const r2 = bodyRadiusKm + finalAltitudeKm;
  if (r1 === r2) throw new CalculatorInputError("ホーマン遷移には異なる高度が必要です。");
  const at = 0.5 * (r1 + r2);
  const first = Math.abs(visVivaVelocity(r1, at, mu) - Math.sqrt(mu / r1));
  const second = Math.abs(Math.sqrt(mu / r2) - visVivaVelocity(r2, at, mu));
  return {
    initialRadiusKm: r1,
    finalRadiusKm: r2,
    transferSemiMajorAxisKm: at,
    firstBurnKmS: first,
    secondBurnKmS: second,
    totalKmS: first + second,
    transferTimeS: Math.PI * Math.sqrt(at ** 3 / mu),
  };
}

export interface RendezvousPhaseResult {
  transferTimeS: number;
  requiredPhaseAngleDeg: number;
  targetTravelDeg: number;
  relativePhaseRateDegS: number;
  synodicPeriodS: number | null;
}

/** 目標が追跡機の何度前方にいるときに遷移を始めればよいか（同一平面円軌道）。 */
export function hohmannRendezvousPhaseAngle(initialAltitudeKm: number, targetAltitudeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM): RendezvousPhaseResult {
  nonnegative(initialAltitudeKm, "追跡機の高度");
  nonnegative(targetAltitudeKm, "目標の高度");
  if (initialAltitudeKm === targetAltitudeKm) throw new CalculatorInputError("ランデブー位相には異なる高度が必要です。");
  const r1 = bodyRadiusKm + initialAltitudeKm;
  const r2 = bodyRadiusKm + targetAltitudeKm;
  const at = 0.5 * (r1 + r2);
  const transferTimeS = Math.PI * Math.sqrt(at ** 3 / mu);
  const n1 = Math.sqrt(mu / r1 ** 3);
  const n2 = Math.sqrt(mu / r2 ** 3);
  const targetTravelDeg = toDeg(n2 * transferTimeS);
  const relativePhaseRateDegS = toDeg(n2 - n1);
  return {
    transferTimeS,
    requiredPhaseAngleDeg: wrapSignedDegrees(180 - targetTravelDeg),
    targetTravelDeg,
    relativePhaseRateDegS,
    synodicPeriodS: Math.abs(relativePhaseRateDegS) <= 1e-15 ? null : 360 / Math.abs(relativePhaseRateDegS),
  };
}

export function hohmannRendezvousWaitTime(initialAltitudeKm: number, targetAltitudeKm: number, currentPhaseAngleDeg: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const phase = hohmannRendezvousPhaseAngle(initialAltitudeKm, targetAltitudeKm, mu, bodyRadiusKm);
  const current = wrapSignedDegrees(finite(currentPhaseAngleDeg, "現在の位相角"));
  const rate = phase.relativePhaseRateDegS;
  let waitTimeS: number | null;
  if (Math.abs(rate) <= 1e-15) waitTimeS = null;
  else if (rate > 0) waitTimeS = wrapDegrees(phase.requiredPhaseAngleDeg - current) / rate;
  else waitTimeS = -wrapDegrees(current - phase.requiredPhaseAngleDeg) / rate;
  return { ...phase, currentPhaseAngleDeg: current, waitTimeS };
}

export function planeChangeDeltaV(speedKmS: number, angleDeg: number): number {
  nonnegative(speedKmS, "速度");
  nonnegative(angleDeg, "変更角");
  if (angleDeg > 180) throw new CalculatorInputError("変更角は 180° 以下で入力してください。");
  return 2 * speedKmS * Math.sin(toRad(angleDeg) / 2);
}

/** 速度変更と面変更を同時に行う ΔV（二等分線まわりで分解して桁落ちを避ける）。 */
export function combinedPlaneChangeDeltaV(initialSpeedKmS: number, finalSpeedKmS: number, angleDeg: number): number {
  nonnegative(initialSpeedKmS, "初速度");
  nonnegative(finalSpeedKmS, "終速度");
  nonnegative(angleDeg, "変更角");
  if (angleDeg > 180) throw new CalculatorInputError("変更角は 180° 以下で入力してください。");
  const half = toRad(angleDeg) / 2;
  return Math.hypot((finalSpeedKmS - initialSpeedKmS) * Math.cos(half), (initialSpeedKmS + finalSpeedKmS) * Math.sin(half));
}

// ---------------------------------------------------------------- 太陽同期・J2

export function sunSynchronousInclination(altitudeKm: number, eccentricity = 0, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM, j2 = EARTH_J2) {
  nonnegative(altitudeKm, "高度");
  const e = nonnegative(eccentricity, "離心率");
  if (e >= 1) throw new CalculatorInputError("楕円軌道の離心率は 1 未満です。");
  const a = bodyRadiusKm + altitudeKm;
  const n = Math.sqrt(mu / a ** 3);
  const p = a * (1 - e * e);
  const targetPrecessionDegDay = 360 / TROPICAL_YEAR_DAYS;
  const targetRadS = toRad(targetPrecessionDegDay) / 86400;
  const cosI = -targetRadS / (1.5 * j2 * n * (bodyRadiusKm / p) ** 2);
  if (cosI < -1 || cosI > 1) throw new CalculatorInputError("この高度では一次近似の太陽同期傾斜角が存在しません。");
  const inclinationDeg = toDeg(Math.acos(cosI));
  return { semiMajorAxisKm: a, inclinationDeg, targetPrecessionDegDay, periodS: (2 * Math.PI) / n };
}

export interface J2RatesResult {
  semiMajorAxisKm: number;
  semiLatusRectumKm: number;
  periodS: number;
  raanRateDegDay: number;
  argPerigeeRateDegDay: number;
  meanAnomalyJ2RateDegDay: number;
}

export function j2SecularRates(semiMajorAxisKm: number, eccentricity: number, inclinationDeg: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM, j2 = EARTH_J2): J2RatesResult {
  const a = positive(semiMajorAxisKm, "軌道長半径");
  const e = nonnegative(eccentricity, "離心率");
  if (e >= 1) throw new CalculatorInputError("楕円軌道の離心率は 1 未満です。");
  finite(inclinationDeg, "軌道傾斜角");
  if (inclinationDeg < 0 || inclinationDeg > 180) throw new CalculatorInputError("軌道傾斜角は 0〜180° で入力してください。");
  const p = a * (1 - e * e);
  const n = Math.sqrt(mu / a ** 3);
  const c = Math.cos(toRad(inclinationDeg));
  const factor = j2 * n * (bodyRadiusKm / p) ** 2;
  const k = (86400 * 180) / Math.PI;
  return {
    semiMajorAxisKm: a,
    semiLatusRectumKm: p,
    periodS: (2 * Math.PI) / n,
    raanRateDegDay: -1.5 * factor * c * k,
    argPerigeeRateDegDay: 0.75 * factor * (5 * c * c - 1) * k,
    meanAnomalyJ2RateDegDay: 0.75 * factor * Math.sqrt(1 - e * e) * (3 * c * c - 1) * k,
  };
}

// ---------------------------------------------------------------- 位相調整・相対運動

export function phasingDriftFromAltitudeChange(referenceAltitudeKm: number, altitudeChangeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  nonnegative(referenceAltitudeKm, "基準高度");
  finite(altitudeChangeKm, "高度差");
  const phasingAltitudeKm = referenceAltitudeKm + altitudeChangeKm;
  if (phasingAltitudeKm < 0) throw new CalculatorInputError("位相調整軌道の高度が負になります。");
  const ref = circularOrbitFromAltitude(referenceAltitudeKm, mu, bodyRadiusKm);
  const ph = circularOrbitFromAltitude(phasingAltitudeKm, mu, bodyRadiusKm);
  const deltaN = ph.meanMotionRadS - ref.meanMotionRadS;
  const driftRateKmS = ref.radiusKm * deltaN;
  return {
    phasingAltitudeKm,
    driftRateMS: driftRateKmS * 1000,
    driftPerReferenceOrbitKm: driftRateKmS * ref.periodS,
    driftDegPerDay: toDeg(deltaN) * 86400,
    lapTimeS: Math.abs(deltaN) < 1e-15 ? null : (2 * Math.PI) / Math.abs(deltaN),
  };
}

/** HCW（Clohessy-Wiltshire）線形相対運動による進行方向ドリフトの見積り。 */
export function hcwIntrackDrift(altitudeKm: number, radialOffsetM: number, intrackVelocityBiasMS: number, durationOrbits: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const circ = circularOrbitFromAltitude(altitudeKm, mu, bodyRadiusKm);
  finite(radialOffsetM, "半径方向オフセット");
  finite(intrackVelocityBiasMS, "進行方向速度誤差");
  const durationS = nonnegative(durationOrbits, "期間（周回数）") * circ.periodS;
  const n = circ.meanMotionRadS;
  const nt = n * durationS;
  const x0 = radialOffsetM / 1000;
  const vy = intrackVelocityBiasMS / 1000;
  const radialDriftKm = -6 * x0 * (nt - Math.sin(nt));
  const velocityDriftKm = ((4 * vy) / n) * Math.sin(nt) - 3 * vy * durationS;
  return {
    durationS,
    meanMotionRadS: n,
    radialOffsetDriftM: radialDriftKm * 1000,
    intrackVelocityDriftM: velocityDriftKm * 1000,
    totalIntrackDriftM: (radialDriftKm + velocityDriftKm) * 1000,
  };
}

// ---------------------------------------------------------------- 食・地上軌跡

export function circularEclipseEstimate(altitudeKm: number, betaAngleDeg: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const circ = circularOrbitFromAltitude(altitudeKm, mu, bodyRadiusKm);
  const betaAbs = Math.abs(finite(betaAngleDeg, "β角"));
  if (betaAbs > 90) throw new CalculatorInputError("β角の絶対値は 90° 以下で入力してください。");
  const ratio = bodyRadiusKm / circ.radiusKm;
  const betaCriticalDeg = toDeg(Math.asin(Math.min(1, ratio)));
  let eclipseHalfAngleDeg: number | null = null;
  let eclipseFraction = 0;
  if (betaAbs < betaCriticalDeg) {
    const arg = Math.sqrt(Math.max(0, 1 - ratio * ratio)) / Math.max(Math.cos(toRad(betaAbs)), 1e-15);
    const half = Math.acos(clamp(arg, -1, 1));
    eclipseHalfAngleDeg = toDeg(half);
    eclipseFraction = half / Math.PI;
  }
  const eclipseDurationS = eclipseFraction * circ.periodS;
  return { periodS: circ.periodS, betaCriticalDeg, eclipseHalfAngleDeg, eclipseFraction, eclipseDurationS, sunlightDurationS: circ.periodS - eclipseDurationS };
}

export function groundTrackDrift(altitudeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const circ = circularOrbitFromAltitude(altitudeKm, mu, bodyRadiusKm);
  const earthRotationDegPerOrbit = toDeg(EARTH_ROTATION_RATE_RAD_S * circ.periodS);
  return {
    periodS: circ.periodS,
    earthRotationDegPerOrbit,
    westwardDriftDegPerOrbit: -earthRotationDegPerOrbit,
    orbitsPerSiderealDay: SIDEREAL_DAY_S / circ.periodS,
    equatorDriftKmPerOrbit: -toRad(earthRotationDegPerOrbit) * bodyRadiusKm,
  };
}

/** 回帰日数 1..maxDays のうち経度閉合誤差が最小の回帰比を探す（J2 なし）。 */
export function repeatGroundTrackApproximation(altitudeKm: number, maxDays: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  nonnegative(altitudeKm, "高度");
  positiveInt(maxDays, "最大回帰日数");
  const circ = circularOrbitFromAltitude(altitudeKm, mu, bodyRadiusKm);
  let best: { absError: number; days: number; orbits: number; errorDeg: number } | null = null;
  for (let days = 1; days <= maxDays; days += 1) {
    const orbits = Math.max(1, Math.round((days * SIDEREAL_DAY_S) / circ.periodS));
    const errorDeg = 360 * (days - (orbits * circ.periodS) / SIDEREAL_DAY_S);
    if (best === null || Math.abs(errorDeg) < best.absError) best = { absError: Math.abs(errorDeg), days, orbits, errorDeg };
  }
  const { days, orbits, errorDeg } = best!;
  const exactPeriodS = (days * SIDEREAL_DAY_S) / orbits;
  const exactRadiusKm = Math.cbrt(mu / ((2 * Math.PI) / exactPeriodS) ** 2);
  return {
    repeatDays: days,
    repeatOrbits: orbits,
    groundTrackErrorDeg: errorDeg,
    groundTrackErrorKm: toRad(errorDeg) * bodyRadiusKm,
    exactRepeatAltitudeKm: exactRadiusKm - bodyRadiusKm,
    exactRepeatPeriodS: exactPeriodS,
  };
}

// ---------------------------------------------------------------- 再突入

export function entryInterfaceEstimate(apogeeAltitudeKm: number, perigeeAltitudeKm: number, interfaceAltitudeKm: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  const el = elementsFromApogeePerigeeAltitudes(perigeeAltitudeKm, apogeeAltitudeKm, bodyRadiusKm);
  nonnegative(interfaceAltitudeKm, "突入界面高度");
  const ri = bodyRadiusKm + interfaceAltitudeKm;
  if (ri < el.perigeeRadiusKm || ri > el.apogeeRadiusKm) throw new CalculatorInputError("突入界面高度は近地点高度と遠地点高度の間にしてください。");
  const speedKmS = visVivaVelocity(ri, el.semiMajorAxisKm, mu);
  let trueAnomalyDeg = 0;
  let flightPathAngleDeg = 0;
  if (el.eccentricity > ECCENTRICITY_SINGULAR_TOL) {
    const e = el.eccentricity;
    const p = el.semiMajorAxisKm * (1 - e * e);
    const cosNu = clamp((p / ri - 1) / e, -1, 1);
    trueAnomalyDeg = 360 - toDeg(Math.acos(cosNu));
    const sinNu = -Math.sqrt(Math.max(0, 1 - cosNu * cosNu));
    flightPathAngleDeg = toDeg(Math.atan2(e * sinNu, 1 + e * cosNu));
  }
  const absFpa = Math.abs(flightPathAngleDeg);
  const note = absFpa < 1
    ? "真空中の突入角が非常に浅い。実際の突入は大気・揚抗力の影響が支配的です。"
    : absFpa <= 5
      ? "中程度の突入角。加熱・荷重・生存性の評価ではありません。"
      : "急な突入角。幾何の目安であり、突入安全性の評価ではありません。";
  return { ...el, speedKmS, flightPathAngleDeg, trueAnomalyDeg, note };
}

// ---------------------------------------------------------------- ロケット方程式

export function rocketEquationDeltaV(ispS: number, massRatio: number, g0 = STANDARD_GRAVITY_M_S2): number {
  positive(ispS, "比推力");
  positive(massRatio, "質量比");
  if (massRatio < 1) throw new CalculatorInputError("質量比は 1 以上で入力してください。");
  return ispS * g0 * Math.log(massRatio);
}

export function rocketEquationMassRatio(deltaVMS: number, ispS: number, g0 = STANDARD_GRAVITY_M_S2) {
  nonnegative(deltaVMS, "ΔV");
  positive(ispS, "比推力");
  const massRatio = Math.exp(deltaVMS / (ispS * g0));
  return { massRatio, propellantFraction: 1 - 1 / massRatio };
}

// ---------------------------------------------------------------- ミッション回復

export interface MissionRecoveryResult {
  referencePeriodS: number;
  circularSpeedKmS: number;
  disturbedSemiMajorAxisKm: number;
  disturbedEccentricity: number;
  disturbedPerigeeAltitudeKm: number;
  disturbedApogeeAltitudeKm: number;
  disturbedPeriodS: number;
  disturbanceApsis: "perigee" | "apogee" | "circular";
  recoveryDeltaVMS: number;
  recoveryPropellantKg: number;
  totalEventDeltaVMS: number;
  totalEventPropellantFraction: number;
  continuousSlotLapTimeS: number | null;
  slotRecoveryOrbits: number | null;
  slotRecoveryTimeS: number | null;
  slotRecoveryPhaseErrorDeg: number | null;
  bestSlotOrbits: number;
  bestSlotTimeS: number;
  bestSlotPhaseErrorDeg: number;
  notes: string[];
}

/**
 * 円軌道で進行方向の擾乱インパルスを受けたあと、同じ回帰点で逆向きに噴いて
 * 元の円軌道とスロット（軌道上の位置）に戻るまでの見積り。
 */
export function missionRecoveryFromIntrackImpulse(
  referenceAltitudeKm: number,
  disturbanceDeltaVMS: number,
  spacecraftMassKg: number,
  ispS: number,
  slotToleranceDeg = 1,
  maxPhasingOrbits = 5000,
  mu = EARTH_MU_KM3_S2,
  bodyRadiusKm = EARTH_RADIUS_KM,
): MissionRecoveryResult {
  nonnegative(referenceAltitudeKm, "基準高度");
  finite(disturbanceDeltaVMS, "擾乱 ΔV");
  positive(spacecraftMassKg, "衛星質量");
  positive(ispS, "比推力");
  nonnegative(slotToleranceDeg, "スロット許容誤差");
  positiveInt(maxPhasingOrbits, "最大周回数");
  const ref = circularOrbitFromAltitude(referenceAltitudeKm, mu, bodyRadiusKm);
  const r0 = ref.radiusKm;
  const disturbedSpeed = ref.velocityKmS + disturbanceDeltaVMS / 1000;
  if (disturbedSpeed <= 0) throw new CalculatorInputError("擾乱後の速度が 0 以下になります。");
  const energy = 0.5 * disturbedSpeed ** 2 - mu / r0;
  if (energy >= -ENERGY_PARABOLIC_TOL) throw new CalculatorInputError("擾乱 ΔV で放物線・脱出軌道になります。");
  const a = -mu / (2 * energy);
  let apsis: MissionRecoveryResult["disturbanceApsis"];
  let rp: number;
  let ra: number;
  if (disturbanceDeltaVMS < 0) {
    apsis = "apogee";
    ra = r0;
    rp = 2 * a - ra;
  } else if (disturbanceDeltaVMS > 0) {
    apsis = "perigee";
    rp = r0;
    ra = 2 * a - rp;
  } else {
    apsis = "circular";
    rp = r0;
    ra = r0;
  }
  if (rp <= 0 || ra <= 0) throw new CalculatorInputError("擾乱 ΔV で不正な楕円軌道になります。");
  const disturbedPeriodS = 2 * Math.PI * Math.sqrt(a ** 3 / mu);
  const recoveryDv = Math.abs(disturbanceDeltaVMS);
  const recovery = rocketEquationMassRatio(recoveryDv, ispS);
  const total = rocketEquationMassRatio(2 * recoveryDv, ispS);
  const nRef = ref.meanMotionRadS;
  const deltaN = Math.sqrt(mu / a ** 3) - nRef;

  let bestOrbits = 1;
  let bestError = Infinity;
  let foundOrbits: number | null = null;
  let foundError: number | null = null;
  for (let k = 1; k <= maxPhasingOrbits; k += 1) {
    const err = Math.abs(wrapSignedDegrees(toDeg(nRef * disturbedPeriodS * k)));
    if (err < bestError) {
      bestError = err;
      bestOrbits = k;
    }
    if (err <= slotToleranceDeg) {
      foundOrbits = k;
      foundError = err;
      break;
    }
  }
  const notes = [
    "初期円軌道からの二体インパルス近似です。",
    "回復噴射は、擾乱で生じた位相調整軌道の同じ回帰点（近地点／遠地点）で逆向きに噴く進行方向インパルスです。",
  ];
  if (rp - bodyRadiusKm < 0) notes.push("擾乱後の軌道は 1 周する前に地表と交差します。");
  if (foundOrbits === null) notes.push("許容誤差と探索周回数の範囲で、同じ回帰点からスロットへ戻れる機会が見つかりませんでした。");
  else if (foundOrbits === 1) notes.push("最初の回帰点で既にスロット許容誤差内です。");
  return {
    referencePeriodS: ref.periodS,
    circularSpeedKmS: ref.velocityKmS,
    disturbedSemiMajorAxisKm: a,
    disturbedEccentricity: (ra - rp) / (ra + rp),
    disturbedPerigeeAltitudeKm: rp - bodyRadiusKm,
    disturbedApogeeAltitudeKm: ra - bodyRadiusKm,
    disturbedPeriodS,
    disturbanceApsis: apsis,
    recoveryDeltaVMS: recoveryDv,
    recoveryPropellantKg: spacecraftMassKg * recovery.propellantFraction,
    totalEventDeltaVMS: 2 * recoveryDv,
    totalEventPropellantFraction: total.propellantFraction,
    continuousSlotLapTimeS: Math.abs(deltaN) < 1e-15 ? null : (2 * Math.PI) / Math.abs(deltaN),
    slotRecoveryOrbits: foundOrbits,
    slotRecoveryTimeS: foundOrbits === null ? null : foundOrbits * disturbedPeriodS,
    slotRecoveryPhaseErrorDeg: foundError,
    bestSlotOrbits: bestOrbits,
    bestSlotTimeS: bestOrbits * disturbedPeriodS,
    bestSlotPhaseErrorDeg: bestError,
    notes,
  };
}

// ---------------------------------------------------------------- 大気抵抗（USSA-1976）

const USSA_G0 = 9.80665;
const USSA_R_AIR = 287.05287;
const USSA_GEOPOTENTIAL_RADIUS_KM = 6356.766;
const USSA_HB_M = [0, 11, 20, 32, 47, 51, 71, 84.852].map((h) => h * 1000);
const USSA_LB_K_M = [-0.0065, 0, 0.001, 0.0028, 0, -0.0028, -0.002];
const USSA_TB_K = [288.15, 216.65, 216.65, 228.65, 270.65, 270.65, 214.65];
const USSA_PB_PA: number[] = (() => {
  const pb = [101325];
  for (let i = 0; i < USSA_LB_K_M.length; i += 1) {
    const dh = USSA_HB_M[i + 1] - USSA_HB_M[i];
    const lapse = USSA_LB_K_M[i];
    const t0 = USSA_TB_K[i];
    pb.push(Math.abs(lapse) < 1e-12
      ? pb[i] * Math.exp((-USSA_G0 * dh) / (USSA_R_AIR * t0))
      : pb[i] * ((t0 + lapse * dh) / t0) ** (-USSA_G0 / (USSA_R_AIR * lapse)));
  }
  return pb;
})();
const USSA_HIGH_ALT_KM = [86, 100, 110, 120, 130, 140, 150, 180, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
const USSA_HIGH_RHO = [
  6.958e-6, 5.604e-7, 9.708e-8, 2.222e-8, 8.152e-9, 3.831e-9, 2.076e-9, 5.464e-10, 2.789e-10, 7.248e-11,
  2.418e-11, 9.518e-12, 3.725e-12, 1.585e-12, 6.967e-13, 1.454e-13, 3.614e-14, 1.17e-14, 5.245e-15, 3.019e-15,
];

/** US Standard Atmosphere 1976 の近似密度 [kg/m^3]。86 km 以下は層モデル、上は対数線形補間、1000 km 超は 0。 */
export function densityUssa1976(altitudeKm: number): number {
  if (altitudeKm <= 86) {
    let h = altitudeKm * 1000;
    if (altitudeKm >= 0) h *= USSA_GEOPOTENTIAL_RADIUS_KM / (USSA_GEOPOTENTIAL_RADIUS_KM + altitudeKm);
    let i = 0;
    while (i + 1 < USSA_HB_M.length && USSA_HB_M[i + 1] <= h) i += 1;
    i = Math.max(0, Math.min(i, USSA_LB_K_M.length - 1));
    const lapse = USSA_LB_K_M[i];
    const t0 = USSA_TB_K[i];
    const p0 = USSA_PB_PA[i];
    const dh = h - USSA_HB_M[i];
    let t: number;
    let p: number;
    if (Math.abs(lapse) < 1e-12) {
      t = t0;
      p = p0 * Math.exp((-USSA_G0 * dh) / (USSA_R_AIR * t));
    } else {
      t = t0 + lapse * dh;
      p = p0 * (t / t0) ** (-USSA_G0 / (USSA_R_AIR * lapse));
    }
    return Math.max(p / (USSA_R_AIR * t), 0);
  }
  if (altitudeKm > USSA1976_MAX_ALTITUDE_KM) return 0;
  let i = 0;
  while (i + 2 < USSA_HIGH_ALT_KM.length && USSA_HIGH_ALT_KM[i + 1] <= altitudeKm) i += 1;
  const l0 = Math.log(USSA_HIGH_RHO[i]);
  const l1 = Math.log(USSA_HIGH_RHO[i + 1]);
  const slope = (l1 - l0) / (USSA_HIGH_ALT_KM[i + 1] - USSA_HIGH_ALT_KM[i]);
  return Math.exp(l0 + slope * (altitudeKm - USSA_HIGH_ALT_KM[i]));
}

export function atmosphericLifetimeWarning(altitudeKm: number): string {
  if (altitudeKm > USSA1976_MAX_ALTITUDE_KM) return `密度表の範囲外: USSA-1976 は ${USSA1976_MAX_ALTITUDE_KM} km 超で密度 0 を返します。`;
  if (altitudeKm < 250) return "非常に低い軌道: 推進なしでは急速に減衰します。";
  if (altitudeKm < 400) return "抗力支配の LEO: 寿命は面積・質量・宇宙天気に強く依存します。";
  if (altitudeKm < 600) return "抗力が有意: 弾道係数次第でミッション期間中の減衰が問題になります。";
  if (altitudeKm < 800) return "抗力は小さいが無視できない: 概算向け、宇宙天気の影響は残ります。";
  return "モデル密度が非常に低い: 円軌道の一次見積りでは抗力は小さいことが多い。";
}

export function ballisticCoefficient(massKg: number, dragCoefficient: number, dragAreaM2: number): number {
  return positive(massKg, "質量") / (positive(dragCoefficient, "抗力係数") * positive(dragAreaM2, "抗力面積"));
}

export function dragAtAltitude(altitudeKm: number, massKg: number, dragCoefficient: number, dragAreaM2: number) {
  nonnegative(altitudeKm, "高度");
  const bc = ballisticCoefficient(massKg, dragCoefficient, dragAreaM2);
  const densityKgM3 = densityUssa1976(altitudeKm);
  const speedMS = circularOrbitFromAltitude(altitudeKm).velocityKmS * 1000;
  const forceN = 0.5 * densityKgM3 * speedMS * speedMS * dragCoefficient * dragAreaM2;
  return { densityKgM3, speedMS, forceN, accelerationMS2: forceN / massKg, ballisticCoefficientKgM2: bc, warning: atmosphericLifetimeWarning(altitudeKm) };
}

/** 円軌道の局所減衰率 da/dt ≈ -ρ/B·√(μa)（B = m/(Cd·A)）。 */
export function circularDecayRate(altitudeKm: number, ballisticCoefficientKgM2: number, mu = EARTH_MU_KM3_S2, bodyRadiusKm = EARTH_RADIUS_KM) {
  nonnegative(altitudeKm, "高度");
  if (altitudeKm > USSA1976_MAX_ALTITUDE_KM) throw new CalculatorInputError("高度が USSA-1976 密度表の上限 1000 km を超えています。");
  positive(ballisticCoefficientKgM2, "弾道係数");
  const densityKgM3 = densityUssa1976(altitudeKm);
  const decayRateMS = -(densityKgM3 / ballisticCoefficientKgM2) * Math.sqrt(mu * 1e9 * (bodyRadiusKm + altitudeKm) * 1000);
  return { densityKgM3, decayRateMS, decayRateKmDay: (decayRateMS * 86400) / 1000 };
}

function lifetimeForDensityScale(initialAltitudeKm: number, deorbitAltitudeKm: number, bc: number, densityScale: number, stepKm: number): number {
  let altitude = initialAltitudeKm;
  let totalS = 0;
  while (altitude > deorbitAltitudeKm) {
    const next = Math.max(deorbitAltitudeKm, altitude - stepKm);
    const rate = Math.abs(circularDecayRate(0.5 * (altitude + next), bc).decayRateMS) * densityScale;
    if (rate <= 0) return Infinity;
    totalS += ((altitude - next) * 1000) / rate;
    altitude = next;
  }
  return totalS;
}

/** 低・標準・高抗力（密度 ×0.3 / ×1 / ×3）の 3 ケースで落下までの時間を積分する。 */
export function dragLifetimeRange(initialAltitudeKm: number, ballisticCoefficientKgM2: number, deorbitAltitudeKm: number, stepKm = 1) {
  nonnegative(initialAltitudeKm, "初期高度");
  nonnegative(deorbitAltitudeKm, "再突入高度");
  positive(ballisticCoefficientKgM2, "弾道係数");
  positive(stepKm, "積分刻み");
  if (initialAltitudeKm > USSA1976_MAX_ALTITUDE_KM) throw new CalculatorInputError("初期高度が USSA-1976 密度表の上限 1000 km を超えています。");
  if (deorbitAltitudeKm >= initialAltitudeKm) throw new CalculatorInputError("再突入高度は初期高度より低くしてください。");
  const run = (s: number) => lifetimeForDensityScale(initialAltitudeKm, deorbitAltitudeKm, ballisticCoefficientKgM2, s, stepKm);
  return { lowDragS: run(0.3), nominalS: run(1), highDragS: run(3), warning: atmosphericLifetimeWarning(initialAltitudeKm) };
}
