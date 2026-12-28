import { type GeoJSONSource, type CanvasSource, LngLatBounds, Map as MapLibre, Marker, NavigationControl, Popup, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useRef, useState } from "react";
import type { Checkpoint, Plan, Route } from "./api";
import { HeatField, type Layer } from "./heatField";
import { describe, duration, formatClock, formatMoment, levelName, LEVELS } from "./risk";
import { Both, both } from "./text";

setWorkerUrl(workerUrl);

const HAZARDS = { wind: ["viento", "wind"], rain: ["lluvia", "rain"], snow: ["nieve", "snow"] } as const;
const STYLE = "https://tiles.openfreemap.org/styles/positron";
const RISK_COLOR = ["match", ["get", "level"], ...LEVELS.flatMap(({ color }, i) => [i, color]), "#888"] as never;
const SELECTED = ["get", "selected"] as never;
const pick = (selected: number, other: number) => ["case", SELECTED, selected, other] as never;

type Props = {
  plan: Plan | null;
  selectedId: string;
  hour: number;
  layer: Layer;
  focus: Checkpoint | null;
  onSelect: (id: string) => void;
};

export function RouteMap({ plan, selectedId, hour, layer, focus, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibre | null>(null);
  const [failed, setFailed] = useState(false);
  const field = useRef<HeatField | null>(null);
  const truck = useRef<Marker | null>(null);
  const popup = useRef<Popup | null>(null);

  // One map for the lifetime of the page.
  useEffect(() => {
    let instance: MapLibre;
    try {
      instance = new MapLibre({
        container: container.current!, style: STYLE, center: [-98.6, 39.6], zoom: 3.4,
        attributionControl: { compact: true, customAttribution: 'Rutas "Routes": OSRM. Clima "Weather": Open-Meteo. Lugares "Places": Photon.' },
        locale: {
          "NavigationControl.ZoomIn": both("Acercar", "Zoom in"),
          "NavigationControl.ZoomOut": both("Alejar", "Zoom out"),
          "Popup.Close": both("Cerrar", "Close"),
          "AttributionControl.ToggleAttribution": both("Mostrar créditos", "Toggle attribution"),
          "Map.Title": both("Mapa", "Map"),
        },
      });
    } catch {
      setFailed(true); // No WebGL. The routes and the table still work.
      return;
    }
    instance.addControl(new NavigationControl({ showCompass: false }), "top-right");
    instance.on("load", () => {
      addLayers(instance);
      setMap(instance);
    });
    const el = document.createElement("div");
    el.className = "truck";
    el.setAttribute("aria-label", both("Posición del camión", "Truck position"));
    truck.current = new Marker({ element: el });
    popup.current = new Popup({ offset: 12, maxWidth: "260px" });
    return () => {
      setMap(null);
      instance.remove();
    };
  }, []);

  // A new plan: rebuild the heatmap canvas and frame the trip.
  useEffect(() => {
    if (!map || !plan) return;
    popup.current!.remove();
    const next = new HeatField(plan.heatmap, plan.routes.map((r) => r.line));
    next.draw(hour, layer);
    field.current = next;
    map.addSource("heat", { type: "canvas", canvas: next.canvas, coordinates: next.corners, animate: false });
    map.addLayer(
      { id: "heat", type: "raster", source: "heat", paint: { "raster-fade-duration": 0, "raster-resampling": "linear" } },
      "routes-casing",
    );
    const bounds = new LngLatBounds();
    plan.routes.forEach((r) => r.line.forEach((p) => bounds.extend(p)));
    const roomy = isRoomy(map);
    map.fitBounds(bounds, { padding: roomy ? { top: 60, right: 60, left: 60, bottom: 150 } : { top: 80, right: 30, left: 30, bottom: 210 }, duration: 900 });
    return () => {
      if (map.getLayer("heat")) map.removeLayer("heat");
      if (map.getSource("heat")) map.removeSource("heat");
    };
    // The slider and the layer have their own effect below.
  }, [map, plan]);

  // Slider and layer: only repaint the small canvas.
  useEffect(() => {
    if (!map || !plan || !field.current) return;
    field.current.draw(hour, layer);
    const source = map.getSource<CanvasSource>("heat");
    source?.play();
    source?.pause();
  }, [map, plan, hour, layer]);

  // Routes, checkpoints and labels.
  useEffect(() => {
    if (!map || !plan) return;
    map.getSource<GeoJSONSource>("routes")!.setData(routeFeatures(plan.routes, selectedId));
    map.getSource<GeoJSONSource>("checkpoints")!.setData(checkpointFeatures(plan.routes, selectedId));
    const labels = plan.routes.map((route) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = route.id === selectedId ? "route-label on" : "route-label";
      const summary = `${route.id}  ${duration(route.duration_h)}, ${levelName(route.worst_level)}`;
      el.textContent = isRoomy(map) ? summary : route.id;
      el.setAttribute("aria-label", `${both("Elegir ruta", "Select route")} ${summary}`);
      el.style.borderColor = LEVELS[route.worst_level].color;
      el.title = `${Math.round(route.distance_mi)} mi, ${both("llega", "arrives")} ${formatMoment(route.arrival)}`;
      el.onclick = () => onSelect(route.id);
      return new Marker({ element: el }).setLngLat(clearestPoint(route, plan.routes)).addTo(map);
    });
    return () => labels.forEach((marker) => marker.remove());
  }, [map, plan, selectedId, onSelect]);

  // The truck shows where the driver will be when the forecast on screen happens.
  useEffect(() => {
    const route = plan?.routes.find((r) => r.id === selectedId);
    if (!map || !route) return;
    truck.current!.setLngLat(positionAt(route, hour)).addTo(map);
  }, [map, plan, selectedId, hour]);

  useEffect(() => {
    if (!map || !plan) return;
    const show = (routeId: string, index: number) => {
      const c = plan.routes.find((r) => r.id === routeId)?.checkpoints[index];
      if (c) popup.current!.setLngLat([c.lon, c.lat]).setDOMContent(popupContent(c, routeId)).addTo(map);
    };
    const onPoint = (e: { features?: { properties: Record<string, unknown> }[] }) => {
      const p = e.features?.[0]?.properties;
      if (p) show(String(p.route), Number(p.index));
    };
    const onLine = (e: { point: unknown; features?: { properties: Record<string, unknown> }[] }) => {
      if (map.queryRenderedFeatures(e.point as never, { layers: ["checkpoints"] }).length) return;
      const p = e.features?.[0]?.properties;
      if (p) onSelect(String(p.route));
    };
    const pointer = () => { map.getCanvas().style.cursor = "pointer"; };
    const normal = () => { map.getCanvas().style.cursor = ""; };
    map.on("click", "checkpoints", onPoint as never);
    map.on("click", "routes", onLine as never);
    for (const id of ["checkpoints", "routes"]) {
      map.on("mouseenter", id, pointer);
      map.on("mouseleave", id, normal);
    }
    return () => {
      map.off("click", "checkpoints", onPoint as never);
      map.off("click", "routes", onLine as never);
      for (const id of ["checkpoints", "routes"]) {
        map.off("mouseenter", id, pointer);
        map.off("mouseleave", id, normal);
      }
    };
  }, [map, plan, onSelect]);

  // A row picked in the table.
  useEffect(() => {
    if (!map || !focus) return;
    map.easeTo({ center: [focus.lon, focus.lat], zoom: Math.max(map.getZoom(), 7) });
    popup.current!.setLngLat([focus.lon, focus.lat]).setDOMContent(popupContent(focus, selectedId)).addTo(map);
    // Only when the picked checkpoint changes.
  }, [map, focus]);

  return (
    <>
      <div ref={container} className="map" />
      {failed && <p className="map-failed"><Both es="Este navegador no puede mostrar el mapa. La comparación de rutas sí funciona." en="This browser cannot draw the map. The route comparison still works." /></p>}
    </>
  );
}

const isRoomy = (map: MapLibre) => map.getContainer().clientWidth > 700;

function addLayers(map: MapLibre) {
  const empty = { type: "FeatureCollection" as const, features: [] };
  const firstLabel = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  map.addSource("routes", { type: "geojson", data: empty });
  map.addSource("checkpoints", { type: "geojson", data: empty });
  const line = { "line-join": "round", "line-cap": "round", "line-sort-key": pick(1, 0) } as const;
  map.addLayer({
    id: "routes-casing", type: "line", source: "routes", layout: line,
    paint: { "line-color": pickColor("#14233b", "#ffffff"), "line-width": pick(8, 5.5) },
  }, firstLabel);
  map.addLayer({
    id: "routes", type: "line", source: "routes", layout: line,
    paint: { "line-color": RISK_COLOR, "line-width": pick(5, 3) },
  }, firstLabel);
  map.addLayer({
    id: "checkpoints", type: "circle", source: "checkpoints", layout: { "circle-sort-key": pick(1, 0) },
    paint: {
      "circle-color": RISK_COLOR, "circle-radius": pick(5.5, 3.5),
      "circle-stroke-color": pickColor("#ffffff", "#14233b"), "circle-stroke-width": pick(2, 1),
    },
  });
  map.addLayer({
    id: "etas", type: "symbol", source: "checkpoints", filter: ["get", "selected"] as never,
    layout: { "text-field": ["get", "eta"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top" },
    paint: { "text-color": "#14233b", "text-halo-color": "#ffffff", "text-halo-width": 1.6 },
  });
}

const pickColor = (selected: string, other: string) => ["case", SELECTED, selected, other] as never;

function routeFeatures(routes: Route[], selectedId: string) {
  return {
    type: "FeatureCollection" as const,
    features: routes.flatMap((route) =>
      route.checkpoints.flatMap((c, i) => {
        const coordinates = route.line.slice(route.line_breaks[i], (route.line_breaks[i + 1] ?? route.line.length - 1) + 1);
        if (coordinates.length < 2) return [];
        return [{
          type: "Feature" as const,
          geometry: { type: "LineString" as const, coordinates },
          properties: { route: route.id, level: c.level, selected: route.id === selectedId },
        }];
      }),
    ),
  };
}

function checkpointFeatures(routes: Route[], selectedId: string) {
  return {
    type: "FeatureCollection" as const,
    features: routes.flatMap((route) =>
      route.checkpoints.map((c, index) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [c.lon, c.lat] },
        properties: { route: route.id, index, level: c.level, eta: formatClock(c.eta), selected: route.id === selectedId },
      })),
    ),
  };
}

/** Where a route is farthest from the others, so labels do not pile up. */
function clearestPoint(route: Route, all: Route[]): [number, number] {
  const others = all.filter((r) => r !== route).flatMap((r) => r.line.filter((_, i) => i % 25 === 0));
  const middle = route.line[Math.floor(route.line.length / 2)];
  if (!others.length) return middle;
  let best = middle, bestGap = -1;
  for (let i = 0; i < route.line.length; i += 25) {
    const [x, y] = route.line[i];
    const gap = Math.min(...others.map(([a, b]) => (a - x) ** 2 + (b - y) ** 2));
    if (gap > bestGap) [best, bestGap] = [route.line[i], gap];
  }
  return best;
}

function positionAt(route: Route, hour: number): [number, number] {
  const { line, line_hours: hours } = route;
  const next = hours.findIndex((h) => h > hour);
  if (next === -1) return line[line.length - 1];
  if (next === 0) return line[0];
  const f = (hour - hours[next - 1]) / (hours[next] - hours[next - 1]);
  const [a, b] = [line[next - 1], line[next]];
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
}

function popupContent(c: Checkpoint, routeId: string): HTMLElement {
  const box = document.createElement("div");
  const [es, en] = c.hazard ? HAZARDS[c.hazard] : ["", ""];
  const level = LEVELS[c.level];
  const heading = c.hazard
    ? both(`Riesgo: ${level.es}, por ${es}`, `${level.en} risk because of ${en}`)
    : both(`Riesgo: ${level.es}`, `${level.en} risk`);
  for (const [tag, text] of [
    ["strong", heading],
    ["p", `${both("Ruta", "Route")} ${routeId}, ${both("milla", "mile")} ${Math.round(c.mile)}. ${both("Llegada", "ETA")}: ${formatMoment(c.eta)}`],
    ["p", describe(c)],
  ]) {
    const el = document.createElement(tag);
    el.textContent = text;
    box.append(el);
  }
  return box;
}
