import * as THREE from "three";
import * as satellite from "satellite.js";
import { EARTH_RADIUS_EQUATOR_KM, EARTH_RADIUS_POLAR_KM } from "./orbitalPhysics";

/** Sim-time spacing of ground-track samples. */
const GROUND_TRACK_STEP_MS = 30_000;
/** Maximum number of ground-track samples kept in memory. */
const MAX_GROUND_TRACK_POINTS = 288_000; // 100 days at 30 s intervals
const INITIAL_GROUND_TRACK_CAPACITY = 4096;
/** Ground-track height above the surface, lifted slightly to avoid z-fighting. */
const GROUND_TRACK_HEIGHT_KM = EARTH_RADIUS_EQUATOR_KM * 0.001;

type SamplePosition = (date: Date) => satellite.EciVec3<number> | undefined;

/** Earth-fixed samples rotate together. Only the live tip moves between samples. */
export class GroundTrack {
  readonly line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x00ffff }));
  private positions = new Float32Array(INITIAL_GROUND_TRACK_CAPACITY * 3);
  private count = 0;
  private nextSampleMs = 0;
  private readonly sample: SamplePosition;

  constructor(scene: THREE.Scene, date: Date, sample: SamplePosition) {
    this.sample = sample;
    this.line.frustumCulled = false;
    this.bindBuffer();
    scene.add(this.line);
    this.restart(date);
  }

  restart(date: Date) {
    this.count = 0;
    this.nextSampleMs = date.getTime();
    this.update(date, satellite.gstime(date));
  }

  dispose() {
    this.line.removeFromParent();
    this.line.geometry.dispose();
    this.line.material.dispose();
  }

  private bindBuffer() {
    const attr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.line.geometry.setAttribute("position", attr);
  }

  private writeVertex(date: Date): boolean {
    const position = this.sample(date);
    if (!position) return false;
    const geo = satellite.eciToGeodetic(position, satellite.gstime(date));
    const ecf = satellite.geodeticToEcf({
      longitude: geo.longitude,
      latitude: geo.latitude,
      height: GROUND_TRACK_HEIGHT_KM,
    });
    const o = this.count * 3;
    this.positions[o] = ecf.x / EARTH_RADIUS_EQUATOR_KM;
    this.positions[o + 1] = ecf.z / EARTH_RADIUS_POLAR_KM;
    this.positions[o + 2] = -ecf.y / EARTH_RADIUS_EQUATOR_KM;
    return true;
  }

  /** Make room for at least `needed` vertices, growing or dropping the oldest half. */
  private ensureCapacity(needed: number) {
    const capacity = this.positions.length / 3;
    if (needed <= capacity) return;
    if (capacity < MAX_GROUND_TRACK_POINTS + 1) {
      const next = new Float32Array(Math.min(capacity * 2, MAX_GROUND_TRACK_POINTS + 1) * 3);
      next.set(this.positions);
      this.positions = next;
      this.line.geometry.dispose();
      this.line.geometry = new THREE.BufferGeometry();
      this.bindBuffer();
      return;
    }
    const drop = Math.floor(this.count / 2);
    this.positions.copyWithin(0, drop * 3, this.count * 3);
    this.count -= drop;
  }

  /**
   * Append any samples due since the last frame and move the live tip to the
   * exact current position, so the trail grows continuously rather than in
   * sample-sized steps.
   */
  update(date: Date, gmst: number) {
    const line = this.line;
    const nowMs = date.getTime();
    // Time moved backwards (seek/reverse): restart the trail from here.
    if (this.count > 0 && nowMs < this.nextSampleMs - GROUND_TRACK_STEP_MS) {
      this.count = 0;
      this.nextSampleMs = nowMs;
    }
    while (this.nextSampleMs <= nowMs) {
      this.ensureCapacity(this.count + 2);
      const sampleDate = new Date(this.nextSampleMs);
      if (this.writeVertex(sampleDate)) this.count += 1;
      this.nextSampleMs += GROUND_TRACK_STEP_MS;
    }
    this.ensureCapacity(this.count + 1);
    const hasTip = this.writeVertex(date);
    line.geometry.setDrawRange(0, this.count + (hasTip ? 1 : 0));
    line.geometry.getAttribute("position").needsUpdate = true;
    line.rotation.y = gmst;
  }
}
