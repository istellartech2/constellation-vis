import { DynamicDrawUsage, Vector3, type Color, type InterleavedBufferAttribute } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { toScene } from "./sceneCoordinates";
import type { Vec3 } from "./isl/geometry";

type PositionAt = (date: Date) => Vec3 | undefined;
const HALF_SEGMENTS = 128;

/** One revolution centred on the model. Quadratic spacing gives sub-second
 * steps next to a LEO satellite, with fixed work even after a time jump. */
export class CloseUpOrbit {
  readonly line: LineSegments2;
  private readonly offsets: number[];
  private readonly point = new Vector3();
  private readonly previous = new Vector3();
  private readonly positionAt: PositionAt;
  private lastMs = NaN;

  constructor(periodMinutes: number, color: Color, positionAt: PositionAt) {
    this.positionAt = positionAt;
    const halfMs = periodMinutes * 30_000;
    this.offsets = Array.from({ length: 2 * HALF_SEGMENTS + 1 }, (_, i) => {
      const u = (i - HALF_SEGMENTS) / HALF_SEGMENTS;
      return Math.round(u * Math.abs(u) * halfMs);
    });
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(new Float32Array(2 * HALF_SEGMENTS * 6));
    const starts = geometry.getAttribute("instanceStart") as InterleavedBufferAttribute;
    starts.data.setUsage(DynamicDrawUsage);
    this.line = new LineSegments2(geometry, new LineMaterial({ color, linewidth: 1.5, alphaToCoverage: true }));
    this.line.name = "CloseUpOrbit";
    this.line.frustumCulled = false;
  }

  update(nowMs: number, origin: Vector3) {
    if (nowMs === this.lastMs && this.line.position.equals(origin)) return;
    this.lastMs = nowMs;
    this.line.position.copy(origin);
    const geometry = this.line.geometry;
    const buffer = (geometry.getAttribute("instanceStart") as InterleavedBufferAttribute).data;
    let count = 0;
    let connected = false;
    for (const offset of this.offsets) {
      if (offset === 0) {
        this.point.set(0, 0, 0);
      } else {
        const p = this.positionAt(new Date(nowMs + offset));
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
          connected = false;
          continue;
        }
        // Subtract in double precision before writing to the GPU buffer.
        toScene(p.x, p.y, p.z, this.point).sub(origin);
      }
      if (connected) {
        this.previous.toArray(buffer.array, count * 6);
        this.point.toArray(buffer.array, count * 6 + 3);
        count++;
      }
      this.previous.copy(this.point);
      connected = true;
    }
    geometry.instanceCount = count;
    buffer.needsUpdate = true;
  }

  dispose() {
    this.line.removeFromParent();
    this.line.geometry.dispose();
    this.line.material.dispose();
  }
}
