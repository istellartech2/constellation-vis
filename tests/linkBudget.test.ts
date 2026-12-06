import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { parseScenarioToml } from "../src/cli/scenarioParser";
import { toSatrec } from "../src/lib/satellites";
import {
  computeLinkLedger,
  DEFAULT_LINK_BUDGET_PARAMS,
  evaluateLinkBudgetTimeline,
  freeSpacePathLossDb,
  LinkBudgetInputError,
  noiseDensityDbwHz,
  p618RainAttenuationDb,
  p838RainCoefficients,
  p838SpecificRainAttenuationDbPerKm,
  validateLinkBudgetParams,
} from "../src/lib/linkBudget";

describe("free-space link ledger", () => {
  it("FSPL matches 92.45 + 20log10(R km) + 20log10(f GHz)", () => {
    expect(freeSpacePathLossDb(1000, 2e9)).toBeCloseTo(92.45 + 60 + 20 * Math.log10(2), 2);
    expect(freeSpacePathLossDb(2000, 8.2e9) - freeSpacePathLossDb(1000, 8.2e9)).toBeCloseTo(20 * Math.log10(2), 10);
  });

  it("noise density at 290 K is −204 dBW/Hz", () => {
    expect(noiseDensityDbwHz(290)).toBeCloseTo(-203.98, 2);
  });

  it("ledger terms close: Eb/N0 = EIRP + Gr − L − N0 − 10log10(Rb)", () => {
    const p = { ...DEFAULT_LINK_BUDGET_PARAMS, gaseousZenithLossDb: 0 };
    const l = computeLinkLedger(2000, 30, { latitudeDeg: 35, heightKm: 0 }, p);
    const expected = 10 * Math.log10(5) + 6 - 1 + 47 - l.fsplDb - 0.5 - 2 - noiseDensityDbwHz(200) - 10 * Math.log10(50e6);
    expect(l.ebN0Db).toBeCloseTo(expected, 10);
    expect(l.marginDb).toBeCloseTo(l.ebN0Db - 4.4, 12);
    // At the max data rate the margin equals the required margin.
    const atMax = computeLinkLedger(2000, 30, { latitudeDeg: 35, heightKm: 0 }, { ...p, dataRateBps: l.maxDataRateBps });
    expect(atMax.marginDb).toBeCloseTo(p.requiredMarginDb, 9);
  });

  it("gaseous loss scales with 1/sin(el) and is floored at 5°", () => {
    const p = { ...DEFAULT_LINK_BUDGET_PARAMS, gaseousZenithLossDb: 0.1 };
    const site = { latitudeDeg: 0, heightKm: 0 };
    expect(computeLinkLedger(1000, 90, site, p).gaseousLossDb).toBeCloseTo(0.1, 12);
    expect(computeLinkLedger(1000, 30, site, p).gaseousLossDb).toBeCloseTo(0.2, 12);
    expect(computeLinkLedger(1000, 2, site, p).gaseousLossDb).toBeCloseTo(computeLinkLedger(1000, 5, site, p).gaseousLossDb, 12);
  });

  it("rejects invalid parameters", () => {
    expect(() => validateLinkBudgetParams({ ...DEFAULT_LINK_BUDGET_PARAMS, txPowerW: 0 })).toThrow(LinkBudgetInputError);
    expect(() => validateLinkBudgetParams({ ...DEFAULT_LINK_BUDGET_PARAMS, rainExceedancePercent: 10 })).toThrow(LinkBudgetInputError);
    expect(() => validateLinkBudgetParams({ ...DEFAULT_LINK_BUDGET_PARAMS, rainRateR001MmH: 10, frequencyGHz: 70 })).toThrow(LinkBudgetInputError);
  });
});

describe("ITU-R rain attenuation", () => {
  it("P.838-3 coefficients reproduce the Recommendation's table (horizontal/vertical at el=0)", () => {
    // Horizontal polarisation (τ=0) at zero elevation gives kH, αH; τ=90° gives kV, αV.
    const h10 = p838RainCoefficients(10, 0, 0);
    expect(h10.k).toBeCloseTo(0.01217, 4);
    expect(h10.alpha).toBeCloseTo(1.2571, 3);
    const v10 = p838RainCoefficients(10, 0, 90);
    expect(v10.k).toBeCloseTo(0.01129, 4);
    expect(v10.alpha).toBeCloseTo(1.2156, 3);
    const h20 = p838RainCoefficients(20, 0, 0);
    expect(h20.k).toBeCloseTo(0.09164, 3);
    expect(h20.alpha).toBeCloseTo(1.0568, 3);
  });

  it("specific attenuation grows with rain rate and frequency", () => {
    expect(p838SpecificRainAttenuationDbPerKm(20, 50, 30, 45)).toBeGreaterThan(p838SpecificRainAttenuationDbPerKm(20, 10, 30, 45));
    expect(p838SpecificRainAttenuationDbPerKm(30, 50, 30, 45)).toBeGreaterThan(p838SpecificRainAttenuationDbPerKm(12, 50, 30, 45));
  });

  it("P.618: zero without rain, larger for rarer exceedance, larger at Ka than X", () => {
    const base = { frequencyGHz: 20, elevationDeg: 40, stationLatitudeDeg: 35.7, stationHeightKm: 0, rainHeightKm: 4.5, rainRateR001MmH: 50, polarizationTiltDeg: 45, exceedancePercent: 0.01 };
    expect(p618RainAttenuationDb({ ...base, rainRateR001MmH: 0 })).toBe(0);
    expect(p618RainAttenuationDb({ ...base, stationHeightKm: 5 })).toBe(0);
    const a001 = p618RainAttenuationDb(base);
    const a01 = p618RainAttenuationDb({ ...base, exceedancePercent: 0.1 });
    const a1 = p618RainAttenuationDb({ ...base, exceedancePercent: 1 });
    expect(a001).toBeGreaterThan(a01);
    expect(a01).toBeGreaterThan(a1);
    expect(a001).toBeGreaterThan(5);
    expect(a001).toBeLessThan(40);
    expect(p618RainAttenuationDb({ ...base, frequencyGHz: 8.2 })).toBeLessThan(a001);
    // Lower elevation means a longer path through rain.
    expect(p618RainAttenuationDb({ ...base, elevationDeg: 10 })).toBeGreaterThan(a001);
  });
});

describe("link budget timeline", () => {
  it("summarises passes consistently with the samples", async () => {
    const scenario = parseScenarioToml(await readFile("tests/transporter-tokyo-tsukuba.toml", "utf8"));
    const satrec = toSatrec(scenario.satellites[0].spec);
    const station = scenario.terminals[0];
    const params = { ...DEFAULT_LINK_BUDGET_PARAMS, rainRateR001MmH: 50 };
    const { samples, summary } = evaluateLinkBudgetTimeline({ satrec, station, start: scenario.startTime, durationS: 86_400, stepS: 10, params });
    expect(summary.passes.length).toBeGreaterThan(0);
    const visibleCount = samples.filter((s) => s.visible).length;
    expect(summary.contactTimeS).toBe(visibleCount * 10);
    expect(summary.closedTimeS).toBeLessThanOrEqual(summary.contactTimeS);
    expect(summary.fixedRateVolumeBits).toBeCloseTo(summary.closedTimeS * params.dataRateBps, 3);
    for (const s of samples) {
      if (s.visible) expect(s.elevationDeg).toBeGreaterThanOrEqual(station.minElevationDeg - 1e-9);
      if (s.closed) expect(s.marginDb!).toBeGreaterThanOrEqual(params.requiredMarginDb);
    }
    // Best margin occurs at minimum range within each pass (rain grows at low elevation, too).
    for (const pass of summary.passes) {
      expect(pass.minMarginDb).toBeLessThanOrEqual(pass.maxMarginDb);
      expect(pass.adaptiveVolumeBits).toBeLessThanOrEqual(pass.durationS * params.dataRateBps * 4 + 1e-6);
    }
  });
});
