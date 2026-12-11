import { describe, expect, it } from "bun:test";
import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from "three";
import { CameraViewport } from "../src/lib/cameraViewport";
import { SatelliteFollowCamera } from "../src/lib/satelliteFollowCamera";

describe("camera viewport", () => {
  it("fits the globe in portrait and preserves the projection while hidden", () => {
    const camera = new PerspectiveCamera(45);
    const view = new CameraViewport(camera, 400, 900);
    const distance = view.defaultPosition(new Vector3()).length();
    expect(distance * Math.sin(view.visibleHalfAngles().hHalf)).toBeCloseTo(1.15);
    const insets = { sheetInset: "300", tourInsetBottom: "120", tourInsetTop: "20", viewInsetLeft: "40" };
    for (let i = 0; i < 40; i++) view.update(insets);
    expect(camera.view?.offsetY).toBe(140);
    expect(camera.view?.offsetX).toBe(-20);
    const projection = camera.projectionMatrix.clone();
    view.resize(0, 0);
    expect(camera.projectionMatrix.equals(projection)).toBe(true);
    view.resize(1280, 760);
    for (let i = 0; i < 40; i++) view.update({});
    expect(camera.view?.enabled).toBe(false);
    expect(view.defaultPosition(new Vector3()).z).toBeCloseTo(1.15 / Math.sin(Math.PI / 8));
  });
});

describe("satellite camera", () => {
  it("retains the last heading across missing velocities and applies holder rotation", () => {
    const follow = new SatelliteFollowCamera();
    const camera = new PerspectiveCamera();
    const target = new Vector3();
    const position = new Vector3(0, 1.2, 0);
    const holder = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    follow.track(position, { x: 7, y: 0, z: 0 });
    follow.track(position, null);
    follow.reset("thirdPerson");
    for (let i = 0; i < 200; i++) follow.update("thirdPerson", camera, holder, target);
    expect(target.x).toBeCloseTo(0.19);
    expect(target.y).toBeCloseTo(1.2);
    const eye = camera.position.applyQuaternion(holder);
    expect(eye.x).toBeCloseTo(0.51 * Math.sin(MathUtils.degToRad(22)));
    expect(eye.y).toBeCloseTo(1.2 + 0.51 * Math.cos(MathUtils.degToRad(22)));
  });

  it("handles radial motion at a pole and limits zoom and tilt independently", () => {
    const follow = new SatelliteFollowCamera();
    follow.track(new Vector3(0, 1.2, 0), { x: 0, y: 0, z: 7 });
    follow.zoom("thirdPerson", -10000);
    follow.zoom("earthCenter", 10000);
    follow.tilt(10000);
    expect(follow.settings.thirdPersonDistance).toBe(0.12);
    expect(follow.settings.thirdPersonPitch).toBeCloseTo(MathUtils.degToRad(-70));
    expect(follow.settings.earthCenterDistance).toBe(1.8);
    const camera = new PerspectiveCamera();
    follow.update("earthCenter", camera, new Quaternion(), new Vector3());
    expect(camera.position.y).toBeCloseTo(3 * 0.14);
    expect(camera.quaternion.length()).toBeCloseTo(1);
  });
});
