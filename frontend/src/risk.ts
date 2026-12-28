import type { Checkpoint } from "./api";

export const LEVELS = [
  { name: "Low", color: "#3f9d78" },
  { name: "Moderate", color: "#eec02f" },
  { name: "High", color: "#ee7f22" },
  { name: "Severe", color: "#cf2e2e" },
  { name: "No Travel", color: "#571b63" },
] as const;

export function describe(c: Checkpoint): string {
  return `Wind ${c.wind_mph} mph, rain ${c.rain_in_hr} in/hr, snow ${c.snow_in_hr} in/hr`;
}

export function duration(hours: number): string {
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
export const formatClock = (unix: number) => clock.format(unix * 1000);
export const formatMoment = (unix: number) => dayAndClock.format(unix * 1000);
