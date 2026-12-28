import type { Checkpoint } from "./api";
import { both } from "./text";

export const LEVELS = [
  { es: "Bajo", en: "Low", color: "#3f9d78" },
  { es: "Moderado", en: "Moderate", color: "#eec02f" },
  { es: "Alto", en: "High", color: "#ee7f22" },
  { es: "Severo", en: "Severe", color: "#cf2e2e" },
  { es: "No viajar", en: "No Travel", color: "#571b63" },
] as const;

export const levelName = (level: number) => both(LEVELS[level].es, LEVELS[level].en);

export function describe(c: Checkpoint): string {
  return both(
    `Viento ${c.wind_mph} mph, lluvia ${c.rain_in_hr} in/h, nieve ${c.snow_in_hr} in/h`,
    `Wind ${c.wind_mph} mph, rain ${c.rain_in_hr} in/hr, snow ${c.snow_in_hr} in/hr`,
  );
}

export function duration(hours: number): string {
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const clock = new Intl.DateTimeFormat("es-US", { hour: "numeric", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat("es-US", {
  weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const shortDay = new Intl.DateTimeFormat("es-US", { weekday: "short" });
export const formatClock = (unix: number) => clock.format(unix * 1000);
export const formatDayClock = (unix: number) => `${shortDay.format(unix * 1000)} ${formatClock(unix)}`;
export const formatMoment = (unix: number) => dayAndClock.format(unix * 1000);
