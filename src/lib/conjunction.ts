/**
 * 近接接近（コンジャンクション）スクリーニングと 2 次元衝突確率。
 *
 * - TCA 探索: SGP4（satellite.js）で粗い刻みの相対状態を取り、相対距離の時間微分
 *   （dr·dv）が負→正になる区間を最接近の候補として、二分法で TCA を求める。
 * - 遭遇面と 2D Pc: Orbital Engineering Lab（OEL, Apache-2.0, Copyright 2026
 *   adamcohen8）の `sim/analysis/conjunction_probability.py`
 *   （RIC 基底、共分散の遭遇面への射影、条件付きガウスの 1 次元積分による Pc）を
 *   TypeScript に移植。OEL は SciPy の適応求積を使うが、ここでは適応シンプソン。
 *
 * 位置は TEME（SGP4 出力）の km。共分散は各物体の RIC 1σ（m）を対角で与える簡易形で、
 * 運用の CDM 共分散・相関・速度成分は扱わない。教育・概念設計用。
 */
import * as satellite from "satellite.js";

export type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];
type Mat2 = [[number, number], [number, number]];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scale(a, 1 / norm(a));
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export class ConjunctionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConjunctionError";
  }
}

// ---------------------------------------------------------------- 正規分布

/** 誤差関数（|x| < 2.5 は級数、それ以外は 1 − erfc）。倍精度に近い精度。 */
export function erf(x: number): number {
  if (Math.abs(x) >= 2.5) return x > 0 ? 1 - erfc(x) : erfc(-x) - 1;
  // erf(x) = 2/√π · Σ (−1)^n x^(2n+1) / (n! (2n+1))
  let term = x;
  let sum = x;
  const x2 = x * x;
  for (let n = 1; n < 200; n += 1) {
    term *= -x2 / n;
    const add = term / (2 * n + 1);
    sum += add;
    if (Math.abs(add) < 1e-17 * Math.abs(sum)) break;
  }
  return (2 / Math.sqrt(Math.PI)) * sum;
}

/** 相補誤差関数。x ≥ 2.5 は連分数（Lentz 法）で裾まで相対精度を保つ。 */
export function erfc(x: number): number {
  if (x < 2.5) return 1 - erf(x);
  // erfc(x) = exp(−x²)/√π · 1/(x + (1/2)/(x + 1/(x + (3/2)/(x + 2/(x + …)))))
  const tiny = 1e-300;
  let f = x;
  let C = x;
  let D = 0;
  for (let k = 1; k < 500; k += 1) {
    const a = k / 2;
    D = x + a * D;
    D = Math.abs(D) < tiny ? 1 / tiny : 1 / D;
    C = x + a / C;
    if (Math.abs(C) < tiny) C = tiny;
    const delta = C * D;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(-x * x) / (Math.sqrt(Math.PI) * f);
}

/** 標準正規分布の上側確率 Q(x) = 1 − Φ(x)。 */
export function normalUpperTail(x: number): number {
  return 0.5 * erfc(x / Math.SQRT2);
}

/** Φ(upper) − Φ(lower) を桁落ちなしに求める。 */
function normalInterval(lower: number, upper: number): number {
  if (lower >= upper) return 0;
  if (lower > 3) return normalUpperTail(lower) - normalUpperTail(upper);
  if (upper < -3) return normalUpperTail(-upper) - normalUpperTail(-lower);
  return 0.5 * (erf(upper / Math.SQRT2) - erf(lower / Math.SQRT2));
}

// ---------------------------------------------------------------- 2D 衝突確率

function adaptiveSimpson(f: (x: number) => number, a: number, b: number, eps: number, depth: number): number {
  const c = 0.5 * (a + b);
  const fa = f(a), fb = f(b), fc = f(c);
  const whole = ((b - a) / 6) * (fa + 4 * fc + fb);
  const recurse = (a0: number, b0: number, fa0: number, fb0: number, fm0: number, s: number, e: number, d: number): number => {
    const m = 0.5 * (a0 + b0);
    const lm = 0.5 * (a0 + m), rm = 0.5 * (m + b0);
    const flm = f(lm), frm = f(rm);
    const left = ((m - a0) / 6) * (fa0 + 4 * flm + fm0);
    const right = ((b0 - m) / 6) * (fm0 + 4 * frm + fb0);
    const delta = left + right - s;
    if (d <= 0 || Math.abs(delta) <= 15 * e) return left + right + delta / 15;
    return recurse(a0, m, fa0, fm0, flm, left, e / 2, d - 1) + recurse(m, b0, fm0, fb0, frm, right, e / 2, d - 1);
  };
  return recurse(a, b, fa, fb, fc, whole, eps, depth);
}

export function validateCovariance2(c: Mat2): void {
  const [[a, b], [b2, d]] = c;
  if (![a, b, b2, d].every(Number.isFinite)) throw new ConjunctionError("共分散が有限ではありません。");
  if (Math.abs(b - b2) > 1e-12 * Math.max(Math.abs(a), Math.abs(d), 1e-300)) throw new ConjunctionError("共分散が対称ではありません。");
  if (!(a > 0 && d > 0 && a * d - b * b > 0)) throw new ConjunctionError("遭遇面の共分散が正定値ではありません。");
}

/**
 * 遭遇面で、平均 mean・共分散 cov の 2 次元ガウスを半径 R の円で積分した確率。
 * x を標準化した 1 変数に落とし、y は条件付き正規の区間確率で解析的に積分する
 * （OEL `collision_probability_2d` と同じ定式化）。単位は mean・R と cov で揃えること。
 */
export function collisionProbability2d(mean: [number, number], cov: Mat2, hardBodyRadius: number): number {
  validateCovariance2(cov);
  if (!(hardBodyRadius > 0) || !Number.isFinite(hardBodyRadius)) throw new ConjunctionError("衝突半径は正の値にしてください。");
  const [mx, my] = mean;
  const sx = Math.sqrt(cov[0][0]);
  const slope = cov[0][1] / sx;
  const condVarY = cov[1][1] - slope * slope;
  if (!(condVarY > 0)) throw new ConjunctionError("条件付き分散が正ではありません。");
  const sy = Math.sqrt(condVarY);
  const tail = 12;
  const lower = Math.max((-hardBodyRadius - mx) / sx, -tail);
  const upper = Math.min((hardBodyRadius - mx) / sx, tail);
  if (!(lower < upper)) return 0;
  const R2 = hardBodyRadius * hardBodyRadius;
  const integrand = (z: number) => {
    const x = mx + sx * z;
    const h2 = R2 - x * x;
    if (h2 <= 0) return 0;
    const h = Math.sqrt(h2);
    const cy = my + slope * z;
    return (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI)) * normalInterval((-h - cy) / sy, (h - cy) / sy);
  };
  // Split at the disk/conditional-mean-line intersections so a narrow, highly
  // correlated ridge that grazes the disk is not stepped over (as OEL does).
  const breaks = new Set<number>([lower, upper]);
  const lineScale = Math.hypot(sx, slope);
  const lx = sx / lineScale, ly = slope / lineScale;
  for (const t of [-tail, 0, tail]) {
    const shiftedY = my + t * sy;
    const perp = Math.abs(shiftedY * lx - mx * ly);
    if (perp <= hardBodyRadius) {
      const along = -(mx * lx + shiftedY * ly);
      const half = Math.sqrt((hardBodyRadius - perp) * (hardBodyRadius + perp));
      for (const lim of [(along - half) / lineScale, (along + half) / lineScale]) if (lim > lower && lim < upper) breaks.add(lim);
    }
  }
  const points = [...breaks].sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i + 1 < points.length; i += 1) {
    // Scale tolerance with a cheap magnitude estimate so tiny Pc keep relative accuracy.
    const a = points[i], b = points[i + 1];
    const guess = Math.abs(((b - a) / 6) * (integrand(a) + 4 * integrand(0.5 * (a + b)) + integrand(b)));
    const eps = Math.max(guess * 1e-9, 1e-300);
    total += adaptiveSimpson(integrand, a, b, eps, 40);
  }
  return Math.min(1, Math.max(0, total));
}

/**
 * 共分散のスケールが不明なときの最大 Pc（共分散を k² 倍に一様スケールして
 * k を 0.01〜100 で振った最大値）。真の Pc の上限の目安。
 */
export function maximumProbabilityOverCovarianceScale(mean: [number, number], cov: Mat2, hardBodyRadius: number): { pcMax: number; scale: number } {
  let best = { pcMax: 0, scale: 1 };
  for (let i = 0; i <= 80; i += 1) {
    const k = 10 ** (-2 + (4 * i) / 80);
    const k2 = k * k;
    const pc = collisionProbability2d(mean, [[cov[0][0] * k2, cov[0][1] * k2], [cov[1][0] * k2, cov[1][1] * k2]], hardBodyRadius);
    if (pc > best.pcMax) best = { pcMax: pc, scale: k };
  }
  return best;
}

// ---------------------------------------------------------------- フレーム

/** RIC 基底（列 = 半径・進行・軌道面直交の各単位ベクトル）。OEL `ric_basis` と同じ。 */
export function ricBasis(r: Vec3, v: Vec3): Mat3 {
  const radial = unit(r);
  const h = cross(r, v);
  if (norm(h) <= 1e-12) throw new ConjunctionError("角運動量がゼロで RIC 基底を作れません。");
  const crossTrack = unit(h);
  const inTrack = cross(crossTrack, radial);
  return [radial, inTrack, crossTrack];
}

/** 対角 RIC 1σ [km] → 慣性系の位置共分散 [km²]。 */
export function ricSigmaToEciCovariance(sigmaRicKm: Vec3, r: Vec3, v: Vec3): Mat3 {
  const basis = ricBasis(r, v);
  const out: Mat3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < 3; k += 1) {
    const s2 = sigmaRicKm[k] * sigmaRicKm[k];
    const e = basis[k];
    for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) out[i][j] += s2 * e[i] * e[j];
  }
  return out;
}

export interface EncounterGeometry {
  /** 遭遇面の基底（行 = x: ミス方向、y、z: 相対速度方向）。 */
  basisRows: Mat3;
  missDistanceKm: number;
  relativeSpeedKmS: number;
  /** 主衛星 RIC で見た副衛星の相対位置 [km]。 */
  missRicKm: Vec3;
  /** 相対速度と主衛星の進行方向の角（遭遇角）[deg]。 */
  approachAngleDeg: number;
}

export function encounterGeometry(r1: Vec3, v1: Vec3, r2: Vec3, v2: Vec3): EncounterGeometry {
  const dr = sub(r2, r1);
  const dv = sub(v2, v1);
  const speed = norm(dv);
  if (!(speed > 1e-9)) throw new ConjunctionError("相対速度がほぼゼロで遭遇面を定義できません。");
  const z = scale(dv, 1 / speed);
  let xRaw = sub(dr, scale(z, dot(dr, z)));
  if (norm(xRaw) < 1e-12) {
    // Exact hit: any axis normal to z.
    const trial: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    xRaw = sub(trial, scale(z, dot(trial, z)));
  }
  const x = unit(xRaw);
  const y = cross(z, x);
  const basis = ricBasis(r1, v1);
  return {
    basisRows: [x, y, z],
    missDistanceKm: norm(dr),
    relativeSpeedKmS: speed,
    missRicKm: [dot(dr, basis[0]), dot(dr, basis[1]), dot(dr, basis[2])],
    approachAngleDeg: (Math.acos(Math.max(-1, Math.min(1, dot(unit(dv), basis[1])))) * 180) / Math.PI,
  };
}

export function projectToEncounterPlane(cov: Mat3, basisRows: Mat3): Mat2 {
  const p = (a: Vec3, b: Vec3) => {
    let s = 0;
    for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) s += a[i] * cov[i][j] * b[j];
    return s;
  };
  const [x, y] = basisRows;
  const xy = 0.5 * (p(x, y) + p(y, x));
  return [[p(x, x), xy], [xy, p(y, y)]];
}

// ---------------------------------------------------------------- TCA 探索

export interface StateKm {
  r: Vec3;
  v: Vec3;
}

export function stateAt(rec: satellite.SatRec, timeMs: number): StateKm | null {
  const pv = satellite.propagate(rec, new Date(timeMs));
  if (!pv || !pv.position || !pv.velocity) return null;
  return { r: [pv.position.x, pv.position.y, pv.position.z], v: [pv.velocity.x, pv.velocity.y, pv.velocity.z] };
}

function rangeRate(a: StateKm, b: StateKm): number {
  return dot(sub(b.r, a.r), sub(b.v, a.v));
}

/** 区間 [t0, t1]（両端の状態つき）での相対距離の下限の粗い見積り（両端からの直線外挿の最小）。 */
function linearMinDistance(a0: StateKm, b0: StateKm, a1: StateKm, b1: StateKm, dtS: number): number {
  const est = (dr: Vec3, dv: Vec3, sign: number) => {
    const vv = dot(dv, dv);
    const t = vv > 0 ? Math.min(dtS, Math.max(0, (-sign * dot(dr, dv)) / vv)) : 0;
    return norm(add(dr, scale(dv, sign * t)));
  };
  return Math.min(est(sub(b0.r, a0.r), sub(b0.v, a0.v), 1), est(sub(b1.r, a1.r), sub(b1.v, a1.v), -1));
}

export interface CloseApproach {
  tcaMs: number;
  missDistanceKm: number;
  relativeSpeedKmS: number;
  primary: StateKm;
  secondary: StateKm;
}

export interface ScreenOptions {
  startMs: number;
  durationS: number;
  /** 粗い探索の刻み [s]。既定 30 s。 */
  stepS?: number;
  /** この距離未満の接近だけを返す [km]。 */
  thresholdKm: number;
  /** TCA の時間分解能 [ms]。既定 1 ms。 */
  toleranceMs?: number;
}

function refineTca(a: satellite.SatRec, b: satellite.SatRec, t0: number, t1: number, toleranceMs: number): number | null {
  let lo = t0, hi = t1;
  for (let i = 0; i < 64 && hi - lo > toleranceMs; i += 1) {
    const mid = 0.5 * (lo + hi);
    const sa = stateAt(a, mid), sb = stateAt(b, mid);
    if (!sa || !sb) return null;
    if (rangeRate(sa, sb) < 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** 粗い探索用の状態列（[rx, ry, rz, vx, vy, vz] × サンプル数、伝搬失敗は NaN）。 */
export interface SampledStates {
  startMs: number;
  stepS: number;
  count: number;
  data: Float64Array;
}

export function sampleStates(rec: satellite.SatRec, startMs: number, durationS: number, stepS: number): SampledStates {
  const count = Math.ceil(durationS / stepS) + 1;
  const data = new Float64Array(count * 6).fill(Number.NaN);
  for (let k = 0; k < count; k += 1) {
    const s = stateAt(rec, startMs + Math.min(k * stepS, durationS) * 1000);
    if (!s) continue;
    data.set([...s.r, ...s.v], k * 6);
  }
  return { startMs, stepS, count, data };
}

function stateFromSamples(s: SampledStates, k: number): StateKm | null {
  const o = k * 6;
  const d = s.data;
  if (!Number.isFinite(d[o])) return null;
  return { r: [d[o], d[o + 1], d[o + 2]], v: [d[o + 3], d[o + 4], d[o + 5]] };
}

/**
 * 主・副 1 組の最接近（TCA）を期間内ですべて探す。サンプル列は sampleStates で
 * 同じ開始時刻・刻み・期間で作ったもの。dr·dv が負→正になる区間のうち、
 * 直線外挿で閾値に届き得るものだけを SGP4 で二分探索する。
 */
export function screenSampledPair(
  primary: satellite.SatRec,
  primarySamples: SampledStates,
  secondary: satellite.SatRec,
  secondarySamples: SampledStates,
  options: ScreenOptions,
): CloseApproach[] {
  const { stepS, count, startMs } = primarySamples;
  if (secondarySamples.count !== count || secondarySamples.stepS !== stepS || secondarySamples.startMs !== startMs) {
    throw new ConjunctionError("サンプル列の時刻がそろっていません。");
  }
  const toleranceMs = options.toleranceMs ?? 1;
  const timeOf = (k: number) => startMs + Math.min(k * stepS, options.durationS) * 1000;
  // Slack over the linear bound for orbital curvature within one step.
  const slackKm = Math.max(5, 0.02 * stepS * stepS);
  const found: CloseApproach[] = [];
  const pa = primarySamples.data, pb = secondarySamples.data;
  let prevRate = Number.NaN;
  for (let k = 0; k < count; k += 1) {
    const o = k * 6;
    const dx = pb[o] - pa[o], dy = pb[o + 1] - pa[o + 1], dz = pb[o + 2] - pa[o + 2];
    const rate = dx * (pb[o + 3] - pa[o + 3]) + dy * (pb[o + 4] - pa[o + 4]) + dz * (pb[o + 5] - pa[o + 5]);
    if (k > 0 && prevRate < 0 && rate >= 0) {
      const a0 = stateFromSamples(primarySamples, k - 1)!, b0 = stateFromSamples(secondarySamples, k - 1)!;
      const a1 = stateFromSamples(primarySamples, k)!, b1 = stateFromSamples(secondarySamples, k)!;
      const t0 = timeOf(k - 1), t1 = timeOf(k);
      if (linearMinDistance(a0, b0, a1, b1, (t1 - t0) / 1000) < options.thresholdKm + slackKm) {
        const tca = refineTca(primary, secondary, t0, t1, toleranceMs);
        const sa = tca === null ? null : stateAt(primary, tca);
        const sb = tca === null ? null : stateAt(secondary, tca);
        if (tca !== null && sa && sb) {
          const miss = norm(sub(sb.r, sa.r));
          if (miss < options.thresholdKm) found.push({ tcaMs: tca, missDistanceKm: miss, relativeSpeedKmS: norm(sub(sb.v, sa.v)), primary: sa, secondary: sb });
        }
      }
    }
    prevRate = rate; // NaN (failed propagation) never satisfies the comparisons above.
  }
  return found;
}

/** 主・副 1 組の最接近（TCA）を期間内ですべて探す。 */
export function screenPair(primary: satellite.SatRec, secondary: satellite.SatRec, options: ScreenOptions): CloseApproach[] {
  const stepS = options.stepS ?? 30;
  return screenSampledPair(
    primary,
    sampleStates(primary, options.startMs, options.durationS, stepS),
    secondary,
    sampleStates(secondary, options.startMs, options.durationS, stepS),
    options,
  );
}

/** 近地点・遠地点の高度帯が閾値を超えて離れていれば接近し得ない（粗いふるい）。 */
export function altitudeBandsOverlap(a: satellite.SatRec, b: satellite.SatRec, thresholdKm: number): boolean {
  const re = 6378.135;
  // satrec.altp / alta are altitudes in Earth radii (perigee / apogee).
  const aLo = a.altp * re, aHi = a.alta * re, bLo = b.altp * re, bHi = b.alta * re;
  if (![aLo, aHi, bLo, bHi].every(Number.isFinite)) return true;
  return aLo - thresholdKm <= bHi && bLo - thresholdKm <= aHi;
}

// ---------------------------------------------------------------- 評価

export interface ConjunctionAssessmentInput {
  approach: CloseApproach;
  /** 主・副それぞれの RIC 1σ [m]。 */
  primarySigmaRicM: Vec3;
  secondarySigmaRicM: Vec3;
  /** 主＋副の衝突半径（hard-body radius）[m]。 */
  combinedHardBodyRadiusM: number;
}

export interface ConjunctionAssessment {
  geometry: EncounterGeometry;
  /** 遭遇面の結合共分散の長軸・短軸 1σ [m]。 */
  sigmaMajorM: number;
  sigmaMinorM: number;
  probability: number;
  maxProbability: number;
  maxProbabilityScale: number;
}

export function assessConjunction(input: ConjunctionAssessmentInput): ConjunctionAssessment {
  const { approach } = input;
  const geometry = encounterGeometry(approach.primary.r, approach.primary.v, approach.secondary.r, approach.secondary.v);
  const toKm = (s: Vec3): Vec3 => [s[0] / 1000, s[1] / 1000, s[2] / 1000];
  const c1 = ricSigmaToEciCovariance(toKm(input.primarySigmaRicM), approach.primary.r, approach.primary.v);
  const c2 = ricSigmaToEciCovariance(toKm(input.secondarySigmaRicM), approach.secondary.r, approach.secondary.v);
  const combined: Mat3 = [0, 1, 2].map((i) => [0, 1, 2].map((j) => c1[i][j] + c2[i][j]) as Vec3) as Mat3;
  const plane = projectToEncounterPlane(combined, geometry.basisRows);
  // Work in metres for numerical comfort.
  const planeM: Mat2 = [[plane[0][0] * 1e6, plane[0][1] * 1e6], [plane[1][0] * 1e6, plane[1][1] * 1e6]];
  const tr = planeM[0][0] + planeM[1][1];
  const det = planeM[0][0] * planeM[1][1] - planeM[0][1] * planeM[1][0];
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  // At TCA the miss vector lies (almost) in the plane, along +x by construction.
  const mean: [number, number] = [dot(sub(approach.secondary.r, approach.primary.r), geometry.basisRows[0]) * 1000, 0];
  const probability = collisionProbability2d(mean, planeM, input.combinedHardBodyRadiusM);
  const max = maximumProbabilityOverCovarianceScale(mean, planeM, input.combinedHardBodyRadiusM);
  return {
    geometry,
    sigmaMajorM: Math.sqrt(tr / 2 + disc),
    sigmaMinorM: Math.sqrt(Math.max(0, tr / 2 - disc)),
    probability,
    maxProbability: max.pcMax,
    maxProbabilityScale: max.scale,
  };
}
