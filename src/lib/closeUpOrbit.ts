import { CubicBezierCurve3, DynamicDrawUsage, Vector3, type Color, type InterleavedBufferAttribute } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { toScene } from "./sceneCoordinates";
import type { Vec3 } from "./isl/geometry";

type StateAt = (date: Date) => { position: Vec3; velocity: Vec3 | null } | null;
const MAX_TURN = 0.12 * Math.PI / 180;
const MAX_PIECES = 32;
const HALF_SEGMENTS = 128;

/** At metre-scale camera distances a whole orbit projects to a sharp cusp
 * along the flight direction. Fade into the distance before that vanishing
 * point. The rebased model is at local zero, so the view matrix supplies its
 * range even during paused zooms. gl_FragCoord.w is reciprocal view depth. */
function orbitMaterial(color: Color) {
  const material = new LineMaterial({ color, linewidth: 1.5, transparent: true, depthWrite: false });
  const vertex = "float aspect = resolution.x / resolution.y;";
  const fragment = "#include <premultiplied_alpha_fragment>";
  if (!material.vertexShader.includes(vertex) || !material.fragmentShader.includes(fragment)) return material;
  const range = "varying float vModelRange;\n";
  material.vertexShader = range + material.vertexShader.replace(vertex, `
    vModelRange = length(modelViewMatrix[3].xyz);
    ${vertex}`);
  material.fragmentShader = range + material.fragmentShader.replace(fragment, `
    float relativeDepth = vModelRange * gl_FragCoord.w;
    gl_FragColor.a *= smoothstep(1.0 / 120.0, 1.0 / 12.0, relativeDepth);
    ${fragment}`);
  return material;
}

/** One revolution centred on the model. Quadratic spacing gives sub-second
 * steps next to a LEO satellite, with fixed work even after a time jump. */
export class CloseUpOrbit {
  readonly line: LineSegments2;
  private readonly offsets: number[];
  private readonly point = new Vector3();
  private readonly curve = new CubicBezierCurve3();
  private readonly startVelocity = new Vector3();
  private readonly endVelocity = new Vector3();
  private readonly stateAt: StateAt;
  private lastMs = NaN;

  constructor(periodMinutes: number, color: Color, stateAt: StateAt) {
    this.stateAt = stateAt;
    const halfMs = periodMinutes * 30_000;
    this.offsets = Array.from({ length: 2 * HALF_SEGMENTS + 1 }, (_, i) => {
      const u = (i - HALF_SEGMENTS) / HALF_SEGMENTS;
      return Math.round(u * Math.abs(u) * halfMs);
    });
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(new Float32Array(2 * HALF_SEGMENTS * MAX_PIECES * 6));
    const starts = geometry.getAttribute("instanceStart") as InterleavedBufferAttribute;
    starts.data.setUsage(DynamicDrawUsage);
    this.line = new LineSegments2(geometry, orbitMaterial(color));
    this.line.name = "CloseUpOrbit";
    this.line.frustumCulled = false;
  }

  update(nowMs: number, origin: Vector3, modelVelocity: Vector3) {
    if (nowMs === this.lastMs && this.line.position.equals(origin)) return;
    this.lastMs = nowMs;
    this.line.position.copy(origin);
    const geometry = this.line.geometry;
    const buffer = (geometry.getAttribute("instanceStart") as InterleavedBufferAttribute).data;
    let count = 0;
    const { curve, startVelocity, endVelocity, point } = this;
    let previousOffset: number | undefined;
    for (const offset of this.offsets) {
      if (offset === 0) {
        curve.v3.set(0, 0, 0);
        endVelocity.copy(modelVelocity);
      } else {
        const state = this.stateAt(new Date(nowMs + offset));
        const p = state?.position;
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
          previousOffset = undefined;
          continue;
        }
        // Subtract in double precision before writing to the GPU buffer.
        toScene(p.x, p.y, p.z, curve.v3).sub(origin);
        const v = state?.velocity;
        if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
          toScene(v.x, v.y, v.z, endVelocity);
        } else {
          endVelocity.set(0, 0, 0);
        }
      }
      if (previousOffset !== undefined) {
        // Cubic Hermite in Bézier form. The shared endpoint velocity makes
        // adjacent arcs tangent, including the two meeting at the model.
        const third = (offset - previousOffset) / 3000;
        curve.v1.copy(curve.v0).addScaledVector(startVelocity, third);
        curve.v2.copy(curve.v3).addScaledVector(endVelocity, -third);
        const turn = startVelocity.angleTo(endVelocity);
        const pieces = startVelocity.lengthSq() && endVelocity.lengthSq()
          ? Math.min(MAX_PIECES, Math.max(8, Math.ceil(turn / MAX_TURN)))
          : 1;
        point.copy(curve.v0);
        for (let i = 1; i <= pieces; i++) {
          point.toArray(buffer.array, count * 6);
          curve.getPoint(i / pieces, point).toArray(buffer.array, count * 6 + 3);
          count++;
        }
      }
      curve.v0.copy(curve.v3);
      startVelocity.copy(endVelocity);
      previousOffset = offset;
    }
    buffer.clearUpdateRanges();
    if (count > 0) buffer.addUpdateRange(0, count * 6);
    geometry.instanceCount = count;
    buffer.needsUpdate = true;
  }

  dispose() {
    this.line.removeFromParent();
    this.line.geometry.dispose();
    this.line.material.dispose();
  }
}
