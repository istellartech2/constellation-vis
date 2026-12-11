import * as THREE from "three";
import * as satellite from "satellite.js";
import type { GroundStation } from "./groundStations";
import type { MassStation } from "./massSatelliteLayer";
import { EARTH_RADIUS_EQUATOR_KM } from "./orbitalPhysics";
import { toScene } from "./sceneCoordinates";

const UP = new THREE.Vector3(0, 1, 0);
const HIDE_DISTANCE_SQ = (200 / EARTH_RADIUS_EQUATOR_KM) ** 2;

export interface GroundStationParams {
  groundStations: GroundStation[];
  showGroundStationCones: boolean;
  groundConeLength: number;
  groundConeColor: string;
  whiteBackground?: boolean;
}

function stationFrame(gs: GroundStation) {
  const observer = {
    longitude: satellite.degreesToRadians(gs.longitudeDeg),
    latitude: satellite.degreesToRadians(gs.latitudeDeg),
    height: gs.heightKm,
  };
  const lat = THREE.MathUtils.degToRad(gs.latitudeDeg);
  const lon = THREE.MathUtils.degToRad(gs.longitudeDeg);
  const elevation = THREE.MathUtils.degToRad(gs.minElevationDeg);
  const ecf = satellite.geodeticToEcf(observer);
  const upEcf = { x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) };
  const minEl = THREE.MathUtils.clamp(gs.minElevationDeg, 0, 89.9);
  return {
    observer, elevation, ecf, upEcf,
    coneSlope: Math.tan(THREE.MathUtils.degToRad(90 - minEl)),
    eci: { ...ecf },
    up: { ...upEcf },
    sinMinElevation: Math.sin(elevation),
  };
}

/** One fixed station list per scene. CPU look angles and GPU visibility use the same frame. */
export class GroundStationLayer {
  private readonly frames: ReturnType<typeof stationFrame>[];
  private readonly markerGeometry = new THREE.SphereGeometry(0.01, 8, 8);
  private readonly markerMaterial: THREE.MeshBasicMaterial;
  readonly markers: THREE.Mesh[];
  private readonly coneGeometry = new THREE.ConeGeometry(1, 1, 32, 1, true).translate(0, -0.5, 0);
  private readonly coneMaterial = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide,
  });
  private readonly cones: THREE.Mesh[];
  private readonly direction = new THREE.Vector3();
  private showCones = false;
  readonly links: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private positions = new Float32Array(64 * 6);
  private linkCount = 0;

  constructor(scene: THREE.Scene, params: GroundStationParams) {
    const color = params.whiteBackground ? 0x2563eb : 0xffffff;
    this.frames = params.groundStations.map(stationFrame);
    this.markerMaterial = new THREE.MeshBasicMaterial({ color });
    this.markers = this.frames.map(() => new THREE.Mesh(this.markerGeometry, this.markerMaterial));
    this.cones = this.frames.map(() => new THREE.Mesh(this.coneGeometry, this.coneMaterial));
    this.links = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color }));
    this.links.frustumCulled = false;
    this.bindLinks();
    this.updateParams(params);
    for (const cone of this.cones) scene.add(cone);
    for (const marker of this.markers) scene.add(marker);
    scene.add(this.links);
  }

  updateParams(params: GroundStationParams) {
    this.showCones = params.showGroundStationCones;
    this.coneMaterial.color.set(params.groundConeColor);
    const height = Math.max(params.groundConeLength, 0.01);
    this.cones.forEach((cone, i) => {
      const radius = height * this.frames[i].coneSlope;
      cone.scale.set(radius, height, radius);
      cone.visible = this.showCones;
    });
  }

  beginFrame(gmst: number): MassStation[] {
    this.linkCount = 0;
    const cos = Math.cos(gmst);
    const sin = Math.sin(gmst);
    for (let i = 0; i < this.frames.length; i++) {
      const { ecf, eci, upEcf, up } = this.frames[i];
      // Earth-fixed to inertial is a rotation around Z. Both Z components stay fixed.
      eci.x = ecf.x * cos - ecf.y * sin;
      eci.y = ecf.x * sin + ecf.y * cos;
      up.x = upEcf.x * cos - upEcf.y * sin;
      up.y = upEcf.x * sin + upEcf.y * cos;
      const marker = this.markers[i];
      marker.visible = true;
      toScene(eci.x, eci.y, eci.z, marker.position);
      if (!this.showCones) continue;
      const cone = this.cones[i];
      cone.visible = true;
      cone.position.copy(marker.position);
      this.direction.copy(marker.position).normalize().negate();
      if (this.direction.lengthSq() > 0) cone.quaternion.setFromUnitVectors(UP, this.direction);
    }
    return this.frames;
  }

  /** Hide nearby 64 km markers so they do not obstruct the ride camera at launch. */
  hideNear(cameraWorld: THREE.Vector3) {
    this.markers.forEach((marker, i) => {
      if (marker.position.distanceToSquared(cameraWorld) < HIDE_DISTANCE_SQ) {
        marker.visible = false;
        this.cones[i].visible = false;
      }
    });
  }

  pick(raycaster: THREE.Raycaster): number | null {
    const hit = raycaster.intersectObjects<THREE.Mesh>(this.markers, false).find(hit => hit.object.visible);
    return hit ? this.markers.indexOf(hit.object) : null;
  }

  linkVisibleStations(ecf: satellite.EcfVec3<number>, position: THREE.Vector3): boolean {
    const before = this.linkCount;
    for (let i = 0; i < this.frames.length; i++) {
      const { observer, elevation } = this.frames[i];
      if (satellite.ecfToLookAngles(observer, ecf).elevation > elevation) this.addLink(i, position);
    }
    return this.linkCount !== before;
  }

  private bindLinks() {
    const attr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.links.geometry.setAttribute("position", attr);
  }

  addLink(index: number, to: THREE.Vector3) {
    const offset = this.linkCount * 6;
    if (offset === this.positions.length) {
      const next = new Float32Array(this.positions.length * 2);
      next.set(this.positions);
      this.positions = next;
      this.links.geometry.dispose();
      this.bindLinks();
    }
    const from = this.markers[index].position;
    const origin = this.links.position;
    const a = this.positions;
    a[offset] = from.x - origin.x;
    a[offset + 1] = from.y - origin.y;
    a[offset + 2] = from.z - origin.z;
    a[offset + 3] = to.x - origin.x;
    a[offset + 4] = to.y - origin.y;
    a[offset + 5] = to.z - origin.z;
    this.linkCount++;
  }

  finishLinks() {
    this.links.geometry.setDrawRange(0, this.linkCount * 2);
    if (this.linkCount) this.links.geometry.getAttribute("position").needsUpdate = true;
  }

  dispose() {
    for (const marker of this.markers) marker.removeFromParent();
    for (const cone of this.cones) cone.removeFromParent();
    this.links.removeFromParent();
    this.links.geometry.dispose();
    this.links.material.dispose();
    this.markerGeometry.dispose();
    this.markerMaterial.dispose();
    this.coneGeometry.dispose();
    this.coneMaterial.dispose();
  }
}
