import { describe, expect, it } from "bun:test";
import {
  altitudeBandsOverlap,
  assessConjunction,
  collisionProbability2d,
  ConjunctionError,
  encounterGeometry,
  erfc,
  maximumProbabilityOverCovarianceScale,
  ricBasis,
  ricSigmaToEciCovariance,
  screenPair,
  stateAt,
  type Vec3,
} from "../src/lib/conjunction";
import { toSatrec, type SatelliteSpec } from "../src/lib/satellites";

const epoch = new Date("2026-08-18T00:00:00Z");
function circular(satnum: number, altitudeKm: number, inclinationDeg: number, raanDeg: number, meanAnomalyDeg: number): SatelliteSpec {
  return {
    type: "elements",
    elements: { satnum, epoch, semiMajorAxisKm: 6378.137 + altitudeKm, eccentricity: 0, inclinationDeg, raanDeg, argPerigeeDeg: 0, meanAnomalyDeg },
  };
}

/** Brute-force polar-grid integral of a 2D Gaussian over the hard-body disk. */
function gridPc(mean: [number, number], cov: [[number, number], [number, number]], R: number): number {
  const det = cov[0][0] * cov[1][1] - cov[0][1] * cov[1][0];
  const inv = [[cov[1][1] / det, -cov[0][1] / det], [-cov[1][0] / det, cov[0][0] / det]];
  const nr = 400, nt = 720;
  let sum = 0;
  for (let i = 0; i < nr; i += 1) {
    const r = ((i + 0.5) / nr) * R;
    for (let j = 0; j < nt; j += 1) {
      const t = ((j + 0.5) / nt) * 2 * Math.PI;
      const dx = r * Math.cos(t) - mean[0], dy = r * Math.sin(t) - mean[1];
      const q = dx * (inv[0][0] * dx + inv[0][1] * dy) + dy * (inv[1][0] * dx + inv[1][1] * dy);
      sum += Math.exp(-0.5 * q) * r;
    }
  }
  return (sum * (R / nr) * ((2 * Math.PI) / nt)) / (2 * Math.PI * Math.sqrt(det));
}

describe("normal tail", () => {
  it("erfc matches reference values with relative accuracy in the tail", () => {
    expect(erfc(0)).toBeCloseTo(1, 7);
    expect(erfc(1) / 0.15729920705028513).toBeCloseTo(1, 12);
    expect(erfc(3) / 2.209049699858544e-5).toBeCloseTo(1, 10);
    expect(erfc(5) / 1.5374597944280349e-12).toBeCloseTo(1, 10);
    expect(erfc(-1)).toBeCloseTo(2 - 0.15729920705028513, 12);
    expect(erfc(10) / 2.088487583762545e-45).toBeCloseTo(1, 10);
    expect(erfc(2.4) / 6.885138966450786e-4).toBeCloseTo(1, 10);
    expect(erfc(2.6) / 2.360344165293492e-4).toBeCloseTo(1, 10);
  });
});

describe("2D collision probability", () => {
  it("isotropic, centred: Pc = 1 − exp(−R²/2σ²)", () => {
    const pc = collisionProbability2d([0, 0], [[100 ** 2, 0], [0, 100 ** 2]], 10);
    expect(pc / (1 - Math.exp(-0.005))).toBeCloseTo(1, 6);
  });

  it("isotropic, offset: matches the small-disk approximation", () => {
    const pc = collisionProbability2d([300, 0], [[100 ** 2, 0], [0, 100 ** 2]], 5);
    const approx = (25 / (2 * 100 ** 2)) * Math.exp(-(300 ** 2) / (2 * 100 ** 2));
    expect(pc / approx).toBeCloseTo(1, 2);
  });

  it("correlated covariance agrees with a brute-force grid integral", () => {
    const cov: [[number, number], [number, number]] = [[4e4, 3e4], [3e4, 9e4]];
    for (const mean of [[100, 50], [-250, 400], [0, 0]] as Array<[number, number]>) {
      const pc = collisionProbability2d(mean, cov, 20);
      expect(pc / gridPc(mean, cov, 20)).toBeCloseTo(1, 3);
    }
  });

  it("very small probabilities keep relative accuracy", () => {
    // 8σ miss: Pc ~ 1e-17. (Beyond the 12σ tail cut the result is 0 by design, as in OEL.)
    const pc = collisionProbability2d([800, 0], [[100 ** 2, 0], [0, 100 ** 2]], 5);
    const approx = (25 / (2 * 100 ** 2)) * Math.exp(-(800 ** 2) / (2 * 100 ** 2));
    expect(pc).toBeGreaterThan(0);
    expect(pc / approx).toBeCloseTo(1, 1);
    expect(collisionProbability2d([2000, 0], [[100 ** 2, 0], [0, 100 ** 2]], 5)).toBe(0);
  });

  it("max Pc over covariance scale is ≈ R²/(e·d²) for isotropic covariance", () => {
    const d = 500, R = 10;
    const { pcMax } = maximumProbabilityOverCovarianceScale([d, 0], [[100 ** 2, 0], [0, 100 ** 2]], R);
    expect(pcMax / ((R * R) / (Math.E * d * d))).toBeCloseTo(1, 2);
  });

  it("rejects non-positive-definite covariance", () => {
    expect(() => collisionProbability2d([0, 0], [[1, 2], [2, 1]], 1)).toThrow(ConjunctionError);
  });
});

describe("frames", () => {
  it("RIC basis is orthonormal and right-handed", () => {
    const b = ricBasis([7000, 100, -50], [0.1, 7.5, 0.3]);
    const d = (a: Vec3, c: Vec3) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) expect(d(b[i], b[j])).toBeCloseTo(i === j ? 1 : 0, 12);
  });

  it("RIC sigma covariance keeps its trace", () => {
    const c = ricSigmaToEciCovariance([0.01, 0.1, 0.02], [7000, 0, 0], [0, 5, 5]);
    expect(c[0][0] + c[1][1] + c[2][2]).toBeCloseTo(0.0001 + 0.01 + 0.0004, 14);
  });

  it("encounter frame: z along relative velocity, miss along +x", () => {
    const g = encounterGeometry([7000, 0, 0], [0, 7.5, 0], [7000, 0.5, 1], [0, 0, 7.5]);
    const [x, , z] = g.basisRows;
    expect(z[1]).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(z[2]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(x[0] * 0 + x[1] * 0.5 + x[2] * 1).toBeGreaterThan(0);
    expect(g.relativeSpeedKmS).toBeCloseTo(7.5 * Math.SQRT2, 12);
    expect(g.approachAngleDeg).toBeCloseTo(135, 9);
  });
});

describe("screening", () => {
  it("finds the polar crossing of two phased polar orbits and refines TCA", () => {
    // Two 550 km polar orbits 90° apart in RAAN, both reaching the north pole together.
    const a = toSatrec(circular(91001, 550, 90, 0, 0));
    const b = toSatrec(circular(91002, 550, 90, 90, 0));
    const approaches = screenPair(a, b, { startMs: epoch.getTime(), durationS: 6 * 3600, thresholdKm: 50 });
    expect(approaches.length).toBeGreaterThan(0);
    for (const ap of approaches) {
      // TCA really is a local minimum.
      const d = (t: number) => {
        const sa = stateAt(a, t)!, sb = stateAt(b, t)!;
        return Math.hypot(sb.r[0] - sa.r[0], sb.r[1] - sa.r[1], sb.r[2] - sa.r[2]);
      };
      expect(d(ap.tcaMs)).toBeLessThanOrEqual(d(ap.tcaMs - 500) + 1e-9);
      expect(d(ap.tcaMs)).toBeLessThanOrEqual(d(ap.tcaMs + 500) + 1e-9);
      expect(ap.relativeSpeedKmS).toBeGreaterThan(5);
    }
    const close = approaches.reduce((p, q) => (q.missDistanceKm < p.missDistanceKm ? q : p));
    const assessed = assessConjunction({ approach: close, primarySigmaRicM: [50, 200, 50], secondarySigmaRicM: [50, 200, 50], combinedHardBodyRadiusM: 10 });
    expect(assessed.probability).toBeGreaterThanOrEqual(0);
    expect(assessed.maxProbability).toBeGreaterThanOrEqual(assessed.probability);
    expect(assessed.sigmaMajorM).toBeGreaterThanOrEqual(assessed.sigmaMinorM);
  });

  it("altitude band filter separates disjoint shells", () => {
    const low = toSatrec(circular(91003, 400, 53, 0, 0));
    const high = toSatrec(circular(91004, 1200, 53, 0, 0));
    expect(altitudeBandsOverlap(low, high, 10)).toBe(false);
    expect(altitudeBandsOverlap(low, toSatrec(circular(91005, 405, 97, 0, 0)), 10)).toBe(true);
  });
});
