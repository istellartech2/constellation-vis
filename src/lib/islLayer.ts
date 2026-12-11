import * as THREE from "three";
import { toScene } from "./sceneCoordinates";
import type { SatelliteSpec } from "./satellites";
import type { IslEndpoint, IslPathResult, IslSettings, IslShellRange } from "./isl/types";
import { pathEdgeKeys } from "./isl/edgeKey";
import { endpointEci, endpointObserver, type Vec3 } from "./isl/geometry";
import {
  buildIslWorkerSettingsPayload,
  type IslRoutingWorkerComputeRequest,
  type IslRoutingWorkerConfigureRequest,
  type IslRoutingWorkerInitRequest,
  type IslRoutingWorkerResponse,
} from "../workers/islRoutingWorker.types";

/** Pre-allocated capacity for the ISL path LineSegments geometry. */
const ISL_PATH_INITIAL_SEGMENTS = 64;
const ISL_RECOMPUTE_MIN_REAL_MS = 200;

export interface IslLayerParams {
  satellites: SatelliteSpec[];
  islSettings: IslSettings;
  /** Ranges refer to the editor satellites only, excluding catalog rows. */
  islShellRanges: IslShellRange[];
  onIslResult?: (result: IslPathResult | null) => void;
  onIslError?: (message: string | null) => void;
}

type SatellitePosition = (index: number) => Vec3 | undefined;

export class IslLayer {
  private params: IslLayerParams;
  private readonly position: SatellitePosition;
  readonly lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly markerA: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly markerB: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly observer = { longitude: 0, latitude: 0, height: 0 };
  private colorsAppliedFor: IslPathResult | null = null;
  private lastResult: IslPathResult | null = null;
  private lastRecomputeSimMs: number | null = null;
  private lastRecomputeRealMs = 0;
  private forceRecompute = true;
  private previousPathEdgeKeys: number[] | null = null;
  private worker: Worker | null = null;
  private workerRequestId = 0;
  private computeInFlight = false;
  /** Identity of the settings last sent via "configure" — reference equality is enough. */
  private lastConfiguredSettings: IslSettings | null = null;
  private lastConfiguredShellRanges: IslShellRange[] | null = null;

  constructor(scene: THREE.Scene, params: IslLayerParams, position: SatellitePosition) {
    this.params = params;
    this.position = position;
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, linewidth: 2 }));
    this.allocate(ISL_PATH_INITIAL_SEGMENTS);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    const sphere = new THREE.SphereGeometry(0.014, 12, 12);
    this.markerA = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: params.islSettings.gslColor }));
    this.markerB = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: params.islSettings.islColor }));
    this.markerA.visible = this.markerB.visible = false;
    scene.add(this.lines, this.markerA, this.markerB);
  }

  dispose() {
    this.worker?.removeEventListener("message", this.handleMessage);
    this.worker?.terminate();
    this.lines.removeFromParent();
    this.markerA.removeFromParent();
    this.markerB.removeFromParent();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
    this.markerA.geometry.dispose();
    this.markerA.material.dispose();
    this.markerB.material.dispose();
  }

  private invalidateRequest() {
    this.workerRequestId++;
    this.computeInFlight = false;
  }

  private clearPath() {
    this.previousPathEdgeKeys = null;
    if (this.lastResult !== null) {
      this.lastResult = null;
      this.drawPath(null);
      this.params.onIslResult?.(null);
    }
  }

  seek() {
    this.invalidateRequest();
    this.forceRecompute = true;
    this.clearPath();
  }

  updateParams(next: IslLayerParams) {
    const prev = this.params;
    this.params = next;
    const { islSettings: settings } = next;
    if (settings !== prev.islSettings || next.islShellRanges !== prev.islShellRanges) {
      this.forceRecompute = true;
    }
    // A user moving an endpoint is not an autonomous handover.
    if (settings.endpointA !== prev.islSettings.endpointA || settings.endpointB !== prev.islSettings.endpointB) {
      this.clearPath();
    }
    if (settings.gslColor !== prev.islSettings.gslColor || settings.islColor !== prev.islSettings.islColor) {
      this.markerA.material.color.set(settings.gslColor);
      this.markerB.material.color.set(settings.islColor);
      this.colorsAppliedFor = null;
    }
  }

  private endpointScenePosition(endpoint: IslEndpoint, gmst: number, target: THREE.Vector3): THREE.Vector3 {
    endpointObserver(endpoint, this.observer);
    const eci = endpointEci(this.observer, gmst);
    return toScene(eci.x, eci.y, eci.z, target);
  }

  private nodeScenePosition(nodeId: number, target: THREE.Vector3): THREE.Vector3 {
    // The routing worker only knows the editor satellites; its two endpoint
    // node ids follow them, ahead of any catalog rows drawn after them.
    const satCount = this.params.satellites.length;
    if (nodeId === satCount) return target.copy(this.markerA.position);
    if (nodeId === satCount + 1) return target.copy(this.markerB.position);
    const p = this.position(nodeId);
    return p ? toScene(p.x, p.y, p.z, target) : target.set(0, 0, 0);
  }

  update(simDate: Date, gmst: number, nowRealMs: number) {
    const settings = this.params.islSettings;
    const endpointA = settings.endpointA;
    const endpointB = settings.endpointB;
    const active = settings.enabled && !!endpointA && !!endpointB;

    this.markerA.visible = active;
    this.markerB.visible = active;

    if (!active) {
      this.lastRecomputeSimMs = null;
      this.invalidateRequest();
      this.params.onIslError?.(null);
      this.clearPath();
      return;
    }

    this.endpointScenePosition(endpointA, gmst, this.markerA.position);
    this.endpointScenePosition(endpointB, gmst, this.markerB.position);
    this.drawPath(this.lastResult);
    // Keep a forced refresh pending while busy, including when time is paused.
    if (this.computeInFlight) return;
    const simMs = simDate.getTime();
    const dueBySim =
      this.lastRecomputeSimMs === null ||
      Math.abs(simMs - this.lastRecomputeSimMs) >= settings.recomputeIntervalSimS * 1000;
    const dueByReal = nowRealMs - this.lastRecomputeRealMs >= ISL_RECOMPUTE_MIN_REAL_MS;

    if (!this.forceRecompute && !(dueBySim && dueByReal)) return;
    this.computeInFlight = true;
    this.forceRecompute = false;
    this.lastRecomputeSimMs = simMs;
    this.lastRecomputeRealMs = nowRealMs;

    const worker = this.ensureWorker();

    // Only re-send the settings payload when it actually changed identity
    // — otherwise every recompute (up to 5/s) would structured-clone
    // the full shellRanges/cost/linkModel payload for no reason.
    if (
      this.lastConfiguredSettings !== settings ||
      this.lastConfiguredShellRanges !== this.params.islShellRanges
    ) {
      const configureRequest: IslRoutingWorkerConfigureRequest = {
        id: 0,
        type: "configure",
        payload: buildIslWorkerSettingsPayload(settings, this.params.islShellRanges, endpointA, endpointB),
      };
      // Message order is preserved per worker, so this is guaranteed to be
      // applied before the "compute" posted right below it.
      worker.postMessage(configureRequest);
      this.lastConfiguredSettings = settings;
      this.lastConfiguredShellRanges = this.params.islShellRanges;
    }

    const requestId = ++this.workerRequestId;
    const computeRequest: IslRoutingWorkerComputeRequest = {
      id: requestId,
      type: "compute",
      payload: {
        simDateIso: simDate.toISOString(),
        previousPathEdgeKeys: this.previousPathEdgeKeys ?? undefined,
      },
    };
    worker.postMessage(computeRequest);
  }

  /** Lazily creates and initializes the ISL routing worker. */
  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("../workers/islRoutingWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.addEventListener("message", this.handleMessage);
    const initRequest: IslRoutingWorkerInitRequest = {
      id: 0,
      type: "init",
      payload: { satellites: this.params.satellites },
    };
    worker.postMessage(initRequest);
    this.worker = worker;
    return worker;
  }

  private handleMessage = (event: MessageEvent<IslRoutingWorkerResponse>) => {
    const message = event.data;
    if (message.type === "ack" || message.type === "sweepResult") return; // the scene only issues "compute" requests

    if (message.id !== this.workerRequestId) return; // superseded by a later request
    this.computeInFlight = false;

    if (message.type === "error") {
      console.error("ISL routing worker error:", message.message);
      this.params.onIslError?.(message.message);
      return;
    }
    this.params.onIslError?.(null);

    const result = message.payload.result;
    if (result.reachable) {
      this.previousPathEdgeKeys = pathEdgeKeys(result.edges);
    }
    this.lastResult = result;
    this.params.onIslResult?.(result);
    this.drawPath(result);
  };

  private allocate(segments: number) {
    const geometry = this.lines.geometry;
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segments * 6), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(segments * 6), 3));
    geometry.setDrawRange(0, 0);
    this.colorsAppliedFor = null;
  }

  private drawPath(result: IslPathResult | null) {
    if (!result || !result.reachable || result.edges.length === 0) {
      this.lines.visible = false;
      this.lines.geometry.setDrawRange(0, 0);
      this.colorsAppliedFor = null;
      return;
    }

    const segments = result.edges.length;
    let capacity = this.lines.geometry.getAttribute("position").count / 2;
    if (segments > capacity) {
      while (capacity < segments) capacity *= 2;
      this.lines.geometry.dispose();
      this.lines.geometry = new THREE.BufferGeometry();
      this.allocate(capacity);
    }
    const positions = this.lines.geometry.getAttribute("position");
    const colors = this.lines.geometry.getAttribute("color");
    const rewriteColors = this.colorsAppliedFor !== result;

    for (let s = 0; s < segments; s++) {
      const edge = result.edges[s];
      const fromPos = this.nodeScenePosition(edge.fromNodeId, this.from);
      const toPos = this.nodeScenePosition(edge.toNodeId, this.to);
      const v0 = s * 2;
      const v1 = v0 + 1;
      const c = this.lines.position;
      positions.setXYZ(v0, fromPos.x - c.x, fromPos.y - c.y, fromPos.z - c.z);
      positions.setXYZ(v1, toPos.x - c.x, toPos.y - c.y, toPos.z - c.z);
      if (rewriteColors) {
        const color = edge.kind === "isl" ? this.markerB.material.color : this.markerA.material.color;
        colors.setXYZ(v0, color.r, color.g, color.b);
        colors.setXYZ(v1, color.r, color.g, color.b);
      }
    }
    positions.needsUpdate = true;
    if (rewriteColors) {
      colors.needsUpdate = true;
      this.colorsAppliedFor = result;
    }
    this.lines.geometry.setDrawRange(0, segments * 2);
    this.lines.visible = true;
  }
}
