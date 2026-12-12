import type { CustomSeriesRenderItemAPI, CustomSeriesRenderItemParams, CustomSeriesRenderItemReturn } from "echarts";
import type { AccessGrid } from "../../../lib/accessGrid";

/** Keep the tapped time centred unless the window meets a day boundary. */
export function heatZoomRange(grid: AccessGrid, time: number, visibleMs: number) {
  const hour = 3_600_000;
  const detail = 60 * grid.stepMs;
  if (visibleMs <= detail + 1) return null;
  const span = visibleMs > hour + 1 ? hour : detail;
  const startValue = Math.max(grid.startMs, Math.min(time - span / 2, grid.endMs - span));
  return { startValue, endValue: startValue + span };
}

/** Each column covers the sample centres inside a display pixel. When zoomed
 * in past one pixel per sample, repeat the nearest count without interpolation. */
export function heatColumns(grid: AccessGrid, first: number, span: number, width: number) {
  const columns = new Float32Array(width * grid.stationCount);
  const stride = span / width;
  for (let x = 0; x < width; x++) {
    const left = first + x * stride;
    const start = Math.max(0, stride < 1 ? Math.round(left + stride / 2) : Math.ceil(left));
    const end = Math.min(grid.stepCount, stride < 1 ? start + 1 : Math.ceil(first + (x + 1) * stride));
    const column = x * grid.stationCount;
    for (let i = start; i < end; i++) {
      const offset = i * grid.stationCount;
      for (let lat = 0; lat < grid.stationCount; lat++) columns[column + lat] += grid.counts[offset + lat];
    }
    if (end - start > 1) {
      for (let lat = 0; lat < grid.stationCount; lat++) columns[column + lat] /= end - start;
    }
  }
  return columns;
}

function palette(ramp: readonly string[]) {
  const stops = ramp.map(hex => Number.parseInt(hex.slice(1), 16));
  const bytes = new Uint8ClampedArray(256 * 4);
  for (let i = 1; i <= 255; i++) {
    const scaled = (i / 255) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(scaled));
    for (let channel = 0; channel < 3; channel++) {
      const shift = 16 - channel * 8;
      const a = (stops[k] >> shift) & 255;
      const b = (stops[k + 1] >> shift) & 255;
      bytes[i * 4 + channel] = a + (b - a) * (scaled - k);
    }
    bytes[i * 4 + 3] = 255;
  }
  return new Uint32Array(bytes.buffer);
}

/** Repaint only the viewport, bounded by the display resolution at every zoom.
 * Keep the worker's compact time-major buffer instead of creating 1.56M objects. */
export function heatRenderer(grid: AccessGrid, ramp: readonly string[], max: number) {
  const colors = palette(ramp);
  let canvas: HTMLCanvasElement | undefined;
  return (params: CustomSeriesRenderItemParams, api: CustomSeriesRenderItemAPI): CustomSeriesRenderItemReturn => {
    const { x, y, width, height } = params.coordSys as unknown as DOMRect;
    if (width <= 0 || height <= 0) return null;
    const x0 = api.coord([grid.startMs, 0])[0];
    const x1 = api.coord([grid.endMs, 0])[0];
    const stepWidth = (x1 - x0) / (grid.stepCount - 1);
    if (!(stepWidth > 0)) return null;
    const ratio = Math.min(2, api.getDevicePixelRatio());
    canvas ??= document.createElement("canvas");
    canvas.width = Math.ceil(width * ratio);
    canvas.height = Math.ceil(height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const values = heatColumns(grid, (x - x0) / stepWidth, width / stepWidth, canvas.width);
    const image = ctx.createImageData(canvas.width, canvas.height);
    const pixels = new Uint32Array(image.data.buffer);
    for (let row = 0; row < canvas.height; row++) {
      const lat = grid.stationCount - 1 - Math.floor((row + 0.5) * grid.stationCount / canvas.height);
      for (let col = 0; col < canvas.width; col++) {
        const value = values[col * grid.stationCount + lat];
        if (value > 0) pixels[row * canvas.width + col] = colors[Math.max(1, Math.round(value * 255 / max))];
      }
    }
    ctx.putImageData(image, 0, 0);
    return { type: "image", silent: true, style: { image: canvas, x, y, width, height } };
  };
}
