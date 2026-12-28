import type { Hazard, Heatmap } from "./api";
import { LEVELS } from "./risk";

export type Layer = "risk" | Hazard;

const LONG_SIDE = 260; // Pixels. The GPU smooths the upscaling.
const LUT_STEPS = 50; // Colour steps per risk level.
const MAX_SCORE = 5;

export const mercatorY = (lat: number) =>
  (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
const inverseMercatorY = (y: number) => (Math.atan(Math.exp((y * Math.PI) / 180)) * 360) / Math.PI - 90;

/** RGB for scores 0..5: each level's own colour at the middle of its band, blended between. */
export function buildColorTable(): Uint8ClampedArray {
  const stops = LEVELS.map(({ color }) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));
  const table = new Uint8ClampedArray((MAX_SCORE * LUT_STEPS + 1) * 3);
  for (let i = 0; i <= MAX_SCORE * LUT_STEPS; i++) {
    const at = Math.min(Math.max(i / LUT_STEPS - 0.5, 0), stops.length - 1);
    const low = Math.min(Math.floor(at), stops.length - 2);
    for (let c = 0; c < 3; c++) table[i * 3 + c] = stops[low][c] + (at - low) * (stops[low + 1][c] - stops[low][c]);
  }
  return table;
}

/** A point's score at a fractional hour. Overall risk is the worst hazard, as in the brief. */
export function scoreAt(series: Record<Hazard, number[]>, layer: Layer, hour: number): number {
  const i = Math.min(Math.floor(hour), series.wind.length - 2);
  const f = hour - i;
  const value = (h: Hazard) => series[h][i] + f * (series[h][i + 1] - series[h][i]);
  return layer === "risk" ? Math.max(value("wind"), value("rain"), value("snow")) : value(layer);
}

/**
 * Draws the corridor forecast on a small canvas. The geometry (which forecast points affect
 * each pixel, and by how much) never changes during a trip, so it is computed once. Moving the
 * slider only blends numbers, which keeps every frame to a few milliseconds.
 */
export class HeatField {
  readonly canvas = document.createElement("canvas");
  readonly corners: [[number, number], [number, number], [number, number], [number, number]];
  private readonly context: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly pixels: Uint32Array;
  private readonly fade: Float32Array;
  private readonly firstWeight: Uint32Array;
  private readonly pointIndex: Uint16Array;
  private readonly weight: Float32Array;
  private readonly values: Float32Array;
  private readonly colors = buildColorTable();

  constructor(private readonly heatmap: Heatmap, lines: [number, number][][]) {
    const { points, half_width_mi: reach } = heatmap;
    const middleLat = points.reduce((sum, p) => sum + p.lat, 0) / points.length;
    const lonMiles = 69 * Math.cos((middleLat * Math.PI) / 180);

    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const [lon, lat] of lines.flat()) {
      west = Math.min(west, lon - reach / lonMiles);
      east = Math.max(east, lon + reach / lonMiles);
      south = Math.min(south, lat - reach / 69);
      north = Math.max(north, lat + reach / 69);
    }
    const top = mercatorY(north), bottom = mercatorY(south);
    this.corners = [[west, north], [east, north], [east, south], [west, south]];

    const scale = LONG_SIDE / Math.max(east - west, top - bottom);
    const width = (this.canvas.width = Math.max(2, Math.round((east - west) * scale)));
    const height = (this.canvas.height = Math.max(2, Math.round((top - bottom) * scale)));
    this.context = this.canvas.getContext("2d")!;
    this.image = this.context.createImageData(width, height);

    // Flat miles are accurate enough inside one corridor.
    const flat = (lon: number, lat: number) => [(lon - west) * lonMiles, (lat - south) * 69] as const;
    const nodes = points.map((p) => flat(p.lon, p.lat));
    const road = lines.flatMap((line) => {
      const every = Math.max(1, Math.floor(line.length / 220));
      return line.filter((_, i) => i % every === 0).map(([lon, lat]) => flat(lon, lat));
    });
    const sigma = 0.62 * typicalSpacing(nodes);
    const cutoff = (3 * sigma) ** 2;

    const pixels: number[] = [], fade: number[] = [], first: number[] = [0], index: number[] = [], weight: number[] = [];
    for (let row = 0; row < height; row++) {
      const lat = inverseMercatorY(top - ((row + 0.5) / height) * (top - bottom));
      for (let col = 0; col < width; col++) {
        const [x, y] = flat(west + ((col + 0.5) / width) * (east - west), lat);
        let nearest = Infinity;
        for (const [rx, ry] of road) nearest = Math.min(nearest, (rx - x) ** 2 + (ry - y) ** 2);
        const inside = 1 - Math.sqrt(nearest) / reach;
        if (inside <= 0) continue;
        const start = index.length;
        let total = 0;
        nodes.forEach(([nx, ny], i) => {
          const d2 = (nx - x) ** 2 + (ny - y) ** 2;
          if (d2 > cutoff) return;
          const w = Math.exp(-d2 / (2 * sigma * sigma));
          index.push(i);
          weight.push(w);
          total += w;
        });
        if (index.length === start) continue;
        for (let k = start; k < weight.length; k++) weight[k] /= total;
        const edge = Math.min(1, inside / 0.45);
        pixels.push((row * width + col) * 4);
        fade.push(edge * edge * (3 - 2 * edge));
        first.push(index.length);
      }
    }
    this.pixels = Uint32Array.from(pixels);
    this.fade = Float32Array.from(fade);
    this.firstWeight = Uint32Array.from(first);
    this.pointIndex = Uint16Array.from(index);
    this.weight = Float32Array.from(weight);
    this.values = new Float32Array(points.length);
  }

  draw(hour: number, layer: Layer) {
    // Locals, because this loop runs about a million times per frame.
    const { values, image, colors, pixels, fade, firstWeight, pointIndex, weight } = this;
    const data = image.data;
    this.heatmap.points.forEach((p, i) => (values[i] = scoreAt(p, layer, hour)));
    for (let n = 0, k = 0; n < pixels.length; n++) {
      const end = firstWeight[n + 1];
      let score = 0;
      for (; k < end; k++) score += weight[k] * values[pointIndex[k]];
      const color = Math.round(Math.min(score, MAX_SCORE) * LUT_STEPS) * 3;
      const at = pixels[n];
      data[at] = colors[color];
      data[at + 1] = colors[color + 1];
      data[at + 2] = colors[color + 2];
      data[at + 3] = 255 * fade[n] * Math.min(0.78, 0.3 + score * 0.24); // Calm weather stays faint.
    }
    this.context.putImageData(image, 0, 0);
  }
}

function typicalSpacing(nodes: (readonly [number, number])[]): number {
  const gaps = nodes.map(([x, y], i) => {
    let nearest = Infinity;
    nodes.forEach(([a, b], j) => { if (i !== j) nearest = Math.min(nearest, Math.hypot(a - x, b - y)); });
    return nearest;
  });
  return gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
}
