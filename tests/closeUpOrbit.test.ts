import { expect, it } from "bun:test";
import { Color, Vector3, type InterleavedBufferAttribute } from "three";
import { CloseUpOrbit } from "../src/lib/closeUpOrbit";
import { EARTH_RADIUS_EQUATOR_KM } from "../src/lib/orbitalPhysics";

it("centres one revolution on the model even after a large time jump", () => {
  const origin = new Vector3(1, 0, 0);
  const times: number[] = [];
  const orbit = new CloseUpOrbit(90, new Color(), date => {
    times.push(date.getTime());
    return { x: EARTH_RADIUS_EQUATOR_KM + 0.00001, y: 0, z: 0 };
  });
  orbit.update(0, origin);
  const n = times.length;
  expect(times[0]).toBe(-2_700_000);
  expect(times.at(-1)).toBe(2_700_000);
  expect(times[n / 2]).toBeLessThan(1000);
  expect(times[n / 2]).toBe(-times[n / 2 - 1]);
  const geometry = orbit.line.geometry;
  const starts = geometry.getAttribute("instanceStart") as InterleavedBufferAttribute;
  expect(geometry.instanceCount).toBe(n);
  expect(starts.getX(n / 2)).toBe(0);
  expect(starts.getX(0)).toBeGreaterThan(0);
  orbit.update(0, origin);
  expect(times.length).toBe(n);
  orbit.update(864_000_000, origin);
  expect(times.length).toBe(n * 2);
  expect(times[n]).toBe(864_000_000 - 2_700_000);
  orbit.dispose();
});

it("breaks the line across missing positions and clears stale segments", () => {
  const orbit = new CloseUpOrbit(90, new Color(), date =>
    date.getTime() < 0 ? { x: 0, y: 1, z: 0 } : undefined);
  orbit.update(0, new Vector3());
  const geometry = orbit.line.geometry;
  expect(geometry.instanceCount).toBe(geometry.getAttribute("instanceStart").count / 2);
  orbit.update(86_400_000, new Vector3());
  expect(geometry.instanceCount).toBe(0);
  orbit.dispose();
});
