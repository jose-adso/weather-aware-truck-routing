import { useCallback, useRef, useState } from "react";
import { type Checkpoint, type Plan, planTrip, type Trip } from "./api";
import type { Layer } from "./heatField";
import { Results } from "./Results";
import { LEVELS, formatMoment } from "./risk";
import { RouteMap } from "./RouteMap";
import { TripForm } from "./TripForm";

const LAYERS: [Layer, string][] = [["risk", "Overall"], ["wind", "Wind"], ["rain", "Rain"], ["snow", "Snow"]];

export function App() {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [title, setTitle] = useState("");
  const [selectedId, setSelectedId] = useState("A");
  const [hour, setHour] = useState(0);
  const [layer, setLayer] = useState<Layer>("risk");
  const [focus, setFocus] = useState<Checkpoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const results = useRef<HTMLDivElement>(null);

  const compare = useCallback(async (trip: Trip) => {
    setBusy(true);
    setError("");
    try {
      const next = await planTrip(trip);
      setPlan(next);
      setTitle(`${trip.origin.label} to ${trip.destination.label}`);
      setSelectedId(next.routes[0].id);
      setHour(0);
      setFocus(null);
      results.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const select = useCallback((id: string) => {
    setSelectedId(id);
    setFocus(null);
  }, []);
  // A copy, so picking the same row twice shows it again.
  const pickCheckpoint = useCallback((c: Checkpoint) => {
    setFocus({ ...c });
    setHour(Math.min(c.hours, 48));
  }, []);

  return (
    <div className="layout">
      <main className="panel">
        <header>
          <h1>Clear Haul</h1>
          <p>Compare three routes by the weather you will meet on each one.</p>
        </header>
        <TripForm busy={busy} onSubmit={compare} />
        {error && <p className="error" role="alert">{error}</p>}
        <div ref={results} className={busy ? "results stale" : "results"} aria-busy={busy}>
          {busy && <p className="progress" role="status">Finding routes and the forecast at each arrival time. This takes about 5 to 10 seconds.</p>}
          {plan && <Results plan={plan} title={title} selectedId={selectedId} onSelect={select} onCheckpoint={pickCheckpoint} />}
        </div>
      </main>
      <section className="stage" aria-label="Map">
        <RouteMap plan={plan} selectedId={selectedId} hour={hour} layer={layer} focus={focus} onSelect={select} />
        {plan && (
          <div className="timeline">
            <div className="timeline-head">
              <label htmlFor="hour">
                <strong>{formatMoment(Date.parse(plan.departure) / 1000 + hour * 3600)}</strong>
                <span>{hour === 0 ? "at departure" : `${hour.toFixed(1)} h after departure`}</span>
              </label>
              <fieldset className="segmented small">
                <legend className="sr-only">Heatmap shows</legend>
                {LAYERS.map(([id, name]) => (
                  <label key={id}>
                    <input type="radio" name="layer" checked={layer === id} onChange={() => setLayer(id)} />
                    <span>{name}</span>
                  </label>
                ))}
              </fieldset>
            </div>
            <input
              id="hour" type="range" min={0} max={plan.heatmap.hours} step={0.1} value={hour}
              aria-valuetext={`${hour.toFixed(1)} hours after departure`}
              onChange={(e) => setHour(Number(e.target.value))}
            />
            <div className="ticks" aria-hidden="true">{[0, 12, 24, 36, 48].map((h) => <span key={h}>{h} h</span>)}</div>
            <ul className="legend" aria-label="Risk levels">
              {LEVELS.map(({ name, color }) => <li key={name}><i style={{ background: color }} />{name}</li>)}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
