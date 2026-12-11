import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as THREE from "three";
import { EarthLayer, type EarthLayerParams } from "../src/lib/earthLayer";
import * as loader from "../src/lib/earthTextureLoader";
import { EarthTextureSet } from "../src/lib/earthTextureSet";

afterEach(() => mock.restore());

function renderer() {
  return {
    domElement: new EventTarget(),
    capabilities: { maxTextureSize: 4096, getMaxAnisotropy: () => 1 },
    initTexture: mock(),
    getContext: () => ({ isContextLost: () => false, getError: () => 0, OUT_OF_MEMORY: 1285 }),
  } as unknown as THREE.WebGLRenderer;
}

it("keeps lazy overlays on the same globe through the 300/350 km detail transition", () => {
  spyOn(loader, "prefersReducedData").mockReturnValue(true);
  spyOn(loader, "loadEarthImage").mockImplementation(() => new Promise(() => {}));
  const params: EarthLayerParams = {
    earthTexture: "natural-earth", brightEarth: false, showClouds: false, showCountryBorders: false,
  };
  const earth = new EarthLayer(renderer(), params);
  const meshes = earth.group.children as THREE.Mesh[];
  const standard = meshes[0].geometry;
  const at = (km: number) => earth.updateRange(1 + km / 6378.137, true);
  at(299);
  const detailed = meshes[0].geometry;
  expect(detailed).not.toBe(standard);
  earth.updateParams({ ...params, showClouds: true, showCountryBorders: true });
  at(325);
  expect(meshes.every(mesh => mesh.geometry === detailed)).toBe(true);
  const clouds = meshes.find(mesh => mesh.scale.x === 1.008);
  expect(clouds?.visible).toBe(true);
  at(20);
  expect(clouds?.visible).toBe(false);
  at(351);
  expect(meshes.every(mesh => mesh.geometry === standard)).toBe(true);
  earth.dispose();
});

it("releases decoded pixels and keeps the placeholder on a failed GPU upload", async () => {
  const release = mock();
  spyOn(loader, "loadEarthImage").mockResolvedValue({ image: {} as ImageBitmap, flipY: false, release });
  const failure = Promise.withResolvers<void>();
  const warn = spyOn(console, "warn").mockImplementation(() => failure.resolve());
  const gpu = renderer();
  gpu.initTexture = () => { throw new Error("upload failed"); };
  const maps = new EarthTextureSet(gpu);
  const apply = mock();
  const placeholder = maps.load("day", apply);
  await failure.promise;
  expect(release).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
  const freed = mock();
  placeholder.addEventListener("dispose", freed);
  maps.dispose();
  expect(freed).toHaveBeenCalledTimes(1);
});
