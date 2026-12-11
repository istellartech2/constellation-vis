import { expect, it } from "bun:test";
import * as THREE from "three";
import * as satellite from "satellite.js";
import { GroundStationLayer } from "../src/lib/groundStationLayer";

const groundStations = [
  { name: "Tokyo", latitudeDeg: 35.68, longitudeDeg: 139.76, heightKm: 0.1, minElevationDeg: 10 },
  { name: "Sydney", latitudeDeg: -33.87, longitudeDeg: 151.21, heightKm: 0, minElevationDeg: 20 },
];
const params = { groundStations, showGroundStationCones: true, groundConeLength: 0.2, groundConeColor: "#00ffff" };

it("matches satellite.js positions and local zeniths across both hemispheres", () => {
  const layer = new GroundStationLayer(new THREE.Scene(), params);
  for (const angle of [0, 1.7, 4.2, 6.28]) {
    const frame = layer.beginFrame(angle);
    groundStations.forEach((gs, i) => {
      const latitude = satellite.degreesToRadians(gs.latitudeDeg);
      const longitude = satellite.degreesToRadians(gs.longitudeDeg);
      const at = (height: number) => satellite.ecfToEci(satellite.geodeticToEcf({ latitude, longitude, height }), angle);
      const position = at(gs.heightKm);
      expect(frame[i].eci).toEqual(position);
      const above = at(gs.heightKm + 1);
      for (const axis of ["x", "y", "z"] as const) {
        expect(frame[i].up[axis]).toBeCloseTo(above[axis] - position[axis], 9);
      }
    });
  }
  layer.dispose();
});

it("keeps only visible links across buffer growth and restores a hidden marker on the next frame", () => {
  const scene = new THREE.Scene();
  const layer = new GroundStationLayer(scene, params);
  layer.beginFrame(0);
  const tokyo = layer.markers[0].position;
  const zenith = satellite.geodeticToEcf({
    latitude: satellite.degreesToRadians(35.68), longitude: satellite.degreesToRadians(139.76), height: 500,
  });
  layer.links.position.copy(tokyo);
  const to = tokyo.clone().addScalar(0.1);
  for (let i = 0; i < 70; i++) expect(layer.linkVisibleStations(zenith, to)).toBe(true);
  layer.finishLinks();
  expect(layer.links.geometry.drawRange.count).toBe(140);
  const vertices = layer.links.geometry.getAttribute("position");
  expect(vertices.getX(0)).toBe(0);
  expect(vertices.getZ(139)).toBeCloseTo(0.1);
  layer.hideNear(tokyo);
  expect(layer.markers.map(m => m.visible)).toEqual([false, true]);
  layer.beginFrame(0.1);
  layer.finishLinks();
  expect(layer.markers[0].visible).toBe(true);
  expect(layer.links.geometry.drawRange.count).toBe(0);
  layer.dispose();
  expect(scene.children).toHaveLength(0);
});
