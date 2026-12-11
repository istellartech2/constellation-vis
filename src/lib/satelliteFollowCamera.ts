import * as THREE from "three";
import { EARTH_RADIUS_EQUATOR_KM } from "./orbitalPhysics";
import type { CameraSnapshot } from "./viewState";

type FollowSettings = Pick<CameraSnapshot, "earthCenterDistance" | "thirdPersonDistance" | "thirdPersonPitch">;

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const FOLLOW_MIN_DISTANCE = 0.12;
const FOLLOW_MAX_DISTANCE = 1.8;
const THIRDPERSON_DEFAULT_PITCH = THREE.MathUtils.degToRad(22);
const THIRDPERSON_MIN_PITCH = THREE.MathUtils.degToRad(-70);
const THIRDPERSON_MAX_PITCH = THREE.MathUtils.degToRad(82);
const FOLLOW_LERP_ALPHA = 0.14;

function clampDistance(value: number) {
  return THREE.MathUtils.clamp(value, FOLLOW_MIN_DISTANCE, FOLLOW_MAX_DISTANCE);
}

/** Satellite framing outside the close-up ride, in scene coordinates. */
export class SatelliteFollowCamera {
  readonly settings: FollowSettings = {
    earthCenterDistance: 0.45,
    thirdPersonDistance: 0.4,
    thirdPersonPitch: THIRDPERSON_DEFAULT_PITCH,
  };
  private readonly position = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private selected = false;
  private moving = false;
  private readonly basis = new THREE.Vector3(0, 0, 1);
  private readonly eye = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly radial = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly rotation = new THREE.Quaternion();
  private readonly inverseHolder = new THREE.Quaternion();

  restore(snapshot: CameraSnapshot) {
    const { earthCenterDistance, thirdPersonDistance, thirdPersonPitch } = snapshot;
    this.settings.earthCenterDistance = earthCenterDistance;
    this.settings.thirdPersonDistance = thirdPersonDistance;
    this.settings.thirdPersonPitch = thirdPersonPitch;
  }

  zoom(mode: "earthCenter" | "thirdPerson", delta: number) {
    const key = mode === "earthCenter" ? "earthCenterDistance" : "thirdPersonDistance";
    this.settings[key] = clampDistance(this.settings[key] * Math.exp(delta * 0.0012));
  }

  tilt(dy: number) {
    this.settings.thirdPersonPitch = THREE.MathUtils.clamp(
      this.settings.thirdPersonPitch - dy * 0.0065, THIRDPERSON_MIN_PITCH, THIRDPERSON_MAX_PITCH,
    );
  }

  reset(mode: "earthCenter" | "thirdPerson") {
    if (!this.selected) return;
    const altitude = Math.max(this.position.length() - 1, 0);
    if (mode === "earthCenter") {
      this.settings.earthCenterDistance = clampDistance(0.32 + altitude * 0.9);
    } else {
      this.settings.thirdPersonDistance = clampDistance(0.24 + altitude * 1.35);
      this.settings.thirdPersonPitch = THIRDPERSON_DEFAULT_PITCH;
    }
  }

  clear() {
    this.selected = false;
  }

  track(position: THREE.Vector3, velocity: THREE.Vector3Like | null) {
    this.position.copy(position);
    this.selected = true;
    this.moving = false;
    if (!velocity) return;
    this.velocity.set(velocity.x, velocity.z, -velocity.y).multiplyScalar(1 / EARTH_RADIUS_EQUATOR_KM);
    this.moving = this.velocity.lengthSq() > 1e-8;
    if (this.moving) this.basis.copy(this.velocity).normalize();
  }

  update(mode: "earthCenter" | "thirdPerson", camera: THREE.Camera, holder: THREE.Quaternion, target: THREE.Vector3) {
    if (mode === "earthCenter") this.earthCenter();
    else this.thirdPerson();

    this.inverseHolder.copy(holder).invert();
    this.matrix.lookAt(this.eye, this.target, this.up);
    this.rotation.setFromRotationMatrix(this.matrix);
    camera.position.lerp(this.eye.applyQuaternion(this.inverseHolder), FOLLOW_LERP_ALPHA);
    target.lerp(this.target, FOLLOW_LERP_ALPHA);
    camera.quaternion.slerp(this.inverseHolder.multiply(this.rotation), FOLLOW_LERP_ALPHA);
  }

  private earthCenter() {
    const towardEarth = this.forward.copy(this.position).normalize().negate();
    this.target.copy(this.position);
    this.eye.copy(this.position).addScaledVector(towardEarth, -this.settings.earthCenterDistance);
    const right = this.radial.copy(this.basis);
    right.addScaledVector(towardEarth, -right.dot(towardEarth));
    if (right.lengthSq() < 1e-8) {
      right.copy(UP_AXIS).addScaledVector(towardEarth, -UP_AXIS.dot(towardEarth));
    }
    if (right.lengthSq() < 1e-8) {
      right.set(1, 0, 0);
    }
    right.normalize();
    this.up.copy(right).cross(towardEarth).normalize();
  }

  private thirdPerson() {
    const forward = this.forward.copy(this.moving ? this.velocity : this.basis).normalize();
    const radial = this.radial.copy(this.position).normalize();
    const altitude = Math.max(this.position.length() - 1, 0);
    const lookAhead = THREE.MathUtils.clamp(0.08 + altitude * 0.55, 0.08, 0.4);
    const pitchCos = Math.cos(this.settings.thirdPersonPitch);
    const pitchSin = Math.sin(this.settings.thirdPersonPitch);
    const offsetDirection = this.offset
      .copy(forward)
      .multiplyScalar(-pitchCos)
      .addScaledVector(radial, pitchSin)
      .normalize();

    // The saved pitch defines the plane of the chase view. Preserve the legacy
    // framing: the projected up vector also sets the camera displacement.
    const earthDown = this.up.copy(radial).negate().addScaledVector(offsetDirection, radial.dot(offsetDirection));
    if (earthDown.lengthSq() < 1e-8) earthDown.copy(radial).negate();
    this.up.normalize().negate();
    if (this.up.lengthSq() < 1e-8) this.up.copy(radial);
    this.up.normalize();
    this.target.copy(this.position).addScaledVector(forward, lookAhead);
    this.eye.copy(this.position).addScaledVector(this.up, this.settings.thirdPersonDistance);
  }
}
