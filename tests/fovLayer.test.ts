import { expect, it } from "bun:test";
import { InstancedMesh, LineSegments, Scene, Vector3 } from "three";
import { FovLayer } from "../src/lib/fovLayer";
import { EARTH_RADIUS_EQUATOR_KM } from "../src/lib/orbitalPhysics";

const params = {
  fovConeColor: "#123456",
  fovConeHalfAngleDeg: 10,
  fovConeAlongTrackDeg: 0,
  fovConeCrossTrackDeg: 0,
  fovConeMinHeight: 0.02,
};

it("updates both cone meshes in place and releases shared geometry exactly once", () => {
  const scene = new Scene();
  const layer = new FovLayer(scene, params, 1);
  const [hits, misses] = scene.children;
  if (!(hits instanceof InstancedMesh && misses instanceof InstancedMesh)) throw new Error("missing cones");
  const initial = hits.geometry;
  let disposed = 0;
  initial.addEventListener("dispose", () => disposed++);
  layer.updateParams({ ...params, fovConeColor: "#ff0000" });
  expect(hits.material.color.getHex()).toBe(0xff0000);
  expect(misses.material.color.getHex()).toBe(0x9aa0a6);
  expect(hits.geometry).toBe(initial);
  layer.updateParams({ ...params, fovConeHalfAngleDeg: 20 });
  expect(disposed).toBe(1);
  expect(hits.geometry).toBe(misses.geometry);
  expect(hits.geometry).not.toBe(initial);
  hits.geometry.addEventListener("dispose", () => disposed++);
  layer.dispose();
  expect(disposed).toBe(2);
  expect(scene.children).toHaveLength(0);
});

it("rebases both cone types and clears dashed boresights when the next frame is empty", () => {
  const scene = new Scene();
  const layer = new FovLayer(scene, params, 1);
  const [hits, misses, lines] = scene.children;
  if (!(hits instanceof InstancedMesh && misses instanceof InstancedMesh && lines instanceof LineSegments)) {
    throw new Error("missing FOV objects");
  }
  const eci = { x: 0, y: 0, z: 1.1 * EARTH_RADIUS_EQUATOR_KM };
  const position = new Vector3(0, 1.1, 0);
  layer.beginFrame(position);
  layer.pushEarthPointing(eci, null, position);
  for (let i = 0; i < 2; i++) layer.pushAttitude({ w: 1, x: 0, y: 0, z: 0 }, eci, position);
  layer.finishFrame();
  expect(hits.count).toBe(1);
  expect(misses.count).toBe(1);
  expect(hits.instanceMatrix.array[13]).toBe(0);
  expect(lines.position.equals(position)).toBe(true);
  expect(lines.geometry.drawRange.count).toBe(2);
  expect(lines.geometry.getAttribute("position").getY(0)).toBe(0);
  expect(lines.geometry.getAttribute("position").getY(1)).toBeCloseTo(0.1);
  expect(lines.geometry.getAttribute("lineDistance").getX(1)).toBeCloseTo(0.1);
  layer.beginFrame(new Vector3());
  layer.finishFrame();
  expect(hits.count + misses.count).toBe(0);
  expect(lines.geometry.drawRange.count).toBe(0);
  layer.dispose();
});
