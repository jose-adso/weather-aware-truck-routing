import { memo, useState } from "react";
import type { Place, Trip } from "./api";
import { PlaceInput } from "./PlaceInput";
import { Both, both } from "./text";

const HOUR = 3_600_000;

/** A Date as the local value a datetime-local input expects. */
function toLocalInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const nextHour = () => new Date(Math.ceil(Date.now() / HOUR) * HOUR);

type Props = { busy: boolean; onSubmit: (trip: Trip) => void };

export const TripForm = memo(function TripForm({ busy, onSubmit }: Props) {
  const [origin, setOrigin] = useState<Place | null>({ label: "Sacramento, California, US", lon: -121.4944, lat: 38.5816 });
  const [destination, setDestination] = useState<Place | null>({ label: "Salt Lake City, Utah, US", lon: -111.891, lat: 40.7608 });
  const [departure, setDeparture] = useState(() => toLocalInput(nextHour()));
  const [load, setLoad] = useState("42000");
  const [interval, setInterval] = useState(25);
  const [error, setError] = useState("");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!origin || !destination) {
      setError(both("Elige el origen y el destino de las sugerencias.", "Pick the origin and the destination from the suggestions."));
      return;
    }
    setError("");
    onSubmit({
      origin,
      destination,
      departure: new Date(departure).toISOString(),
      load_lb: Number(load),
      interval_mi: interval,
    });
  }

  return (
    <form className="trip" onSubmit={submit}>
      <PlaceInput label={{ es: "Origen", en: "Origin" }} value={origin} onChange={setOrigin} />
      <PlaceInput label={{ es: "Destino", en: "Destination" }} value={destination} onChange={setDestination} />
      <div className="pair">
        <div className="field">
          <label htmlFor="departure"><Both es="Salida (tu hora)" en="Departure, your time" /></label>
          <input
            id="departure"
            type="datetime-local"
            required
            min={toLocalInput(new Date(Date.now() - HOUR))}
            max={toLocalInput(new Date(Date.now() + 10 * 24 * HOUR))}
            value={departure}
            onChange={(e) => setDeparture(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="load"><Both es="Carga (lb)" en="Load weight" /></label>
          <input id="load" type="number" required min={0} max={150000} step={1} value={load} onChange={(e) => setLoad(e.target.value)} />
        </div>
      </div>
      <div className="submit-row">
        <fieldset className="segmented">
          <legend><Both es="Revisar el clima cada" en="Check weather every" /></legend>
          {[10, 25, 50].map((miles) => (
            <label key={miles}>
              <input type="radio" name="interval" checked={interval === miles} onChange={() => setInterval(miles)} />
              <span>{miles} mi</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={busy}>{busy ? <Both es="Comparando…" en="Comparing…" /> : <Both es="Comparar rutas" en="Compare routes" />}</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
});
