import { expect, it } from "bun:test";
import { Color, Vector3, type InterleavedBufferAttribute } from "three";
import { CloseUpOrbit } from "../src/lib/closeUpOrbit";
import { EARTH_RADIUS_EQUATOR_KM } from "../src/lib/orbitalPhysics";

it("centres one revolution on the model even after a large time jump", () => {
  const origin = new Vector3(1, 0, 0);
  const times: number[] = [];
  const orbit = new CloseUpOrbit(90, new Color(), date => {
    times.push(date.getTime());
    return { position: { x: EARTH_RADIUS_EQUATOR_KM + 0.00001, y: 0, z: 0 }, velocity: null };
  });
  // A Three.js shader change must not silently disable the perspective fade.
  expect(orbit.line.material.vertexShader).toContain("vModelRange = length");
  expect(orbit.line.material.fragmentShader).toContain("vModelRange * gl_FragCoord.w");
  orbit.update(0, origin, new Vector3());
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
  orbit.update(0, origin, new Vector3());
  expect(times.length).toBe(n);
  orbit.update(864_000_000, origin, new Vector3());
  expect(times.length).toBe(n * 2);
  expect(times[n]).toBe(864_000_000 - 2_700_000);
  orbit.dispose();
});

it("breaks the line across missing positions and clears stale segments", () => {
  const orbit = new CloseUpOrbit(90, new Color(), date =>
    date.getTime() < 0 ? { position: { x: 0, y: 1, z: 0 }, velocity: null } : null);
  orbit.update(0, new Vector3(), new Vector3());
  const geometry = orbit.line.geometry;
  expect(geometry.instanceCount).toBe(128);
  orbit.update(86_400_000, new Vector3(), new Vector3());
  expect(geometry.instanceCount).toBe(0);
  orbit.dispose();
});

it("follows a circular orbit between propagation knots without more propagations", () => {
  const radius = 7000;
  const speed = 2 * Math.PI / 5400;
  let calls = 0;
  const orbit = new CloseUpOrbit(90, new Color(), date => {
    calls++;
    const angle = date.getTime() * speed / 1000;
    const x = radius * Math.cos(angle);
    const y = radius * Math.sin(angle);
    return { position: { x, y, z: 0 }, velocity: { x: -y * speed, y: x * speed, z: 0 } };
  });
  const r = radius / EARTH_RADIUS_EQUATOR_KM;
  orbit.update(0, new Vector3(r, 0, 0), new Vector3(0, 0, -r * speed));
  const geometry = orbit.line.geometry;
  const starts = geometry.getAttribute("instanceStart");
  const ends = geometry.getAttribute("instanceEnd");
  let maxErrorKm = 0;
  let throughModel = false;
  for (let i = 0; i < geometry.instanceCount; i++) {
    if (starts.getX(i) === 0 && starts.getZ(i) === 0) throughModel = true;
    const x = r + (starts.getX(i) + ends.getX(i)) / 2;
    const z = (starts.getZ(i) + ends.getZ(i)) / 2;
    maxErrorKm = Math.max(maxErrorKm, Math.abs(Math.hypot(x, z) * EARTH_RADIUS_EQUATOR_KM - radius));
  }
  expect(throughModel).toBe(true);
  expect(calls).toBe(256);
  // The previous outermost straight chord cut over 2 km inside the circle.
  expect(maxErrorKm).toBeLessThan(0.006);
  orbit.dispose();
});
