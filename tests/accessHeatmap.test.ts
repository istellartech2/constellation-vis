import { expect, it } from "bun:test";
import { heatColumns, heatZoomRange } from "../src/components/analysis/utils/accessHeatmap";

const grid = {
  startMs: 0, stepMs: 10_000, endMs: 30_000, stepCount: 4, stationCount: 2,
  counts: new Uint16Array([0, 0, 1, 0, 0, 2, 0, 0]),
};

it("retains short passes in the overview and resolves each ten-second sample when zoomed", () => {
  expect([...heatColumns(grid, 0, 4, 2)]).toEqual([0.5, 0, 0, 1]);
  expect([...heatColumns(grid, 0.5, 2, 4)]).toEqual([1, 0, 1, 0, 0, 2, 0, 2]);
  expect([...heatColumns(grid, 1.5, 1, 1)]).toEqual([0, 2]);
});

it("zooms around a tap and clamps the window at both ends of the day", () => {
  const hour = 3_600_000;
  const day = { ...grid, endMs: 24 * hour };
  expect(heatZoomRange(day, 0, day.endMs)).toEqual({ startValue: 0, endValue: hour });
  expect(heatZoomRange(day, hour, hour)).toEqual({ startValue: hour - 300_000, endValue: hour + 300_000 });
  expect(heatZoomRange(day, day.endMs, hour)).toEqual({ startValue: day.endMs - 600_000, endValue: day.endMs });
  expect(heatZoomRange(day, hour, 600_000)).toBeNull();
});
