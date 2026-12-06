/**
 * 軌道計算機の一覧。各計算機は入力欄と計算関数を宣言するだけで、UI
 * （src/components/analysis/OrbitalCalculator.tsx）は汎用に描画する。
 * カテゴリ構成は OEL の `orbital_calculator` の対話メニューに合わせている。
 */
import * as core from "./core";

export interface CalculatorInput {
  key: string;
  label: string;
  unit?: string;
  defaultValue: number;
  step?: number;
  help?: string;
}

/** 結果の 1 行。value が null の行は「—（定義なし）」と表示する。 */
export interface CalculatorRow {
  label: string;
  value: number | string | null;
  unit?: string;
  digits?: number;
}

export interface CalculatorOutput {
  rows: CalculatorRow[];
  notes?: string[];
}

export interface CalculatorDefinition {
  id: string;
  category: CalculatorCategory;
  title: string;
  description: string;
  inputs: CalculatorInput[];
  compute: (values: Record<string, number>) => CalculatorOutput;
  /** 前提・適用範囲（常に結果の下に表示する）。 */
  assumptions: string;
}

export type CalculatorCategory =
  | "円軌道"
  | "楕円軌道"
  | "状態量と軌道要素"
  | "遷移と ΔV"
  | "太陽同期・J2"
  | "位相調整・相対運動"
  | "食・地上軌跡"
  | "再突入"
  | "大気抵抗"
  | "ロケット方程式";

export const CALCULATOR_CATEGORIES: CalculatorCategory[] = [
  "円軌道",
  "楕円軌道",
  "状態量と軌道要素",
  "遷移と ΔV",
  "太陽同期・J2",
  "位相調整・相対運動",
  "食・地上軌跡",
  "再突入",
  "大気抵抗",
  "ロケット方程式",
];

const TWO_BODY = "二体問題（地球 μ = 398600.4415 km³/s²、球地球 Re = 6378.137 km）。J2・抗力・SRP・第三体は含みません。";
const IMPULSIVE = `${TWO_BODY} 噴射は瞬間的なインパルス。有限噴射・指向制約・運用上の制約は含みません。`;

const min = (s: number) => s / 60;
const hours = (s: number) => s / 3600;
const days = (s: number) => s / 86400;
const years = (s: number) => s / (86400 * 365.25);

const altitude = (key = "altitudeKm", label = "高度", defaultValue = 550): CalculatorInput => ({ key, label, unit: "km", defaultValue, step: 10 });

export const CALCULATORS: CalculatorDefinition[] = [
  // ------------------------------------------------ 円軌道
  {
    id: "circular-from-altitude",
    category: "円軌道",
    title: "高度から円軌道",
    description: "円軌道の速度・周期・平均運動・脱出速度。",
    inputs: [altitude()],
    compute: ({ altitudeKm }) => {
      const r = core.circularOrbitFromAltitude(altitudeKm);
      return {
        rows: [
          { label: "軌道半径", value: r.radiusKm, unit: "km", digits: 3 },
          { label: "円軌道速度", value: r.velocityKmS, unit: "km/s", digits: 4 },
          { label: "周期", value: min(r.periodS), unit: "分", digits: 3 },
          { label: "1 日の周回数", value: 86400 / r.periodS, unit: "周/日", digits: 3 },
          { label: "平均運動", value: r.meanMotionRadS, unit: "rad/s", digits: 7 },
          { label: "脱出速度", value: r.escapeVelocityKmS, unit: "km/s", digits: 4 },
        ],
      };
    },
    assumptions: TWO_BODY,
  },
  {
    id: "altitude-from-period",
    category: "円軌道",
    title: "周期から円軌道高度",
    description: "指定周期になる円軌道の軌道長半径と高度。",
    inputs: [{ key: "periodMin", label: "周期", unit: "分", defaultValue: 95.6, step: 0.1 }],
    compute: ({ periodMin }) => {
      const r = core.altitudeFromPeriod(periodMin * 60);
      return {
        rows: [
          { label: "軌道長半径", value: r.semiMajorAxisKm, unit: "km", digits: 3 },
          { label: "高度", value: r.altitudeKm, unit: "km", digits: 3 },
          { label: "円軌道速度", value: Math.sqrt(core.EARTH_MU_KM3_S2 / r.semiMajorAxisKm), unit: "km/s", digits: 4 },
        ],
      };
    },
    assumptions: TWO_BODY,
  },
  {
    id: "geosynchronous",
    category: "円軌道",
    title: "静止・地球同期軌道",
    description: "1 恒星日（既定）周期の円軌道高度と速度。",
    inputs: [{ key: "periodS", label: "周期", unit: "秒", defaultValue: core.SIDEREAL_DAY_S, step: 1 }],
    compute: ({ periodS }) => {
      const r = core.geosynchronousOrbit(periodS);
      return {
        rows: [
          { label: "軌道長半径", value: r.semiMajorAxisKm, unit: "km", digits: 3 },
          { label: "高度", value: r.altitudeKm, unit: "km", digits: 3 },
          { label: "円軌道速度", value: r.circularVelocityKmS, unit: "km/s", digits: 4 },
        ],
      };
    },
    assumptions: TWO_BODY,
  },
  // ------------------------------------------------ 楕円軌道
  {
    id: "apsis-from-altitudes",
    category: "楕円軌道",
    title: "近地点・遠地点高度から軌道要素",
    description: "軌道長半径・離心率・周期と、近地点／遠地点での速度（vis-viva）。",
    inputs: [altitude("perigeeAltitudeKm", "近地点高度", 400), altitude("apogeeAltitudeKm", "遠地点高度", 2000)],
    compute: ({ perigeeAltitudeKm, apogeeAltitudeKm }) => {
      const r = core.apsisVelocities(perigeeAltitudeKm, apogeeAltitudeKm);
      return {
        rows: [
          { label: "軌道長半径", value: r.semiMajorAxisKm, unit: "km", digits: 3 },
          { label: "離心率", value: r.eccentricity, digits: 6 },
          { label: "周期", value: min(r.periodS), unit: "分", digits: 3 },
          { label: "近地点速度", value: r.perigeeVelocityKmS, unit: "km/s", digits: 4 },
          { label: "遠地点速度", value: r.apogeeVelocityKmS, unit: "km/s", digits: 4 },
        ],
      };
    },
    assumptions: TWO_BODY,
  },
  {
    id: "apsis-from-elements",
    category: "楕円軌道",
    title: "軌道長半径・離心率から近地点／遠地点",
    description: "a と e から近地点・遠地点の半径と高度。",
    inputs: [
      { key: "semiMajorAxisKm", label: "軌道長半径", unit: "km", defaultValue: 7578.137, step: 10 },
      { key: "eccentricity", label: "離心率", defaultValue: 0.1, step: 0.001 },
    ],
    compute: ({ semiMajorAxisKm, eccentricity }) => {
      const r = core.apogeePerigeeFromElements(semiMajorAxisKm, eccentricity);
      return {
        rows: [
          { label: "近地点高度", value: r.perigeeAltitudeKm, unit: "km", digits: 3 },
          { label: "遠地点高度", value: r.apogeeAltitudeKm, unit: "km", digits: 3 },
          { label: "近地点半径", value: r.perigeeRadiusKm, unit: "km", digits: 3 },
          { label: "遠地点半径", value: r.apogeeRadiusKm, unit: "km", digits: 3 },
        ],
      };
    },
    assumptions: TWO_BODY,
  },
  {
    id: "vis-viva",
    category: "楕円軌道",
    title: "vis-viva 速度",
    description: "半径 r・軌道長半径 a の点での速度 v = √(μ(2/r − 1/a))。",
    inputs: [
      { key: "radiusKm", label: "半径", unit: "km", defaultValue: 6778.137, step: 10 },
      { key: "semiMajorAxisKm", label: "軌道長半径", unit: "km", defaultValue: 7578.137, step: 10 },
    ],
    compute: ({ radiusKm, semiMajorAxisKm }) => ({
      rows: [{ label: "速度", value: core.visVivaVelocity(radiusKm, semiMajorAxisKm), unit: "km/s", digits: 4 }],
    }),
    assumptions: TWO_BODY,
  },
  // ------------------------------------------------ 状態量と軌道要素
  {
    id: "rv-to-elements",
    category: "状態量と軌道要素",
    title: "位置・速度 → 軌道要素（特異対応）",
    description: "慣性系の r, v から軌道要素。円・赤道軌道では未定義の角の代わりに緯度引数・近地点経度・真経度を返します。",
    inputs: [
      { key: "rx", label: "rx", unit: "km", defaultValue: 6778.137, step: 1 },
      { key: "ry", label: "ry", unit: "km", defaultValue: 0, step: 1 },
      { key: "rz", label: "rz", unit: "km", defaultValue: 0, step: 1 },
      { key: "vx", label: "vx", unit: "km/s", defaultValue: 0, step: 0.001 },
      { key: "vy", label: "vy", unit: "km/s", defaultValue: 4.0, step: 0.001 },
      { key: "vz", label: "vz", unit: "km/s", defaultValue: 6.4, step: 0.001 },
    ],
    compute: ({ rx, ry, rz, vx, vy, vz }) => {
      const r = core.rvToRobustElements([rx, ry, rz], [vx, vy, vz]);
      const typeLabel = { circular: "円", elliptical: "楕円", parabolic: "放物線", hyperbolic: "双曲線" }[r.orbitType];
      return {
        rows: [
          { label: "軌道の種類", value: typeLabel },
          { label: "軌道長半径", value: r.semiMajorAxisKm, unit: "km", digits: 3 },
          { label: "離心率", value: r.eccentricity, digits: 6 },
          { label: "軌道傾斜角", value: r.inclinationDeg, unit: "°", digits: 4 },
          { label: "昇交点赤経", value: r.raanDeg, unit: "°", digits: 4 },
          { label: "近地点引数", value: r.argpDeg, unit: "°", digits: 4 },
          { label: "真近点角", value: r.trueAnomalyDeg, unit: "°", digits: 4 },
          { label: "緯度引数", value: r.argumentOfLatitudeDeg, unit: "°", digits: 4 },
          { label: "近地点経度", value: r.longitudeOfPerigeeDeg, unit: "°", digits: 4 },
          { label: "真経度", value: r.trueLongitudeDeg, unit: "°", digits: 4 },
          { label: "近地点高度", value: r.perigeeAltitudeKm, unit: "km", digits: 3 },
          { label: "遠地点高度", value: r.apogeeAltitudeKm, unit: "km", digits: 3 },
          { label: "周期", value: r.periodS === null ? null : min(r.periodS), unit: "分", digits: 3 },
          { label: "比エネルギー", value: r.specificEnergyKm2S2, unit: "km²/s²", digits: 4 },
          { label: "双曲線過剰速度 v∞", value: r.vInfinityKmS, unit: "km/s", digits: 4 },
        ],
        notes: r.notes,
      };
    },
    assumptions: "慣性系（地心）の位置・速度を想定。二体問題の幾何から直接求め、定義できない角は「—」になります。",
  },
  {
    id: "coe-to-rv",
    category: "状態量と軌道要素",
    title: "軌道要素 → 位置・速度",
    description: "古典軌道要素から慣性系の位置・速度。",
    inputs: [
      { key: "a", label: "軌道長半径", unit: "km", defaultValue: 6928.137, step: 10 },
      { key: "e", label: "離心率", defaultValue: 0.001, step: 0.001 },
      { key: "i", label: "軌道傾斜角", unit: "°", defaultValue: 97.6, step: 0.1 },
      { key: "raan", label: "昇交点赤経", unit: "°", defaultValue: 0, step: 1 },
      { key: "argp", label: "近地点引数", unit: "°", defaultValue: 0, step: 1 },
      { key: "nu", label: "真近点角", unit: "°", defaultValue: 0, step: 1 },
    ],
    compute: ({ a, e, i, raan, argp, nu }) => {
      const { positionKm: p, velocityKmS: v } = core.coeToRv(a, e, i, raan, argp, nu);
      return {
        rows: [
          { label: "rx", value: p[0], unit: "km", digits: 3 },
          { label: "ry", value: p[1], unit: "km", digits: 3 },
          { label: "rz", value: p[2], unit: "km", digits: 3 },
          { label: "vx", value: v[0], unit: "km/s", digits: 5 },
          { label: "vy", value: v[1], unit: "km/s", digits: 5 },
          { label: "vz", value: v[2], unit: "km/s", digits: 5 },
        ],
      };
    },
    assumptions: TWO_BODY,
  },
  // ------------------------------------------------ 遷移と ΔV
  {
    id: "hohmann",
    category: "遷移と ΔV",
    title: "円軌道間のホーマン遷移",
    description: "2 回噴射の ΔV と遷移時間。",
    inputs: [altitude("initialAltitudeKm", "初期高度", 400), altitude("finalAltitudeKm", "最終高度", 550)],
    compute: ({ initialAltitudeKm, finalAltitudeKm }) => {
      const r = core.hohmannTransfer(initialAltitudeKm, finalAltitudeKm);
      return {
        rows: [
          { label: "第 1 噴射", value: r.firstBurnKmS * 1000, unit: "m/s", digits: 2 },
          { label: "第 2 噴射", value: r.secondBurnKmS * 1000, unit: "m/s", digits: 2 },
          { label: "合計 ΔV", value: r.totalKmS * 1000, unit: "m/s", digits: 2 },
          { label: "遷移時間", value: min(r.transferTimeS), unit: "分", digits: 2 },
          { label: "遷移軌道の軌道長半径", value: r.transferSemiMajorAxisKm, unit: "km", digits: 3 },
        ],
      };
    },
    assumptions: IMPULSIVE,
  },
  {
    id: "rendezvous-phase",
    category: "遷移と ΔV",
    title: "ホーマン・ランデブーの位相角",
    description: "遷移開始時に目標が追跡機の何度前方にいればよいか、とシノディック周期。",
    inputs: [altitude("initialAltitudeKm", "追跡機の高度", 400), altitude("targetAltitudeKm", "目標の高度", 420)],
    compute: ({ initialAltitudeKm, targetAltitudeKm }) => {
      const r = core.hohmannRendezvousPhaseAngle(initialAltitudeKm, targetAltitudeKm);
      return {
        rows: [
          { label: "必要な位相角（目標が前方）", value: r.requiredPhaseAngleDeg, unit: "°", digits: 3 },
          { label: "遷移中に目標が進む角度", value: r.targetTravelDeg, unit: "°", digits: 3 },
          { label: "遷移時間", value: min(r.transferTimeS), unit: "分", digits: 2 },
          { label: "相対位相率", value: r.relativePhaseRateDegS * 86400, unit: "°/日", digits: 3 },
          { label: "シノディック周期", value: r.synodicPeriodS === null ? null : hours(r.synodicPeriodS), unit: "時間", digits: 2 },
        ],
      };
    },
    assumptions: `${IMPULSIVE} 同一平面の円軌道を仮定。`,
  },
  {
    id: "rendezvous-wait",
    category: "遷移と ΔV",
    title: "ホーマン・ランデブーの待ち時間",
    description: "現在の位相角から、必要な位相角になるまでの待ち時間。",
    inputs: [
      altitude("initialAltitudeKm", "追跡機の高度", 400),
      altitude("targetAltitudeKm", "目標の高度", 420),
      { key: "currentPhaseDeg", label: "現在の位相角（目標が前方）", unit: "°", defaultValue: 30, step: 1 },
    ],
    compute: ({ initialAltitudeKm, targetAltitudeKm, currentPhaseDeg }) => {
      const r = core.hohmannRendezvousWaitTime(initialAltitudeKm, targetAltitudeKm, currentPhaseDeg);
      return {
        rows: [
          { label: "必要な位相角", value: r.requiredPhaseAngleDeg, unit: "°", digits: 3 },
          { label: "待ち時間", value: r.waitTimeS === null ? null : hours(r.waitTimeS), unit: "時間", digits: 3 },
          { label: "シノディック周期", value: r.synodicPeriodS === null ? null : hours(r.synodicPeriodS), unit: "時間", digits: 2 },
        ],
      };
    },
    assumptions: `${IMPULSIVE} 平均運動の差だけで位相を進めます。`,
  },
  {
    id: "plane-change",
    category: "遷移と ΔV",
    title: "軌道面変更 ΔV（高度から）",
    description: "円軌道で傾斜角を Δi 変えるのに必要な ΔV = 2v·sin(Δi/2)。",
    inputs: [altitude(), { key: "angleDeg", label: "面変更角", unit: "°", defaultValue: 1, step: 0.1 }],
    compute: ({ altitudeKm, angleDeg }) => {
      const v = core.circularOrbitFromAltitude(altitudeKm).velocityKmS;
      return {
        rows: [
          { label: "円軌道速度", value: v, unit: "km/s", digits: 4 },
          { label: "必要 ΔV", value: core.planeChangeDeltaV(v, angleDeg) * 1000, unit: "m/s", digits: 2 },
        ],
      };
    },
    assumptions: IMPULSIVE,
  },
  {
    id: "combined-plane-change",
    category: "遷移と ΔV",
    title: "速度変更＋面変更の同時噴射",
    description: "速度 v1 → v2 と面変更角 Δi を 1 回で行う ΔV。",
    inputs: [
      { key: "v1", label: "噴射前の速度", unit: "km/s", defaultValue: 1.6, step: 0.01 },
      { key: "v2", label: "噴射後の速度", unit: "km/s", defaultValue: 3.07, step: 0.01 },
      { key: "angleDeg", label: "面変更角", unit: "°", defaultValue: 28.5, step: 0.1 },
    ],
    compute: ({ v1, v2, angleDeg }) => {
      const combined = core.combinedPlaneChangeDeltaV(v1, v2, angleDeg);
      const separate = Math.abs(v2 - v1) + core.planeChangeDeltaV(Math.max(v1, v2), angleDeg);
      return {
        rows: [
          { label: "同時噴射 ΔV", value: combined * 1000, unit: "m/s", digits: 1 },
          { label: "参考: 別々に噴く場合", value: separate * 1000, unit: "m/s", digits: 1 },
        ],
      };
    },
    assumptions: `${IMPULSIVE} 参考値は速度変更＋（速い方の速度での）面変更の和。`,
  },
  {
    id: "mission-recovery",
    category: "遷移と ΔV",
    title: "進行方向擾乱からのミッション回復",
    description: "円軌道で進行方向インパルスを受けたとき、元の軌道・スロットへ戻すための ΔV、推進剤、回復までの時間。",
    inputs: [
      altitude("referenceAltitudeKm", "基準高度", 550),
      { key: "disturbanceMS", label: "擾乱 ΔV（+ 前方）", unit: "m/s", defaultValue: 1, step: 0.1 },
      { key: "massKg", label: "衛星質量", unit: "kg", defaultValue: 100, step: 1 },
      { key: "ispS", label: "比推力", unit: "s", defaultValue: 220, step: 1 },
      { key: "toleranceDeg", label: "スロット許容誤差", unit: "°", defaultValue: 1, step: 0.1 },
      { key: "maxOrbits", label: "最大探索周回数", defaultValue: 5000, step: 100 },
    ],
    compute: (v) => {
      const r = core.missionRecoveryFromIntrackImpulse(v.referenceAltitudeKm, v.disturbanceMS, v.massKg, v.ispS, v.toleranceDeg, v.maxOrbits);
      const apsisLabel = { perigee: "近地点", apogee: "遠地点", circular: "円（擾乱なし）" }[r.disturbanceApsis];
      return {
        rows: [
          { label: "擾乱後の近地点高度", value: r.disturbedPerigeeAltitudeKm, unit: "km", digits: 3 },
          { label: "擾乱後の遠地点高度", value: r.disturbedApogeeAltitudeKm, unit: "km", digits: 3 },
          { label: "擾乱点", value: apsisLabel },
          { label: "擾乱後の周期", value: min(r.disturbedPeriodS), unit: "分", digits: 3 },
          { label: "回復噴射 ΔV", value: r.recoveryDeltaVMS, unit: "m/s", digits: 3 },
          { label: "回復推進剤", value: r.recoveryPropellantKg * 1000, unit: "g", digits: 2 },
          { label: "事象全体の ΔV（擾乱＋回復）", value: r.totalEventDeltaVMS, unit: "m/s", digits: 3 },
          { label: "連続位相で 1 周遅れ／進むまで", value: r.continuousSlotLapTimeS === null ? null : days(r.continuousSlotLapTimeS), unit: "日", digits: 2 },
          { label: "スロット回復までの周回", value: r.slotRecoveryOrbits, unit: "周", digits: 0 },
          { label: "スロット回復までの時間", value: r.slotRecoveryTimeS === null ? null : days(r.slotRecoveryTimeS), unit: "日", digits: 2 },
          { label: "最良の周回（探索内）", value: r.bestSlotOrbits, unit: "周", digits: 0 },
          { label: "最良の位相誤差", value: r.bestSlotPhaseErrorDeg, unit: "°", digits: 3 },
        ],
        notes: r.notes,
      };
    },
    assumptions: `${IMPULSIVE} 検知遅延・共分散・抗力・J2・衝突回避制約・運用の噴射窓は含みません。`,
  },
  // ------------------------------------------------ 太陽同期・J2
  {
    id: "sso-inclination",
    category: "太陽同期・J2",
    title: "太陽同期軌道の傾斜角",
    description: "昇交点の歳差が 360°/回帰年 になる傾斜角（一次 J2）。",
    inputs: [altitude(), { key: "eccentricity", label: "離心率", defaultValue: 0, step: 0.001 }],
    compute: ({ altitudeKm, eccentricity }) => {
      const r = core.sunSynchronousInclination(altitudeKm, eccentricity);
      return {
        rows: [
          { label: "傾斜角", value: r.inclinationDeg, unit: "°", digits: 4 },
          { label: "目標の昇交点歳差", value: r.targetPrecessionDegDay, unit: "°/日", digits: 6 },
          { label: "周期", value: min(r.periodS), unit: "分", digits: 3 },
        ],
      };
    },
    assumptions: "一次の J2 永年項のみ（J2 = 1.08262668e-3）。概念設計の目安で、平均要素と接触要素の差は扱いません。",
  },
  {
    id: "j2-rates",
    category: "太陽同期・J2",
    title: "J2 永年変化率",
    description: "昇交点赤経・近地点引数・平均近点角の J2 による変化率。",
    inputs: [
      altitude("altitudeKm", "高度（a − Re）", 550),
      { key: "eccentricity", label: "離心率", defaultValue: 0, step: 0.001 },
      { key: "inclinationDeg", label: "軌道傾斜角", unit: "°", defaultValue: 53, step: 0.1 },
    ],
    compute: ({ altitudeKm, eccentricity, inclinationDeg }) => {
      const r = core.j2SecularRates(core.EARTH_RADIUS_KM + altitudeKm, eccentricity, inclinationDeg);
      return {
        rows: [
          { label: "昇交点赤経の変化率", value: r.raanRateDegDay, unit: "°/日", digits: 5 },
          { label: "近地点引数の変化率", value: r.argPerigeeRateDegDay, unit: "°/日", digits: 5 },
          { label: "平均近点角の J2 補正", value: r.meanAnomalyJ2RateDegDay, unit: "°/日", digits: 5 },
          { label: "半通径 p", value: r.semiLatusRectumKm, unit: "km", digits: 3 },
        ],
      };
    },
    assumptions: "平均要素の一次 J2 永年項。抗力・SRP・第三体・共鳴は含みません。",
  },
  // ------------------------------------------------ 位相調整・相対運動
  {
    id: "phasing-drift",
    category: "位相調整・相対運動",
    title: "高度差による位相ドリフト",
    description: "高度を Δh 変えたときの進行方向ドリフト速度と 1 周差がつくまでの時間。",
    inputs: [altitude("referenceAltitudeKm", "基準高度", 550), { key: "altitudeChangeKm", label: "高度差（+ 上）", unit: "km", defaultValue: -10, step: 1 }],
    compute: ({ referenceAltitudeKm, altitudeChangeKm }) => {
      const r = core.phasingDriftFromAltitudeChange(referenceAltitudeKm, altitudeChangeKm);
      return {
        rows: [
          { label: "位相調整軌道の高度", value: r.phasingAltitudeKm, unit: "km", digits: 3 },
          { label: "ドリフト速度（+ 前進）", value: r.driftRateMS, unit: "m/s", digits: 3 },
          { label: "ドリフト角速度", value: r.driftDegPerDay, unit: "°/日", digits: 3 },
          { label: "基準 1 周あたり", value: r.driftPerReferenceOrbitKm, unit: "km", digits: 3 },
          { label: "1 周差がつくまで", value: r.lapTimeS === null ? null : days(r.lapTimeS), unit: "日", digits: 2 },
        ],
      };
    },
    assumptions: `${TWO_BODY} コンステレーションのスロット移動・展開時の位相分散の目安に使えます。`,
  },
  {
    id: "hcw-drift",
    category: "位相調整・相対運動",
    title: "HCW 進行方向ドリフト",
    description: "半径方向オフセットと進行方向速度誤差による、指定周回後の進行方向ずれ（Clohessy-Wiltshire）。",
    inputs: [
      altitude(),
      { key: "radialOffsetM", label: "半径方向オフセット", unit: "m", defaultValue: 100, step: 10 },
      { key: "velocityBiasMS", label: "進行方向速度誤差", unit: "m/s", defaultValue: 0, step: 0.01 },
      { key: "durationOrbits", label: "期間", unit: "周", defaultValue: 1, step: 1 },
    ],
    compute: ({ altitudeKm, radialOffsetM, velocityBiasMS, durationOrbits }) => {
      const r = core.hcwIntrackDrift(altitudeKm, radialOffsetM, velocityBiasMS, durationOrbits);
      return {
        rows: [
          { label: "半径方向オフセットによるずれ", value: r.radialOffsetDriftM, unit: "m", digits: 2 },
          { label: "速度誤差によるずれ", value: r.intrackVelocityDriftM, unit: "m", digits: 2 },
          { label: "進行方向ずれ（合計）", value: r.totalIntrackDriftM, unit: "m", digits: 2 },
          { label: "経過時間", value: hours(r.durationS), unit: "時間", digits: 3 },
        ],
      };
    },
    assumptions: "円軌道まわりの線形 HCW。小さな相対状態・短期間の直感用で、非線形ランデブー計画ではありません。",
  },
  // ------------------------------------------------ 食・地上軌跡
  {
    id: "eclipse",
    category: "食・地上軌跡",
    title: "円軌道の食時間",
    description: "高度と β 角（太陽方向と軌道面の角）から 1 周あたりの食時間。",
    inputs: [altitude(), { key: "betaDeg", label: "β 角", unit: "°", defaultValue: 0, step: 1 }],
    compute: ({ altitudeKm, betaDeg }) => {
      const r = core.circularEclipseEstimate(altitudeKm, betaDeg);
      return {
        rows: [
          { label: "食時間", value: min(r.eclipseDurationS), unit: "分", digits: 2 },
          { label: "食の割合", value: r.eclipseFraction * 100, unit: "%", digits: 2 },
          { label: "日照時間", value: min(r.sunlightDurationS), unit: "分", digits: 2 },
          { label: "食が無くなる β 角", value: r.betaCriticalDeg, unit: "°", digits: 3 },
          { label: "周期", value: min(r.periodS), unit: "分", digits: 3 },
        ],
      };
    },
    assumptions: "円柱影・β 角固定。半影・太陽視半径・季節変化・姿勢／電力制約は含みません（時系列の評価は「日照・電力成立性評価」）。",
  },
  {
    id: "ground-track-drift",
    category: "食・地上軌跡",
    title: "地上軌跡の西進量",
    description: "1 周あたりに赤道で地上軌跡が西へずれる角度と距離。",
    inputs: [altitude()],
    compute: ({ altitudeKm }) => {
      const r = core.groundTrackDrift(altitudeKm);
      return {
        rows: [
          { label: "1 周あたりの西進", value: Math.abs(r.westwardDriftDegPerOrbit), unit: "°", digits: 3 },
          { label: "赤道上の距離", value: Math.abs(r.equatorDriftKmPerOrbit), unit: "km", digits: 1 },
          { label: "1 恒星日の周回数", value: r.orbitsPerSiderealDay, unit: "周", digits: 4 },
        ],
      };
    },
    assumptions: "慣性空間の円軌道と球の自転地球。傾斜角・J2 の昇交点移動・離心率・抗力は無視します（J2 込みは衛星エディタの回帰軌道（RGT）ヘルパ）。",
  },
  {
    id: "repeat-ground-track",
    category: "食・地上軌跡",
    title: "回帰軌道の近似",
    description: "最大回帰日数までで経度閉合誤差が最小の回帰比と、厳密に回帰する高度。",
    inputs: [altitude("altitudeKm", "高度", 560), { key: "maxDays", label: "最大回帰日数", unit: "日", defaultValue: 15, step: 1 }],
    compute: ({ altitudeKm, maxDays }) => {
      const r = core.repeatGroundTrackApproximation(altitudeKm, maxDays);
      return {
        rows: [
          { label: "回帰比", value: `${r.repeatOrbits} 周 / ${r.repeatDays} 日` },
          { label: "閉合誤差", value: r.groundTrackErrorDeg, unit: "°", digits: 4 },
          { label: "閉合誤差（赤道距離）", value: r.groundTrackErrorKm, unit: "km", digits: 2 },
          { label: "厳密に回帰する高度", value: r.exactRepeatAltitudeKm, unit: "km", digits: 3 },
          { label: "厳密に回帰する周期", value: min(r.exactRepeatPeriodS), unit: "分", digits: 4 },
        ],
      };
    },
    assumptions: "J2 を含まない二体近似。実際の回帰軌道設計は J2 を含む衛星エディタの RGT ヘルパを使ってください。",
  },
  // ------------------------------------------------ 再突入
  {
    id: "entry-interface",
    category: "再突入",
    title: "突入界面での速度と経路角",
    description: "楕円軌道が突入界面高度を下降で通過するときの真空中の速度と飛行経路角。",
    inputs: [
      altitude("apogeeAltitudeKm", "遠地点高度", 400),
      altitude("perigeeAltitudeKm", "近地点高度", 50),
      { key: "interfaceAltitudeKm", label: "突入界面高度", unit: "km", defaultValue: 120, step: 1 },
    ],
    compute: ({ apogeeAltitudeKm, perigeeAltitudeKm, interfaceAltitudeKm }) => {
      const r = core.entryInterfaceEstimate(apogeeAltitudeKm, perigeeAltitudeKm, interfaceAltitudeKm);
      return {
        rows: [
          { label: "突入速度", value: r.speedKmS, unit: "km/s", digits: 4 },
          { label: "飛行経路角", value: r.flightPathAngleDeg, unit: "°", digits: 3 },
          { label: "真近点角", value: r.trueAnomalyDeg, unit: "°", digits: 3 },
          { label: "離心率", value: r.eccentricity, digits: 6 },
        ],
        notes: [r.note],
      };
    },
    assumptions: "真空の二体問題。加熱・減速・スキップアウト・荷重・生存性の評価ではありません。",
  },
  // ------------------------------------------------ 大気抵抗
  {
    id: "density",
    category: "大気抵抗",
    title: "高度から大気密度",
    description: "US Standard Atmosphere 1976 の近似密度。",
    inputs: [altitude("altitudeKm", "高度", 400)],
    compute: ({ altitudeKm }) => ({
      rows: [{ label: "密度", value: core.densityUssa1976(altitudeKm), unit: "kg/m³", digits: 4 }],
      notes: [core.atmosphericLifetimeWarning(altitudeKm)],
    }),
    assumptions: "USSA-1976（86 km 以下は層モデル、86〜1000 km は表の対数補間、1000 km 超は 0）。太陽活動・地磁気・昼夜差は含みません（軌道寿命は「軌道寿命・推進剤設計」が Harris-Priester 系で扱います）。",
  },
  {
    id: "drag-at-altitude",
    category: "大気抵抗",
    title: "高度での抗力と加速度",
    description: "円軌道速度で受ける抗力と加速度、弾道係数。",
    inputs: [
      altitude("altitudeKm", "高度", 400),
      { key: "massKg", label: "質量", unit: "kg", defaultValue: 100, step: 1 },
      { key: "cd", label: "抗力係数 Cd", defaultValue: 2.2, step: 0.1 },
      { key: "areaM2", label: "抗力面積", unit: "m²", defaultValue: 1, step: 0.1 },
    ],
    compute: ({ altitudeKm, massKg, cd, areaM2 }) => {
      const r = core.dragAtAltitude(altitudeKm, massKg, cd, areaM2);
      return {
        rows: [
          { label: "密度", value: r.densityKgM3, unit: "kg/m³", digits: 4 },
          { label: "抗力", value: r.forceN * 1e6, unit: "µN", digits: 3 },
          { label: "加速度", value: r.accelerationMS2, unit: "m/s²", digits: 4 },
          { label: "弾道係数 m/(Cd·A)", value: r.ballisticCoefficientKgM2, unit: "kg/m²", digits: 3 },
        ],
        notes: [r.warning],
      };
    },
    assumptions: "USSA-1976 密度と円軌道速度（大気の共回転は無視）。",
  },
  {
    id: "decay-rate",
    category: "大気抵抗",
    title: "円軌道の減衰率",
    description: "局所密度での da/dt ≈ −ρ/B·√(μa)。",
    inputs: [altitude("altitudeKm", "高度", 400), { key: "bc", label: "弾道係数 m/(Cd·A)", unit: "kg/m²", defaultValue: 45, step: 1 }],
    compute: ({ altitudeKm, bc }) => {
      const r = core.circularDecayRate(altitudeKm, bc);
      return {
        rows: [
          { label: "密度", value: r.densityKgM3, unit: "kg/m³", digits: 4 },
          { label: "高度低下率", value: -r.decayRateKmDay, unit: "km/日", digits: 4 },
          { label: "高度低下率（年換算）", value: -r.decayRateKmDay * 365.25, unit: "km/年", digits: 2 },
        ],
        notes: [core.atmosphericLifetimeWarning(altitudeKm)],
      };
    },
    assumptions: "その高度の局所密度だけで見た桁の目安で、寿命予測ではありません。",
  },
  {
    id: "lifetime-range",
    category: "大気抵抗",
    title: "落下までの寿命レンジ",
    description: "密度 ×0.3／×1／×3 の 3 ケースで再突入高度まで積分。",
    inputs: [
      altitude("initialAltitudeKm", "初期高度", 450),
      { key: "bc", label: "弾道係数 m/(Cd·A)", unit: "kg/m²", defaultValue: 45, step: 1 },
      { key: "deorbitAltitudeKm", label: "再突入とみなす高度", unit: "km", defaultValue: 120, step: 10 },
    ],
    compute: ({ initialAltitudeKm, bc, deorbitAltitudeKm }) => {
      const r = core.dragLifetimeRange(initialAltitudeKm, bc, deorbitAltitudeKm);
      return {
        rows: [
          { label: "低抗力（密度 ×0.3）", value: years(r.lowDragS), unit: "年", digits: 2 },
          { label: "標準（×1）", value: years(r.nominalS), unit: "年", digits: 2 },
          { label: "高抗力（×3）", value: years(r.highDragS), unit: "年", digits: 2 },
          { label: "標準（日数）", value: days(r.nominalS), unit: "日", digits: 0 },
        ],
        notes: [r.warning],
      };
    },
    assumptions: "円軌道の局所減衰率を 1 km 刻みで積分する USSA-1976 の目安。太陽活動・地磁気・姿勢・面積変化・離心率は含みません。",
  },
  // ------------------------------------------------ ロケット方程式
  {
    id: "rocket-dv",
    category: "ロケット方程式",
    title: "質量比から ΔV",
    description: "ΔV = Isp·g0·ln(m0/mf)。",
    inputs: [{ key: "ispS", label: "比推力", unit: "s", defaultValue: 220, step: 1 }, { key: "massRatio", label: "質量比 m0/mf", defaultValue: 1.05, step: 0.01 }],
    compute: ({ ispS, massRatio }) => ({ rows: [{ label: "ΔV", value: core.rocketEquationDeltaV(ispS, massRatio), unit: "m/s", digits: 2 }] }),
    assumptions: "理想ツィオルコフスキー式（g0 = 9.80665 m/s²）。",
  },
  {
    id: "rocket-mass",
    category: "ロケット方程式",
    title: "ΔV から質量比・推進剤",
    description: "必要な質量比・推進剤割合と、初期質量に対する推進剤量。",
    inputs: [
      { key: "deltaVMS", label: "ΔV", unit: "m/s", defaultValue: 100, step: 1 },
      { key: "ispS", label: "比推力", unit: "s", defaultValue: 220, step: 1 },
      { key: "initialMassKg", label: "初期質量", unit: "kg", defaultValue: 100, step: 1 },
    ],
    compute: ({ deltaVMS, ispS, initialMassKg }) => {
      const r = core.rocketEquationMassRatio(deltaVMS, ispS);
      return {
        rows: [
          { label: "質量比 m0/mf", value: r.massRatio, digits: 5 },
          { label: "推進剤割合", value: r.propellantFraction * 100, unit: "%", digits: 3 },
          { label: "推進剤量", value: initialMassKg * r.propellantFraction, unit: "kg", digits: 3 },
        ],
      };
    },
    assumptions: "理想ツィオルコフスキー式（g0 = 9.80665 m/s²）。",
  },
];

export function defaultInputValues(def: CalculatorDefinition): Record<string, number> {
  return Object.fromEntries(def.inputs.map((input) => [input.key, input.defaultValue]));
}

/** 計算を実行し、入力エラーは例外ではなく { error } で返す。 */
export function runCalculator(def: CalculatorDefinition, values: Record<string, number>): { output: CalculatorOutput } | { error: string } {
  for (const input of def.inputs) {
    if (!Number.isFinite(values[input.key])) return { error: `${input.label} を入力してください。` };
  }
  try {
    return { output: def.compute(values) };
  } catch (err) {
    if (err instanceof core.CalculatorInputError) return { error: err.message };
    throw err;
  }
}
