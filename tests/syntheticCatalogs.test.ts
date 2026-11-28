import { describe, expect, it } from "bun:test";
import { j2SecularRates } from "../src/lib/j2Propagator";
import { SYNTHETIC_COUNTS, sunRightAscensionDeg, syntheticCatalog } from "../src/lib/syntheticCatalogs";

const DEG = Math.PI / 180;
const EARTH_RADIUS_KM = 6378.137;
const epochMs = Date.UTC(2026, 10, 25);
const wrapDeg = (deg: number) => ((deg % 360) + 540) % 360 - 180;

function starmindPlaneElements(count: number) {
  const cat = syntheticCatalog("starmind", count, epochMs);
  const planes: [number, number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (i === 0 || cat.meanMotion[i] !== cat.meanMotion[i - 1]) {
      planes.push([cat.meanMotion[i], cat.inclination[i], cat.raan[i]]);
    }
  }
  return planes;
}

describe("Starmind estimate", () => {
  it("fills the million-satellite scenario across all six nominal bands", () => {
    const count = 1_000_000;
    const cat = syntheticCatalog("starmind", count, epochMs);
    const bands = [
      { min: 550, max: 568, inc: 30, planes: 300, capacity: 99_900 },
      { min: 565, max: 585, inc: 97.7, planes: 20, capacity: 99_980 },
      { min: 686, max: 718, inc: 30, planes: 750, capacity: 249_750 },
      { min: 707, max: 744, inc: 97.2, planes: 44, capacity: 244_860 },
      { min: 946, max: 978, inc: 30, planes: 750, capacity: 249_750 },
      { min: 967, max: 1002, inc: 99.4, planes: 44, capacity: 253_880 },
    ];
    let start = 0;
    for (const band of bands) {
      const expected = count * band.capacity / 1_198_120;
      const radii = new Set<number>();
      const nodes = new Set<number>();
      let end = start;
      while (end < count && Math.abs(cat.inclination[end] / DEG - band.inc) < 1e-8) {
        const motion = cat.meanMotion[end];
        const { semiMajorAxisKm } = j2SecularRates(motion, 0, cat.inclination[end]);
        const altitude = semiMajorAxisKm - EARTH_RADIUS_KM;
        expect(altitude).toBeGreaterThan(band.min);
        expect(altitude).toBeLessThan(band.max);
        radii.add(semiMajorAxisKm);
        nodes.add(cat.raan[end] / DEG);
        do { end++; } while (end < count && cat.meanMotion[end] === motion && cat.inclination[end] === cat.inclination[end - 1]);
      }
      expect(Math.abs(end - start - expected)).toBeLessThan(1);
      expect(radii.size).toBe(band.planes);
      if (band.inc < 90) {
        expect(Math.min(...nodes)).toBeLessThan(12);
        expect(Math.max(...nodes)).toBeGreaterThan(348);
      } else {
        expect(nodes.size).toBe(2);
        const offsets = [...nodes].map((node) => wrapDeg(node - sunRightAscensionDeg(epochMs))).sort((a, b) => a - b);
        expect(offsets[0]).toBeCloseTo(-90);
        expect(offsets[1]).toBeCloseTo(90);
      }
      start = end;
    }
    expect(start).toBe(count);
    expect(cat.satnum[count - 1]).toBe(700_999_999);
  });

  it("uses the same orbital planes at every selectable satellite count", () => {
    const [small, medium, large] = SYNTHETIC_COUNTS.map(starmindPlaneElements);
    expect(small).toHaveLength(1908);
    expect(medium).toEqual(small);
    expect(large).toEqual(small);
  });

  it("keeps circular, evenly spaced planes and reproducible elements", () => {
    const count = 10_000;
    const cat = syntheticCatalog("starmind", count, epochMs);
    const again = syntheticCatalog("starmind", count, epochMs);
    expect(cat.meanAnomaly).toEqual(again.meanAnomaly);
    expect(cat.raan).toEqual(again.raan);
    expect(cat.eccentricity.every((ecc) => ecc === 0)).toBe(true);
    expect(cat.epochMs.every((epoch) => epoch === epochMs)).toBe(true);

    const firstPlane = cat.meanMotion.findIndex((motion) => motion !== cat.meanMotion[0]);
    expect(firstPlane).toBeGreaterThan(1);
    for (let i = 1; i < firstPlane; i++) {
      const separation = (cat.meanAnomaly[i] - cat.meanAnomaly[i - 1]) / DEG;
      expect(wrapDeg(separation)).toBeCloseTo(wrapDeg(360 / firstPlane));
    }
  });
});
