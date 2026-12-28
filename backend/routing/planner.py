"""Turns a trip into three routes, their weather risk, a recommendation and a corridor heatmap."""
from bisect import bisect_left
from datetime import timedelta
from itertools import accumulate
from math import ceil, cos, radians

from .geo import MI_PER_DEG, distance_mi, interpolate, point_beside
from .providers import NoRouteError, cell, fetch_forecasts, fetch_paths
from .risk import HIGH, LEVELS, NO_TRAVEL, SEVERE, classify, scores
from .text import both

ROUTES = 3
FORECAST_HOURS = 48
MAX_CHECKPOINTS = 480  # Keeps one plan under Open-Meteo's free per-minute allowance.
MAX_FIELD_POINTS = 110
MAX_LINE_POINTS = 1500
MAX_SHARED = 0.7  # Two routes sharing more road than this are the same choice for a driver.
# Where to pull the route aside: position along the direct line, and offset, both as fractions.
DETOURS = ((0.5, 0.1), (0.5, -0.1), (0.25, -0.1), (0.25, 0.1), (0.5, 0.18), (0.5, -0.18))


class TripError(Exception):
    """The trip cannot be planned. The message is safe to show to the user."""


def plan_trip(origin, destination, departure, load_lb, interval_mi):
    paths = find_paths(origin, destination)
    marks = [checkpoint_miles(path.miles[-1], interval_mi) for path in paths]
    if sum(map(len, marks)) > MAX_CHECKPOINTS:
        wider = "25" if interval_mi == 10 else "50"
        raise TripError(both(
            f"El viaje es muy largo para revisarlo cada {interval_mi} millas. Elige {wider}.",
            f"This trip is too long to check every {interval_mi} miles. Choose {wider}.",
        ))

    stops = [
        [(m, interpolate(p.miles, p.hours, m), point_at(p, m)) for m in miles]
        for p, miles in zip(paths, marks)
    ]
    field_points, half_width = corridor_points(paths)
    start = departure.replace(minute=0, second=0, microsecond=0)
    hours = max(FORECAST_HOURS, ceil(max(p.hours[-1] for p in paths))) + 2
    places = {cell(point) for route in stops for _, _, point in route}
    forecasts = fetch_forecasts(
        sorted(places | {cell(p) for p in field_points}), start, start + timedelta(hours=hours)
    )

    t0 = departure.timestamp()
    routes = [
        build_route(i, path, route_stops, forecasts, t0, load_lb)
        for i, (path, route_stops) in enumerate(zip(paths, stops))
    ]
    routes.sort(key=preference)
    for name, route in zip("ABC", routes):
        route["id"] = name
    return {
        "departure": departure.isoformat(),
        "load_lb": load_lb,
        "interval_mi": interval_mi,
        "routes": routes,
        "recommendation": recommend(routes),
        "heatmap": build_heatmap(field_points, half_width, forecasts, t0, load_lb),
    }


# --- Routes -----------------------------------------------------------------

def find_paths(origin, destination):
    """Three distinct paths. OSRM often knows only one on long trips, so detour through
    points beside the direct line until there are three worth comparing."""
    if distance_mi(origin, destination) < 1:
        raise TripError(both("El origen y el destino son el mismo lugar.", "Origin and destination are the same place."))
    try:
        candidates = fetch_paths([origin, destination], alternatives=3)
    except NoRouteError as error:
        raise TripError(both("No hay carretera entre esos dos lugares.", "There is no road between those two places.")) from error
    candidates.sort(key=lambda p: p.hours[-1])
    fastest = candidates[0].hours[-1]
    size = max(candidates[0].miles[-1] / 150, 0.05)
    chosen, spare = [], []

    def consider(path):
        trail = cells_along(path, size, origin[1])
        shared = max((overlap(trail, other) for _, other in chosen), default=0)
        flawed = path.hours[-1] > fastest * 1.5 or backtracking(trail) >= 0.03
        if flawed or shared > MAX_SHARED:
            spare.append((flawed, shared, path))
        else:
            chosen.append((path, trail))

    for path in candidates:
        consider(path)
    for position, sideways in DETOURS:
        if len(chosen) >= ROUTES:
            break
        try:
            via = point_beside(origin, destination, position, sideways)
            consider(fetch_paths([origin, via, destination])[0])
        except NoRouteError:
            continue
    # Still return three when the road network offers no better alternative.
    spare.sort(key=lambda item: item[:2])
    return ([path for path, _ in chosen] + [path for _, _, path in spare])[:ROUTES]


def cells_along(path, size, reference_lat):
    """The path as a sequence of square cells of `size` miles, to compare shapes.
    Trails are only comparable when they share the same size and reference latitude."""
    k = cos(radians(reference_lat))
    trail, step = [], size / 2
    for i in range(int(path.miles[-1] / step) + 1):
        lon, lat = point_at(path, i * step)
        spot = (round(lon * k * MI_PER_DEG / size), round(lat * MI_PER_DEG / size))
        if not trail or trail[-1] != spot:
            trail.append(spot)
    return trail


def overlap(trail, other):
    """Share of `trail` that runs through (or right beside) the other trail."""
    near = {(x + dx, y + dy) for x, y in other for dx in (-1, 0, 1) for dy in (-1, 0, 1)}
    return sum(spot in near for spot in trail) / len(trail)


def backtracking(trail):
    """Share of the trail that returns to a cell left a while ago: an out-and-back detour."""
    last, repeats = {}, 0
    for i, spot in enumerate(trail):
        if spot in last and i - last[spot] > 4:
            repeats += 1
        last[spot] = i
    return repeats / len(trail)


def point_at(path, mile):
    lons, lats = path.columns
    return interpolate(path.miles, lons, mile), interpolate(path.miles, lats, mile)


# --- Risk along a route -----------------------------------------------------

def checkpoint_miles(total, interval):
    """Origin, every `interval` miles, and the destination."""
    miles = [i * interval for i in range(ceil(total / interval))]
    return [*miles, total]


def covered_miles(marks):
    """Each checkpoint speaks for the road up to halfway to its neighbours."""
    edges = [marks[0], *((a + b) / 2 for a, b in zip(marks, marks[1:])), marks[-1]]
    return [b - a for a, b in zip(edges, edges[1:])]


def build_route(index, path, stops, forecasts, t0, load_lb):
    covered = covered_miles([mile for mile, _, _ in stops])
    by_level = [0.0] * len(LEVELS)
    checkpoints = []
    for (mile, hour, point), miles in zip(stops, covered):
        eta = t0 + hour * 3600
        weather = forecasts[cell(point)].at(eta)
        level, hazard = classify(weather, load_lb)
        by_level[level] += miles
        checkpoints.append({
            "mile": round(mile, 1),
            "covers_mi": round(miles, 2),
            "hours": round(hour, 3),
            "eta": round(eta),
            "lon": round(point[0], 5),
            "lat": round(point[1], 5),
            "wind_mph": round(weather.wind_mph, 1),
            "rain_in_hr": round(weather.rain_in_hr, 2),
            "snow_in_hr": round(weather.snow_in_hr, 2),
            "level": level,
            "hazard": hazard,
        })
    total = path.miles[-1]
    return {
        "id": str(index),
        "distance_mi": round(total, 1),
        "duration_h": round(path.hours[-1], 2),
        "arrival": round(t0 + path.hours[-1] * 3600),
        "average_risk": round(sum(i * m for i, m in enumerate(by_level)) / total, 2),
        "worst_level": max(c["level"] for c in checkpoints),
        "miles_by_level": [round(m, 1) for m in by_level],
        "checkpoints": checkpoints,
        **drawn_line(path, covered),
    }


def drawn_line(path, covered):
    """A thinned line for the map; risk and ETAs were already computed on the full path.

    `line_hours` gives the driving time at each vertex. `line_breaks[i]` is the vertex where
    the stretch covered by checkpoint i begins.
    """
    count = min(MAX_LINE_POINTS, len(path.points))
    vertices = [path.miles[-1] * i / (count - 1) for i in range(count)]
    line = [[round(c, 5) for c in point_at(path, mile)] for mile in vertices]
    starts = [0.0, *accumulate(covered)][:-1]
    return {
        "line": line,
        "line_hours": [round(interpolate(path.miles, path.hours, mile), 3) for mile in vertices],
        "line_breaks": [min(bisect_left(vertices, s), count - 1) for s in starts],
    }


# --- Recommendation ---------------------------------------------------------

def preference(route):
    """No Travel miles disqualify first; then the four criteria of the brief, in order."""
    miles = route["miles_by_level"]
    return (miles[NO_TRAVEL], miles[SEVERE], miles[HIGH], route["average_risk"], route["duration_h"])


CRITERIA = (
    ("menos millas de No viajar", "fewer No Travel miles", lambda v: f"{v:g} mi"),
    ("menos millas de riesgo Severo", "fewer Severe miles", lambda v: f"{v:g} mi"),
    ("menos millas de riesgo Alto", "fewer High miles", lambda v: f"{v:g} mi"),
    ("menor riesgo promedio", "a lower average risk", lambda v: f"{v:.2f}"),
    ("menor tiempo de viaje", "a shorter travel time", lambda v: f"{int(v * 60 + 0.5) // 60}h {int(v * 60 + 0.5) % 60:02d}m"),
)


def recommend(routes):
    """Explain the choice with the first criterion that separates the top two routes."""
    best = routes[0]
    blocked = best["miles_by_level"][NO_TRAVEL] > 0
    if blocked:
        exposed = f"{best['miles_by_level'][NO_TRAVEL]:g} mi"
        reason = both(
            "Todas las rutas cruzan clima de No viajar a la hora en que pasarías. "
            f"Cambia la salida. La ruta A es la menos expuesta ({exposed}).",
            "Every route crosses No Travel weather at the time you would get there. "
            f"Change the departure. Route A is the least exposed ({exposed}).",
        )
        return {"route_id": None, "reason": reason}
    reason = both("Es la única ruta disponible.", "It is the only route available.")
    if len(routes) > 1:
        reason = both("Empata con la ruta B en todos los criterios.", "It ties with route B on every criterion.")
        for (spanish, english, show), ours, theirs in zip(CRITERIA, preference(best), preference(routes[1])):
            if ours != theirs:
                reason = both(
                    f"Tiene {spanish} que la ruta B: {show(ours)} contra {show(theirs)}.",
                    f"It has {english} than route B: {show(ours)} against {show(theirs)}.",
                )
                break
    return {"route_id": best["id"], "reason": reason}


# --- Heatmap ----------------------------------------------------------------

def corridor_points(paths):
    """A lattice of forecast points within `half_width` miles of any route."""
    longest = max(p.miles[-1] for p in paths)
    half_width = min(45.0, max(12.0, longest * 0.08))
    step = half_width * 0.9
    k = cos(radians(sum(p.points[0][1] + p.points[-1][1] for p in paths) / (2 * len(paths))))
    while True:
        lat_step = step / MI_PER_DEG
        lon_step = lat_step / k
        lattice = set()
        reach = half_width + step * 0.5
        span = ceil(reach / step)
        for path in paths:
            for i in range(int(path.miles[-1] / (step / 3)) + 2):
                lon, lat = point_at(path, i * step / 3)
                cx, cy = round(lon / lon_step), round(lat / lat_step)
                for x in range(cx - span, cx + span + 1):
                    for y in range(cy - span, cy + span + 1):
                        if distance_mi((lon, lat), (x * lon_step, y * lat_step)) <= reach:
                            lattice.add((x, y))
        if len(lattice) <= MAX_FIELD_POINTS:
            return [(x * lon_step, y * lat_step) for x, y in sorted(lattice)], half_width
        step *= 1.15


def build_heatmap(points, half_width, forecasts, t0, load_lb):
    field = []
    for lon, lat in points:
        forecast = forecasts[cell((lon, lat))]
        hourly = [scores(forecast.at(t0 + h * 3600), load_lb) for h in range(FORECAST_HOURS + 1)]
        field.append({
            "lon": round(lon, 4),
            "lat": round(lat, 4),
            **{hazard: [round(s[hazard], 2) for s in hourly] for hazard in ("wind", "rain", "snow")},
        })
    return {"half_width_mi": round(half_width, 1), "hours": FORECAST_HOURS, "points": field}
