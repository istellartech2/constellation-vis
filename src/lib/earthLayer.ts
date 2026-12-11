import * as THREE from "three";
import { EARTH_RADIUS_EQUATOR_KM } from "./orbitalPhysics";
import { EARTH_FLATTENING } from "./astronomy";
import { EarthMaterials, NIGHT_LIFT } from "./earthMaterials";
import { EarthTextureSet } from "./earthTextureSet";
import { hasLostEarthContext, isMemoryConstrainedDevice, prefersReducedData } from "./earthTextureLoader";
import {
  DARK_MONOCHROME_EARTH_MODE,
  PAPER_ATLAS_EARTH_MODE,
  earthTextureBudget,
  isLayeredEarthMode,
  resolveLayeredEarthAssets,
  type EarthTextureMode,
} from "./earthTextures";
import { LaunchSiteImageryLayer, type LaunchSiteImageryCredit } from "./launchSiteImagery";

const UP_AXIS = new THREE.Vector3(0, 1, 0);
/** Cloud shell radius, hidden while the follow camera is below it. */
const CLOUD_SHELL_SCALE = 1.008;
/** Thin shells drawn on the globe (borders 1.0005, night lights 1.001); depth-biased while following. */
const SURFACE_SHELL_MAX_SCALE = 1.002;
/**
 * Globe sphere segments (width × height) while riding close to the ground.
 * The standard 128 × 128 sphere's facets sag up to ~1.9 km below the true
 * surface (chord sag R(1 − cos(π/128)) along a parallel), so a vehicle on
 * the pad appears to hover. 512 × 256 (equal angular spacing in both
 * directions) cuts that to ~0.12 km; 384 × 192 (~0.21 km) on memory-
 * constrained devices.
 */
const EARTH_DETAIL_SEGMENTS: readonly [number, number] = [512, 256];
const EARTH_DETAIL_SEGMENTS_CONSTRAINED: readonly [number, number] = [384, 192];
/** Swap to the detailed globe below this camera altitude while riding (Earth radii), back above the second (hysteresis). */
const EARTH_DETAIL_ENTER_ALTITUDE = 300 / EARTH_RADIUS_EQUATOR_KM;
const EARTH_DETAIL_EXIT_ALTITUDE = 350 / EARTH_RADIUS_EQUATOR_KM;

export interface EarthLayerParams {
  earthTexture: EarthTextureMode;
  showCountryBorders: boolean;
  /** Decorative procedural clouds; only image-based globes draw them. */
  showClouds: boolean;
  /** Show bright earth (uniform lighting) */
  brightEarth: boolean;
  /** Use a white background instead of the default dark space background */
  whiteBackground?: boolean;
  /**
   * Fired with the imagery credit when a launch-site imagery patch is first
   * drawn, and with null when none is drawn any more (also on dispose).
   */
  onLaunchSiteImageryCredit?: (credit: LaunchSiteImageryCredit | null) => void;
}

export class EarthLayer {
  readonly group = new THREE.Group();
  private readonly standard = new THREE.SphereGeometry(1, 128, 128);
  private detailed: THREE.SphereGeometry | null = null;
  private readonly meshes: THREE.Mesh<THREE.SphereGeometry, THREE.Material>[] = [];
  private readonly textures: EarthTextureSet;
  private readonly materials: EarthMaterials;
  private readonly imagery: LaunchSiteImageryLayer | null;
  private readonly localCamera = new THREE.Vector3();
  private readonly setBorders: (visible: boolean) => void;
  private readonly setClouds: (visible: boolean) => void;
  private biased = false;
  private params: EarthLayerParams;

  constructor(renderer: THREE.WebGLRenderer, params: EarthLayerParams) {
    this.params = params;
    this.group.scale.set(1, EARTH_FLATTENING, 1);
    this.textures = new EarthTextureSet(renderer);
    this.materials = new EarthMaterials(this.textures, params.brightEarth);
    const { materials } = this;
    const size = earthTextureBudget(renderer.capabilities.maxTextureSize, isMemoryConstrainedDevice() || hasLostEarthContext());
    const { earthTexture: mode, whiteBackground } = params;
    const dark = mode === DARK_MONOCHROME_EARTH_MODE;
    const assets = isLayeredEarthMode(mode) ? resolveLayeredEarthAssets(mode, size) : null;
    if (assets) {
      this.add(materials.surface(assets));
      this.add(materials.nightLights(assets), 1.001);
      this.setBorders = this.overlay(() => materials.borders(!!whiteBackground), 1.0005);
      this.setClouds = this.overlay(() => materials.clouds(assets), CLOUD_SHELL_SCALE);
    } else {
      const surface = materials.monochrome(mode === PAPER_ATLAS_EARTH_MODE, size);
      this.add(surface);
      this.setBorders = visible => { surface.uniforms.showBorders.value = visible; };
      this.setClouds = () => {};
    }
    if (assets || dark) {
      for (const { material, scale } of materials.atmosphere(dark)) this.add(material, scale);
    }
    // Only the base maps gate the splash. Optional overlays start on first use.
    void this.textures.start();
    this.updateParams(params);
    this.imagery = assets && !prefersReducedData() ? new LaunchSiteImageryLayer({
      brightEarth: params.brightEarth,
      nightLift: NIGHT_LIFT * assets.lighting.night,
      anisotropy: Math.min(renderer.capabilities.getMaxAnisotropy(), 8),
      halfResolution: isMemoryConstrainedDevice() || hasLostEarthContext(),
      initTexture: texture => renderer.initTexture(texture),
      onCreditChange: credit => this.params.onLaunchSiteImageryCredit?.(credit),
    }) : null;
    if (this.imagery) {
      this.group.add(this.imagery.group);
      renderer.domElement.addEventListener("webglcontextlost", this.releaseImagery);
      this.canvas = renderer.domElement;
    }
  }

  private readonly canvas?: HTMLCanvasElement;
  private releaseImagery = () => this.imagery?.releaseAll();

  get ready() {
    return this.textures.ready;
  }

  private add(material: THREE.Material, scale = 1) {
    const mesh = new THREE.Mesh(this.detailed ?? this.standard, material);
    mesh.scale.setScalar(scale);
    this.meshes.push(mesh);
    this.group.add(mesh);
    return mesh;
  }

  private overlay(create: () => THREE.Material, scale: number) {
    let mesh: THREE.Mesh | undefined;
    return (visible: boolean) => {
      if (visible && !mesh) mesh = this.add(create(), scale);
      if (mesh) mesh.visible = visible;
    };
  }

  updateParams(params: EarthLayerParams) {
    this.params = params;
    this.setBorders(params.showCountryBorders);
    this.setClouds(params.showClouds);
  }

  updateSun(direction: THREE.Vector3) {
    this.materials.sunDirection.copy(direction);
    this.imagery?.sunDirection.copy(direction);
  }

  updateImagery(camera: THREE.Camera, nowReal: number) {
    if (!this.imagery) return;
    const local = camera.getWorldPosition(this.localCamera);
    local.applyAxisAngle(UP_AXIS, -this.group.rotation.y);
    local.y /= EARTH_FLATTENING;
    this.imagery.update(local, nowReal);
  }

  updateRange(radius: number, bias: boolean) {
    this.setClouds(this.params.showClouds && radius > CLOUD_SHELL_SCALE + 0.0005);
    this.setDetailed(radius - 1 < (this.detailed ? EARTH_DETAIL_EXIT_ALTITUDE : EARTH_DETAIL_ENTER_ALTITUDE));
    this.setDepthBias(bias);
  }

  resetRange() {
    this.setClouds(this.params.showClouds);
    this.setDepthBias(false);
    this.setDetailed(false);
  }

  private setDetailed(on: boolean) {
    if (on === !!this.detailed) return;
    const old = this.detailed;
    const segments = isMemoryConstrainedDevice() ? EARTH_DETAIL_SEGMENTS_CONSTRAINED : EARTH_DETAIL_SEGMENTS;
    this.detailed = on ? new THREE.SphereGeometry(1, ...segments) : null;
    for (const mesh of this.meshes) mesh.geometry = this.detailed ?? this.standard;
    old?.dispose();
  }

  // Thin overlays need a depth offset at small camera near planes.
  private setDepthBias(on: boolean) {
    if (!on && !this.biased) return;
    this.biased = on;
    for (const { material, scale } of this.meshes) {
      if (scale.x <= 1 || scale.x > SURFACE_SHELL_MAX_SCALE) continue;
      material.polygonOffset = on;
      material.polygonOffsetFactor = on ? -1 : 0;
      material.polygonOffsetUnits = on ? -4 : 0;
    }
  }

  dispose() {
    this.canvas?.removeEventListener("webglcontextlost", this.releaseImagery);
    this.group.removeFromParent();
    this.textures.dispose();
    this.imagery?.dispose();
    for (const mesh of this.meshes) mesh.material.dispose();
    this.standard.dispose();
    this.detailed?.dispose();
  }
}
