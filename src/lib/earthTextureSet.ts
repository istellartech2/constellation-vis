import * as THREE from "three";
import type { ProgressiveTexture } from "./earthTextures";
import {
  hasLostEarthContext,
  hideBootSplash,
  loadEarthImage,
  nextFrame,
  noteEarthContextLost,
  prefersReducedData,
  setBootSplashStatus,
  whenIdle,
} from "./earthTextureLoader";

type Rgba = readonly [number, number, number, number];

/** Owns one globe's live GPU maps, including lazy overlays and context recovery. */
export class EarthTextureSet {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly anisotropy: number;
  private readonly controller = new AbortController();
  private readonly slots: { restore(): void; dispose(): void }[] = [];
  private readonly initial: Promise<void>[] = [];
  private readonly upgrades: (() => Promise<void>)[] = [];
  ready = false;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
    const options = { signal: this.controller.signal };
    renderer.domElement.addEventListener("webglcontextlost", noteEarthContextLost, options);
    renderer.domElement.addEventListener("webglcontextrestored", () => {
      for (const slot of this.slots) slot.restore();
    }, options);
  }

  private async upload(path: string, colorSpace: THREE.ColorSpace) {
    const { signal } = this.controller;
    const decoded = await loadEarthImage(path, signal);
    try {
      if (signal.aborted) return null;
      const texture = new THREE.Texture(decoded.image);
      texture.flipY = decoded.flipY;
      texture.colorSpace = colorSpace;
      texture.anisotropy = this.anisotropy;
      texture.needsUpdate = true;
      try {
        this.renderer.initTexture(texture);
        const gl = this.renderer.getContext();
        if (gl.isContextLost() || gl.getError() === gl.OUT_OF_MEMORY) throw new Error("GPU upload failed");
        return texture;
      } catch (error) {
        texture.dispose();
        throw error;
      }
    } finally {
      decoded.release();
    }
  }

  /** Keep material slots non-null during download to avoid shader recompilation. */
  load(
    source: ProgressiveTexture | string,
    apply: (texture: THREE.Texture) => void,
    colorSpace: THREE.ColorSpace = THREE.NoColorSpace,
    fallback: Rgba = [0, 0, 0, 0],
  ): THREE.Texture {
    const { initial, upgrade } = typeof source === "string" ? { initial: source } : source;
    const placeholder = () => {
      const texture = new THREE.DataTexture(new Uint8Array(fallback), 1, 1);
      texture.colorSpace = colorSpace;
      texture.needsUpdate = true;
      return texture;
    };
    let current: THREE.Texture = placeholder();
    const replace = (texture: THREE.Texture) => {
      apply(texture);
      current.dispose();
      current = texture;
    };
    const load = async (path: string, isUpgrade = false) => {
      try {
        const texture = await this.upload(path, colorSpace);
        if (!texture) return;
        if (this.controller.signal.aborted || (isUpgrade && hasLostEarthContext())) texture.dispose();
        else replace(texture);
      } catch (error) {
        if (!this.controller.signal.aborted) console.warn(`Earth texture failed to load: ${path}`, error);
      }
    };
    this.initial.push(load(initial));
    if (upgrade) this.upgrades.push(() => load(upgrade, true));
    this.slots.push({
      dispose: () => current.dispose(),
      restore: () => {
        // Decoded pixels were released. Reload only the small map after a context loss.
        if (!(current instanceof THREE.DataTexture)) replace(placeholder());
        void load(initial);
      },
    });
    return current;
  }

  /** Reveal the first frame before starting optional high-resolution uploads, one at a time. */
  async start() {
    const { signal } = this.controller;
    const total = this.initial.length;
    let loaded = 0;
    await Promise.all(this.initial.map(async (load) => {
      await load;
      if (!signal.aborted) setBootSplashStatus(`地球を読み込み中 ${++loaded}/${total}`);
    }));
    if (signal.aborted) return;
    await nextFrame();
    if (signal.aborted) return;
    this.ready = true;
    hideBootSplash();
    if (!this.upgrades.length || prefersReducedData()) return;
    await whenIdle();
    for (const upgrade of this.upgrades) {
      if (signal.aborted || hasLostEarthContext()) return;
      await upgrade();
      await nextFrame();
    }
  }

  dispose() {
    this.controller.abort();
    for (const slot of this.slots) slot.dispose();
    this.slots.length = 0;
  }
}
