import { both } from "./text";

export type Place = { label: string; lon: number; lat: number };
export type Hazard = "wind" | "rain" | "snow";

export type Checkpoint = {
  mile: number;
  covers_mi: number;
  hours: number;
  eta: number;
  lon: number;
  lat: number;
  wind_mph: number;
  rain_in_hr: number;
  snow_in_hr: number;
  level: number;
  hazard: Hazard | null;
};

export type Route = {
  id: string;
  distance_mi: number;
  duration_h: number;
  arrival: number;
  average_risk: number;
  worst_level: number;
  miles_by_level: number[];
  checkpoints: Checkpoint[];
  line: [number, number][];
  line_hours: number[];
  line_breaks: number[];
};

export type FieldPoint = { lon: number; lat: number } & Record<Hazard, number[]>;
export type Heatmap = { half_width_mi: number; hours: number; points: FieldPoint[] };

export type Plan = {
  departure: string;
  load_lb: number;
  interval_mi: number;
  routes: Route[];
  recommendation: { route_id: string | null; reason: string };
  heatmap: Heatmap;
};

export type Trip = {
  origin: Place;
  destination: Place;
  departure: string;
  load_lb: number;
  interval_mi: number;
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new Error(both("No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.", "Could not reach the server. Check your connection and try again."));
  }
  const body = await response.json().catch(() => null);
  if (response.status === 429) throw new Error(both("Demasiadas consultas. Espera un minuto e inténtalo de nuevo.", "Too many requests. Wait a minute and try again."));
  if (!response.ok || !body) throw new Error(body?.error ?? both("Falló el servidor. Inténtalo de nuevo.", "The server failed. Try again."));
  return body as T;
}

export const planTrip = (trip: Trip) =>
  request<Plan>("/api/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(trip),
  });

export const searchPlaces = (query: string, signal: AbortSignal) =>
  request<{ places: Place[] }>(`/api/places?q=${encodeURIComponent(query)}`, { signal }).then((r) => r.places);
