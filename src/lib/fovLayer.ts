import * as THREE from "three";
import { EARTH_RADIUS_EQUATOR_KM } from "./orbitalPhysics";
import { sensorBoresightEci } from "./attitude/satelliteAttitude";
import type { AttitudeQuaternion } from "./attitude/types";
import type { Vec3 } from "./isl/geometry";
import {
  boresightPointsAtEarth,
  computeConeHeightForBoresight,
  computeFovConeQuaternion,
  computeTiltedConeHeight,
} from "./orbitalCoordinates";

const FOV_CONE_SEGMENTS = 32;
const DOWN_AXIS = new THREE.Vector3(0, -1, 0);
/** FOV cones whose boresight misses the Earth: grey, fainter. */
const FOV_CONE_MISS_COLOR = 0x9aa0a6;
const FOV_CONE_OPACITY = 0.16;
const FOV_CONE_MISS_OPACITY = 0.08;
/**
 * Dashed boresight drawn along each grey cone (same length as the cone), so a
 * sensor that does not look at the Earth reads as "pointing elsewhere" even
 * on the black sky where the faint grey cone almost disappears. Dash and gap
 * in Earth radii (~45 km / ~30 km).
 */
const FOV_MISS_BORESIGHT_OPACITY = 0.75;
const FOV_MISS_BORESIGHT_DASH = 0.007;
const FOV_MISS_BORESIGHT_GAP = 0.0047;

interface FovParams {
  fovConeColor: string;
  fovConeHalfAngleDeg: number;
  fovConeAlongTrackDeg: number;
  fovConeCrossTrackDeg: number;
  fovConeMinHeight: number;
}

function coneGeometry(angle: number) {
  const rad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(angle, 1, 89.9));
  return new THREE.ConeGeometry(Math.tan(rad), 1, FOV_CONE_SEGMENTS, 1, true).translate(0, -0.5, 0);
}

function cones(geometry: THREE.ConeGeometry, capacity: number, color: THREE.ColorRepresentation, opacity: number) {
  const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, capacity));
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  return mesh;
}

/** Instanced sensor fields of view. All coordinates are relative to the frame origin. */
export class FovLayer {
  private params: FovParams;
  private readonly hits: ReturnType<typeof cones>;
  private readonly misses: ReturnType<typeof cones>;
  private readonly lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>;
  private readonly positions: THREE.BufferAttribute;
  private readonly distances: THREE.BufferAttribute;
  private sinHalfAngle = 0;
  private cosHalfAngle = 0;
  private readonly originScratch = new THREE.Vector3();
  private readonly coneMatrix = new THREE.Matrix4();
  private readonly coneQuaternion = new THREE.Quaternion();
  private readonly coneScale = new THREE.Vector3();
  private readonly coneDirection = new THREE.Vector3();
  private readonly boresightScratch = { x: 0, y: 0, z: 0 };

  constructor(scene: THREE.Scene, params: FovParams, capacity: number) {
    this.params = params;
    const geometry = coneGeometry(params.fovConeHalfAngleDeg);
    this.hits = cones(geometry, capacity, params.fovConeColor, FOV_CONE_OPACITY);
    this.misses = cones(geometry, capacity, FOV_CONE_MISS_COLOR, FOV_CONE_MISS_OPACITY);
    this.setAngle(params.fovConeHalfAngleDeg);

    const n = this.misses.instanceMatrix.count;
    this.positions = new THREE.BufferAttribute(new Float32Array(n * 6), 3).setUsage(THREE.DynamicDrawUsage);
    this.distances = new THREE.BufferAttribute(new Float32Array(n * 2), 1).setUsage(THREE.DynamicDrawUsage);
    const segments = new THREE.BufferGeometry();
    segments.setAttribute("position", this.positions);
    segments.setAttribute("lineDistance", this.distances);
    segments.setDrawRange(0, 0);
    const material = new THREE.LineDashedMaterial({
      color: FOV_CONE_MISS_COLOR,
      transparent: true,
      opacity: FOV_MISS_BORESIGHT_OPACITY,
      depthWrite: false,
      dashSize: FOV_MISS_BORESIGHT_DASH,
      gapSize: FOV_MISS_BORESIGHT_GAP,
    });
    this.lines = new THREE.LineSegments(segments, material);
    this.lines.frustumCulled = false;
    scene.add(this.hits, this.misses, this.lines);
  }

  private setAngle(angle: number) {
    // Preserve the tighter numerical limits used by the nadir intersection.
    const rad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(angle, 0.1, 89.5));
    this.sinHalfAngle = Math.sin(rad);
    this.cosHalfAngle = Math.cos(rad);
  }

  updateParams(next: FovParams) {
    this.hits.material.color.set(next.fovConeColor);
    if (this.params.fovConeHalfAngleDeg !== next.fovConeHalfAngleDeg) {
      this.hits.geometry.dispose();
      this.hits.geometry = this.misses.geometry = coneGeometry(next.fovConeHalfAngleDeg);
      this.setAngle(next.fovConeHalfAngleDeg);
    }
    this.params = next;
  }

  beginFrame(origin: THREE.Vector3) {
    this.hits.count = this.misses.count = 0;
    this.hits.position.copy(origin);
    this.misses.position.copy(origin);
    this.lines.position.copy(origin);
  }

  finishFrame() {
    if (this.hits.count) this.hits.instanceMatrix.needsUpdate = true;
    this.lines.geometry.setDrawRange(0, this.misses.count * 2);
    if (this.misses.count) {
      this.misses.instanceMatrix.needsUpdate = true;
      this.positions.needsUpdate = this.distances.needsUpdate = true;
    }
  }

  /** Earth-pointing mode skips cones whose edge does not intersect the globe. */
  pushEarthPointing(positionEci: Vec3, velocityEci: Vec3 | null, satPosition: THREE.Vector3) {
    const { sinHalfAngle, cosHalfAngle } = this;
    if (this.hits.count >= this.hits.instanceMatrix.count) return;
    const hasTilt = this.params.fovConeAlongTrackDeg !== 0 || this.params.fovConeCrossTrackDeg !== 0;
    let coneHeightKm: number | null = null;
    if (hasTilt && velocityEci) {
      // Use ray-sphere intersection for tilted cones
      coneHeightKm = computeTiltedConeHeight(
        positionEci,
        velocityEci,
        this.params.fovConeAlongTrackDeg,
        this.params.fovConeCrossTrackDeg,
        this.params.fovConeHalfAngleDeg,
        EARTH_RADIUS_EQUATOR_KM,
      );
    } else {
      // Use nadir-based calculation for non-tilted cones
      const { x, y, z } = positionEci;
      const rSat = Math.sqrt(x * x + y * y + z * z);
      const sinTerm = rSat * sinHalfAngle;
      const underRoot = (EARTH_RADIUS_EQUATOR_KM * EARTH_RADIUS_EQUATOR_KM) - (sinTerm * sinTerm);
      if (underRoot > 0 && sinHalfAngle > 0) {
        const slantLengthKm = rSat * cosHalfAngle - Math.sqrt(underRoot);
        if (slantLengthKm > 0) coneHeightKm = slantLengthKm * cosHalfAngle;
      }
    }
    if (coneHeightKm === null || coneHeightKm <= 0) return;

    // Use the LVLH frame when velocity is available, else point at nadir.
    const fovQuat = velocityEci
      ? computeFovConeQuaternion(
        positionEci,
        velocityEci,
        this.params.fovConeAlongTrackDeg,
        this.params.fovConeCrossTrackDeg,
      )
      : null;
    if (fovQuat) {
      this.coneQuaternion.copy(fovQuat);
    } else {
      this.coneDirection.copy(satPosition).normalize().negate();
      if (this.coneDirection.lengthSq() === 0) return;
      this.coneQuaternion.setFromUnitVectors(DOWN_AXIS, this.coneDirection);
    }
    this.append(this.hits, satPosition, coneHeightKm);
  }

  /** Other attitudes show a faint cone and dashed axis when pointing into space. */
  pushAttitude(q: AttitudeQuaternion, positionEci: Vec3, satPosition: THREE.Vector3) {
    const dir = sensorBoresightEci(q, this.params.fovConeAlongTrackDeg, this.params.fovConeCrossTrackDeg, this.boresightScratch);
    const hits = boresightPointsAtEarth(positionEci, dir, EARTH_RADIUS_EQUATOR_KM);
    const mesh = hits ? this.hits : this.misses;
    if (mesh.count >= mesh.instanceMatrix.count) return;
    let heightKm = computeConeHeightForBoresight(positionEci, dir, this.params.fovConeHalfAngleDeg, EARTH_RADIUS_EQUATOR_KM);
    if (heightKm === null || heightKm <= 0) {
      if (hits) return;
      const r = Math.hypot(positionEci.x, positionEci.y, positionEci.z);
      heightKm = Math.max(r - EARTH_RADIUS_EQUATOR_KM, 0);
    }
    this.coneDirection.set(dir.x, dir.z, -dir.y);
    if (this.coneDirection.lengthSq() === 0) return;
    this.coneQuaternion.setFromUnitVectors(DOWN_AXIS, this.coneDirection.normalize());
    this.append(mesh, satPosition, heightKm);
  }

  private append(mesh: ReturnType<typeof cones>, position: THREE.Vector3, heightKm: number) {
    const height = Math.max(heightKm / EARTH_RADIUS_EQUATOR_KM, this.params.fovConeMinHeight, 0.001);
    const local = this.originScratch.copy(position).sub(mesh.position);
    this.coneMatrix.compose(local, this.coneQuaternion, this.coneScale.setScalar(height));
    const index = mesh.count++;
    mesh.setMatrixAt(index, this.coneMatrix);
    if (mesh === this.hits) return;

    const d = this.coneDirection;
    const start = index * 2;
    this.positions.setXYZ(start, local.x, local.y, local.z);
    this.positions.setXYZ(start + 1, local.x + d.x * height, local.y + d.y * height, local.z + d.z * height);
    this.distances.setX(start, 0);
    this.distances.setX(start + 1, height);
  }

  dispose() {
    this.hits.geometry.dispose();
    for (const mesh of [this.hits, this.misses]) {
      mesh.removeFromParent();
      mesh.material.dispose();
      mesh.dispose();
    }
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
  }
}
