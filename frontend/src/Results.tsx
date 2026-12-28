import { memo } from "react";
import type { Checkpoint, Plan, Route } from "./api";
import { describe, duration, formatMoment, LEVELS } from "./risk";

type Props = {
  plan: Plan;
  title: string;
  selectedId: string;
  onSelect: (id: string) => void;
  onCheckpoint: (checkpoint: Checkpoint) => void;
};

export const Results = memo(function Results({ plan, title, selectedId, onSelect, onCheckpoint }: Props) {
  const { route_id: bestId, reason } = plan.recommendation;
  const selected = plan.routes.find((r) => r.id === selectedId)!;
  return (
    <>
      <section className={bestId ? "verdict" : "verdict blocked"} aria-live="polite">
        <p className="trip-title">{title}</p>
        <h2>{bestId ? `Take route ${bestId}` : "Do not depart at this time"}</h2>
        <p>{reason}</p>
      </section>
      <ul className="routes" aria-label="Routes, safest first">
        {plan.routes.map((route) => (
          <li key={route.id}>
            <RouteCard route={route} selected={route.id === selectedId} best={route.id === bestId} onSelect={onSelect} />
          </li>
        ))}
      </ul>
      <section>
        <h2>Checkpoints on route {selected.id}</h2>
        <CheckpointTable checkpoints={selected.checkpoints} onPick={onCheckpoint} />
      </section>
    </>
  );
});

function RouteCard({ route, selected, best, onSelect }: { route: Route; selected: boolean; best: boolean; onSelect: (id: string) => void }) {
  const exposed = route.miles_by_level
    .map((miles, level) => ({ miles, level }))
    .filter(({ miles, level }) => level > 0 && miles > 0)
    .reverse();
  return (
    <button type="button" className="route" aria-pressed={selected} onClick={() => onSelect(route.id)}>
      <span className="route-head">
        <span className="badge">{route.id}</span>
        <strong>{duration(route.duration_h)}</strong>
        <span>{Math.round(route.distance_mi).toLocaleString("en-US")} mi</span>
        {best && <span className="best">Recommended</span>}
      </span>
      <RiskStrip route={route} />
      <span className="route-foot">
        <span>
          {exposed.length
            ? exposed.map(({ miles, level }) => `${Math.round(miles) || "<1"} mi ${LEVELS[level].name}`).join(", ")
            : "Low risk all the way"}
        </span>
        <span>Average risk {route.average_risk.toFixed(2)} of 4</span>
        <span>Arrives {formatMoment(route.arrival)}</span>
      </span>
    </button>
  );
}

/** The road unrolled from origin to destination, coloured by the weather met on each stretch. */
function RiskStrip({ route }: { route: Route }) {
  return (
    <span className="strip" role="img" aria-label={`Worst risk on the way: ${LEVELS[route.worst_level].name}`}>
      {route.checkpoints.map((c) => (
        <span key={c.mile} style={{ flexGrow: c.covers_mi, background: LEVELS[c.level].color }} />
      ))}
    </span>
  );
}

function CheckpointTable({ checkpoints, onPick }: { checkpoints: Checkpoint[]; onPick: (c: Checkpoint) => void }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr><th>Mile</th><th>ETA</th><th>Risk</th><th>Wind mph</th><th>Rain in/hr</th><th>Snow in/hr</th></tr>
        </thead>
        <tbody>
          {checkpoints.map((c) => (
            <tr key={c.mile}>
              <td>
                <button type="button" title={describe(c)} aria-label={`Show mile ${Math.round(c.mile)} on the map`} onClick={() => onPick(c)}>
                  {Math.round(c.mile)}
                </button>
              </td>
              <td>{formatMoment(c.eta)}</td>
              <td><RiskTag level={c.level} /></td>
              <td>{c.wind_mph.toFixed(1)}</td>
              <td>{c.rain_in_hr.toFixed(2)}</td>
              <td>{c.snow_in_hr.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RiskTag({ level }: { level: number }) {
  return <span className="tag"><i style={{ background: LEVELS[level].color }} />{LEVELS[level].name}</span>;
}
