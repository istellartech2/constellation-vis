import { expect, it } from "bun:test";
import { gstime } from "satellite.js";
import { Scene } from "three";
import { GroundTrack } from "../src/lib/groundTrack";
import { IslLayer } from "../src/lib/islLayer";
import { createDefaultIslSettings, type IslEndpoint, type IslPathResult } from "../src/lib/isl/types";

it("retains Earth-fixed samples, skips propagation gaps and restarts without filling a seek", () => {
  const scene = new Scene();
  const track = new GroundTrack(scene, new Date(0), (date) =>
    date.getTime() === 60_000 ? undefined : { x: 7000, y: date.getTime() / 1000, z: -200 },
  );
  const { line } = track;
  const first = line.geometry.getAttribute("position").getX(0);
  track.update(new Date(100_000), 0.7);
  expect(line.geometry.drawRange.count).toBe(4);
  expect(line.rotation.y).toBe(0.7);
  track.update(new Date(130_000_000), 1);
  expect(line.geometry.drawRange.count).toBe(4334);
  expect(line.geometry.getAttribute("position").getX(0)).toBe(first);
  track.update(new Date(500), 0);
  expect(line.geometry.drawRange.count).toBe(2);
  track.restart(new Date(140_000_000));
  expect(line.geometry.drawRange.count).toBe(2);
  track.dispose();
  expect(scene.children).toHaveLength(0);
});

it("discards a pending route on seek, then renders the new worker result while paused", async () => {
  const scene = new Scene();
  const epoch = new Date("2026-01-01T00:00:00Z");
  const gmst = gstime(epoch);
  const station: IslEndpoint = {
    kind: "adhoc", name: "A", latitudeDeg: 0, longitudeDeg: 0, heightKm: 0, minElevationDeg: 10,
  };
  const settings = {
    ...createDefaultIslSettings(), enabled: true, endpointA: station, endpointB: { ...station, name: "B", longitudeDeg: 2 },
  };
  const result = Promise.withResolvers<IslPathResult>();
  const layer = new IslLayer(scene, {
    satellites: [{
      type: "elements",
      elements: {
        epoch, satnum: 12345, semiMajorAxisKm: 7000, eccentricity: 0, inclinationDeg: 0,
        raanDeg: 0, argPerigeeDeg: 0, meanAnomalyDeg: gmst * 180 / Math.PI,
      },
    }],
    islSettings: settings,
    islShellRanges: [],
    onIslResult: route => { if (route) result.resolve(route); },
    onIslError: error => { if (error) result.reject(new Error(error)); },
  }, () => ({ x: 7000, y: 0, z: 0 }));
  try {
    layer.update(new Date(epoch.getTime() - 60_000), gmst, 0);
    layer.seek();
    layer.update(epoch, gmst, 1);
    const route = await result.promise;
    expect(route.computedAtSimMs).toBe(epoch.getTime());
    expect(route.nodeSatIndices).toEqual([0]);
    expect(layer.lines.geometry.drawRange.count).toBe(4);
    expect(layer.lines.geometry.getAttribute("position").getX(1)).toBeCloseTo(7000 / 6378.137, 6);
    layer.seek();
    expect(layer.lines.visible).toBe(false);
  } finally {
    layer.dispose();
  }
  expect(scene.children).toHaveLength(0);
});
