import { MathUtils, type PerspectiveCamera, type Vector3 } from "three";

export const DEFAULT_CAMERA_DISTANCE = 3;

function ease(from: number, to: number) {
  const next = from + (to - from) * 0.2;
  return Math.abs(to - next) < 0.5 ? to : next;
}

/** Shift the projection toward the centre of the area left visible by panels and tour captions. */
export class CameraViewport {
  private readonly camera: PerspectiveCamera;
  private width = 0;
  private height = 0;
  private left = 0;
  private top = 0;
  private bottom = 0;

  constructor(camera: PerspectiveCamera, width: number, height: number) {
    this.camera = camera;
    this.resize(width, height);
  }

  resize(width: number, height: number) {
    // Retain the last valid projection while a tab or pane has zero size.
    if (width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.apply();
  }

  update(ds: DOMStringMap) {
    const left = Number(ds.viewInsetLeft) || 0;
    const bottom = Math.max(Number(ds.sheetInset) || 0, Number(ds.tourInsetBottom) || 0);
    const top = Number(ds.tourInsetTop) || 0;
    if (
      Math.abs(left - this.left) < 0.5 &&
      Math.abs(bottom - this.bottom) < 0.5 &&
      Math.abs(top - this.top) < 0.5
    ) return;
    this.left = ease(this.left, left);
    this.bottom = ease(this.bottom, bottom);
    this.top = ease(this.top, top);
    this.apply();
  }

  private apply() {
    const { width, height, left, bottom, top } = this;
    if (!width || !height) return;
    if (left === 0 && bottom === 0 && top === 0) this.camera.clearViewOffset();
    else this.camera.setViewOffset(width, height, -left / 2, (bottom - top) / 2, width, height);
  }

  visibleHalfAngles() {
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    const tanV = Math.tan(MathUtils.degToRad(this.camera.fov / 2));
    const tanH = tanV * this.camera.aspect;
    const fracV = MathUtils.clamp((h - this.bottom - this.top) / h, 0.3, 1);
    const fracH = MathUtils.clamp((w - this.left) / w, 0.3, 1);
    return { vHalf: Math.atan(tanV * fracV), hHalf: Math.atan(tanH * fracH) };
  }

  /** Free-camera reset and saved views both fit the full globe, including in portrait. */
  defaultPosition(out: Vector3) {
    const vHalf = MathUtils.degToRad(this.camera.fov / 2);
    const hHalf = Math.atan(Math.tan(vHalf) * this.camera.aspect);
    const fitDistance = 1.15 / Math.sin(Math.min(vHalf, hHalf));
    return out.set(0, 0, Math.max(DEFAULT_CAMERA_DISTANCE, fitDistance));
  }
}
