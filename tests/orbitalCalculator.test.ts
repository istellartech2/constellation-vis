import { describe, expect, it } from "bun:test";
import * as c from "../src/lib/orbitalCalculator/core";
import { CALCULATORS, CALCULATOR_CATEGORIES, defaultInputValues, runCalculator } from "../src/lib/orbitalCalculator/registry";

describe("orbital calculator core", () => {
  it("circular orbit at 550 km matches textbook values", () => {
    const r = c.circularOrbitFromAltitude(550);
    expect(r.velocityKmS).toBeCloseTo(7.5851, 3);
    expect(r.periodS / 60).toBeCloseTo(95.63, 1);
    expect(r.escapeVelocityKmS).toBeCloseTo(r.velocityKmS * Math.SQRT2, 10);
  });

  it("geosynchronous altitude is ~35786 km", () => {
    const r = c.geosynchronousOrbit();
    expect(r.altitudeKm).toBeCloseTo(35786, 0);
    expect(r.circularVelocityKmS).toBeCloseTo(3.0747, 3);
  });

  it("period ↔ altitude round trips", () => {
    const alt = c.altitudeFromPeriod(c.circularOrbitFromAltitude(812.3).periodS).altitudeKm;
    expect(alt).toBeCloseTo(812.3, 8);
  });

  it("Hohmann LEO→GEO is ~3.9 km/s total and conserves energy bookkeeping", () => {
    const r = c.hohmannTransfer(300, 35786);
    expect(r.totalKmS).toBeCloseTo(3.893, 2);
    expect(r.transferTimeS / 3600).toBeCloseTo(5.27, 1);
    const down = c.hohmannTransfer(35786, 300);
    expect(down.totalKmS).toBeCloseTo(r.totalKmS, 12);
    expect(() => c.hohmannTransfer(500, 500)).toThrow(c.CalculatorInputError);
  });

  it("rendezvous phase: target ahead when chaser is lower, wait time advances phase to the requirement", () => {
    const p = c.hohmannRendezvousPhaseAngle(400, 420);
    expect(p.requiredPhaseAngleDeg).toBeGreaterThan(0);
    expect(p.relativePhaseRateDegS).toBeLessThan(0); // higher target is slower
    const w = c.hohmannRendezvousWaitTime(400, 420, p.requiredPhaseAngleDeg + 10);
    // relative rate is negative: the phase shrinks by 10° at |rate|.
    expect(w.waitTimeS!).toBeCloseTo(10 / Math.abs(p.relativePhaseRateDegS), 6);
    const up = c.hohmannRendezvousWaitTime(420, 400, 0);
    expect(up.waitTimeS!).toBeGreaterThanOrEqual(0);
  });

  it("plane change and combined manoeuvre", () => {
    expect(c.planeChangeDeltaV(7.5, 60)).toBeCloseTo(7.5, 12);
    expect(c.combinedPlaneChangeDeltaV(1.6, 3.07, 0)).toBeCloseTo(1.47, 12);
    // Law of cosines equivalence.
    const v1 = 1.6, v2 = 3.07, a = 28.5 * Math.PI / 180;
    expect(c.combinedPlaneChangeDeltaV(v1, v2, 28.5)).toBeCloseTo(Math.sqrt(v1 * v1 + v2 * v2 - 2 * v1 * v2 * Math.cos(a)), 12);
  });

  it("sun-synchronous inclination at 550 km is ~97.6°, and yields the solar rate via J2 rates", () => {
    const sso = c.sunSynchronousInclination(550);
    expect(sso.inclinationDeg).toBeCloseTo(97.59, 1);
    const rates = c.j2SecularRates(c.EARTH_RADIUS_KM + 550, 0, sso.inclinationDeg);
    expect(rates.raanRateDegDay).toBeCloseTo(360 / c.TROPICAL_YEAR_DAYS, 9);
    expect(() => c.sunSynchronousInclination(8000)).toThrow(c.CalculatorInputError);
  });

  it("J2 rates: critical inclination freezes perigee; ISS RAAN rate ≈ −5 °/day", () => {
    const crit = c.j2SecularRates(7000, 0.01, Math.acos(Math.sqrt(1 / 5)) * 180 / Math.PI);
    expect(Math.abs(crit.argPerigeeRateDegDay)).toBeLessThan(1e-12);
    expect(c.j2SecularRates(c.EARTH_RADIUS_KM + 420, 0, 51.6).raanRateDegDay).toBeCloseTo(-5.0, 0);
  });

  it("HCW drift: a 1 m/s along-track bias drifts −3·v·t per orbit (secular)", () => {
    const r = c.hcwIntrackDrift(550, 0, 1, 1);
    expect(r.totalIntrackDriftM).toBeCloseTo(-3 * 1 * r.durationS, 6);
  });

  it("eclipse: zero above the critical beta, ~35 min at beta 0 for 550 km", () => {
    const e0 = c.circularEclipseEstimate(550, 0);
    expect(e0.eclipseDurationS / 60).toBeCloseTo(35.9, 0);
    expect(c.circularEclipseEstimate(550, e0.betaCriticalDeg + 0.1).eclipseDurationS).toBe(0);
  });

  it("ground track and repeat ground track", () => {
    const g = c.groundTrackDrift(550);
    expect(g.orbitsPerSiderealDay).toBeCloseTo(c.SIDEREAL_DAY_S / c.circularOrbitFromAltitude(550).periodS, 12);
    const r = c.repeatGroundTrackApproximation(560, 15);
    expect(Math.abs(r.groundTrackErrorDeg)).toBeLessThan(3);
    // The exact altitude closes the cycle exactly.
    const exact = c.repeatGroundTrackApproximation(r.exactRepeatAltitudeKm, r.repeatDays);
    expect(Math.abs(exact.groundTrackErrorDeg)).toBeLessThan(1e-6);
  });

  it("entry interface: descending flight-path angle is negative", () => {
    const r = c.entryInterfaceEstimate(400, 50, 120);
    expect(r.flightPathAngleDeg).toBeLessThan(0);
    expect(r.trueAnomalyDeg).toBeGreaterThan(180);
    // Energy check (vis-viva).
    const a = r.semiMajorAxisKm;
    expect(r.speedKmS ** 2).toBeCloseTo(c.EARTH_MU_KM3_S2 * (2 / (c.EARTH_RADIUS_KM + 120) - 1 / a), 9);
    expect(() => c.entryInterfaceEstimate(400, 150, 120)).toThrow(c.CalculatorInputError);
  });

  it("phasing drift: lowering drifts ahead", () => {
    const r = c.phasingDriftFromAltitudeChange(550, -10);
    expect(r.driftRateMS).toBeGreaterThan(0);
    expect(r.lapTimeS! / 86400).toBeGreaterThan(10);
  });

  it("mission recovery: prograde impulse raises apogee and costs |dv| to recover", () => {
    const r = c.missionRecoveryFromIntrackImpulse(550, 1, 100, 220);
    expect(r.disturbanceApsis).toBe("perigee");
    expect(r.disturbedPerigeeAltitudeKm).toBeCloseTo(550, 9);
    // dr_a ≈ 4·r·dv/v for small dv.
    const circ = c.circularOrbitFromAltitude(550);
    expect(r.disturbedApogeeAltitudeKm - 550).toBeCloseTo(4 * circ.radiusKm * 0.001 / circ.velocityKmS, 1);
    expect(r.recoveryDeltaVMS).toBe(1);
    expect(r.recoveryPropellantKg).toBeCloseTo(100 * (1 - Math.exp(-1 / (220 * 9.80665))), 12);
    expect(r.slotRecoveryOrbits).not.toBeNull();
    expect(r.slotRecoveryPhaseErrorDeg!).toBeLessThanOrEqual(1);
    const neg = c.missionRecoveryFromIntrackImpulse(550, -2, 100, 220, 0.5);
    expect(neg.disturbanceApsis).toBe("apogee");
    expect(neg.disturbedApogeeAltitudeKm).toBeCloseTo(550, 9);
  });

  it("rocket equation round trips", () => {
    const { massRatio } = c.rocketEquationMassRatio(123.4, 220);
    expect(c.rocketEquationDeltaV(220, massRatio)).toBeCloseTo(123.4, 9);
  });

  it("USSA-1976 density: sea level 1.225 kg/m³, table points exact, zero above 1000 km", () => {
    expect(c.densityUssa1976(0)).toBeCloseTo(1.225, 3);
    expect(c.densityUssa1976(400)).toBeCloseTo(3.725e-12, 15);
    expect(c.densityUssa1976(1000)).toBeCloseTo(3.019e-15, 18);
    expect(c.densityUssa1976(1001)).toBe(0);
    // monotone decreasing
    let prev = Infinity;
    for (let h = 0; h <= 1000; h += 5) {
      const rho = c.densityUssa1976(h);
      expect(rho).toBeLessThan(prev);
      prev = rho;
    }
  });

  it("drag lifetime: denser atmosphere shortens life; scale ×3 ≈ one third", () => {
    const r = c.dragLifetimeRange(450, 45, 120);
    expect(r.highDragS).toBeLessThan(r.nominalS);
    expect(r.nominalS).toBeLessThan(r.lowDragS);
    expect(r.nominalS / r.highDragS).toBeCloseTo(3, 9);
    expect(() => c.dragLifetimeRange(1200, 45, 120)).toThrow(c.CalculatorInputError);
  });

  it("COE → RV → robust elements round trips", () => {
    const { positionKm, velocityKmS } = c.coeToRv(7000, 0.01, 51.6, 30, 40, 50);
    const el = c.rvToRobustElements(positionKm, velocityKmS);
    expect(el.semiMajorAxisKm!).toBeCloseTo(7000, 6);
    expect(el.eccentricity).toBeCloseTo(0.01, 9);
    expect(el.inclinationDeg).toBeCloseTo(51.6, 9);
    expect(el.raanDeg!).toBeCloseTo(30, 9);
    expect(el.argpDeg!).toBeCloseTo(40, 7);
    expect(el.trueAnomalyDeg!).toBeCloseTo(50, 7);
  });

  it("robust elements use the alternate angle for singular orbits", () => {
    const v = Math.sqrt(c.EARTH_MU_KM3_S2 / 7000);
    const eq = c.rvToRobustElements([0, 7000, 0], [-v, 0, 0]);
    expect(eq.orbitType).toBe("circular");
    expect(eq.raanDeg).toBeNull();
    expect(eq.argpDeg).toBeNull();
    expect(eq.trueLongitudeDeg!).toBeCloseTo(90, 9);
    const hyp = c.rvToRobustElements([7000, 0, 0], [0, 12, 0]);
    expect(hyp.orbitType).toBe("hyperbolic");
    expect(hyp.periodS).toBeNull();
    expect(hyp.vInfinityKmS!).toBeGreaterThan(0);
  });
});

describe("orbital calculator registry", () => {
  it("every calculator runs with its defaults and returns finite rows", () => {
    for (const def of CALCULATORS) {
      expect(CALCULATOR_CATEGORIES).toContain(def.category);
      const result = runCalculator(def, defaultInputValues(def));
      if ("error" in result) throw new Error(`${def.id}: ${result.error}`);
      expect(result.output.rows.length).toBeGreaterThan(0);
      for (const row of result.output.rows) {
        if (typeof row.value === "number") expect(Number.isFinite(row.value)).toBe(true);
      }
    }
  });

  it("ids are unique and every category has a calculator", () => {
    expect(new Set(CALCULATORS.map((d) => d.id)).size).toBe(CALCULATORS.length);
    for (const cat of CALCULATOR_CATEGORIES) expect(CALCULATORS.some((d) => d.category === cat)).toBe(true);
  });

  it("input errors are returned, not thrown", () => {
    const def = CALCULATORS.find((d) => d.id === "hohmann")!;
    expect(runCalculator(def, { initialAltitudeKm: 500, finalAltitudeKm: 500 })).toHaveProperty("error");
    expect(runCalculator(def, { initialAltitudeKm: Number.NaN, finalAltitudeKm: 500 })).toHaveProperty("error");
  });
});
