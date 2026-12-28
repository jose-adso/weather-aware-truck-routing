"""Clients for the free, keyless APIs: Photon (places), OSRM (routes), Open-Meteo (weather)."""
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import cached_property
from math import ceil

import requests
from django.core.cache import cache

from .geo import interpolate
from .risk import Weather
from .text import both

PHOTON_URL = "https://photon.komoot.io/api/"
OSRM_URL = "https://router.project-osrm.org/route/v1/driving/"
METEO_URL = "https://api.open-meteo.com/v1/forecast"
HEADERS = {"User-Agent": "weather-aware-truck-routing/1.0"}
METERS_PER_MILE = 1609.344
ROUTING_FAILED = both("Falló el servicio de rutas. Inténtalo de nuevo.", "The routing service failed. Try again.")
TRUCK_MAX_MPH = 65  # OSRM's public server models a car; trucks are commonly governed near 65.


class UpstreamError(Exception):
    """A third-party API failed. The message is safe to show to the user."""


class NoRouteError(Exception):
    """There is no road between the two places."""


@dataclass
class Path:
    points: list  # [(lon, lat)]
    miles: list  # cumulative miles at each point
    hours: list  # cumulative driving hours at each point

    @cached_property
    def columns(self):
        return [p[0] for p in self.points], [p[1] for p in self.points]


def _get(url, params, service, timeout=25):
    try:
        response = requests.get(url, params=params, headers=HEADERS, timeout=timeout)
    except requests.RequestException as error:
        raise UpstreamError(both(
            f"El servicio de {service[0]} no respondió. Inténtalo de nuevo.",
            f"The {service[1]} service did not respond. Try again.",
        )) from error
    if response.status_code == 429:
        raise UpstreamError(both(
            f"El servicio gratuito de {service[0]} está ocupado. Espera un minuto e inténtalo de nuevo.",
            f"The free {service[1]} service is busy. Wait a minute and try again.",
        ))
    return response


# --- Places -----------------------------------------------------------------

def search_places(query):
    key = f"places:{query.lower().encode().hex()[:200]}"
    if (hit := cache.get(key)) is not None:
        return hit
    # Bias towards the centre of the contiguous US without excluding anything else.
    response = _get(
        PHOTON_URL,
        {"q": query, "limit": 6, "lang": "en", "lat": 39.8, "lon": -98.6, "zoom": 4},
        ("direcciones", "address search"),
        timeout=8,
    )
    if not response.ok:
        raise UpstreamError(both(
            "Falló la búsqueda de direcciones. Inténtalo de nuevo.",
            "The address search service failed. Try again.",
        ))
    places = []
    for feature in response.json()["features"]:
        p = feature["properties"]
        street = " ".join(filter(None, (p.get("housenumber"), p.get("street"))))
        parts = [p.get("name") or street, street if p.get("name") else None]
        parts += [p.get("city"), p.get("state"), p.get("countrycode")]
        label = ", ".join(dict.fromkeys(filter(None, parts)))
        if label and label not in {x["label"] for x in places}:
            lon, lat = feature["geometry"]["coordinates"]
            places.append({"label": label, "lon": lon, "lat": lat})
    cache.set(key, places, 24 * 3600)
    return places


# --- Routes -----------------------------------------------------------------

_osrm_lock = threading.Lock()
_osrm_last = 0.0


def fetch_paths(stops, alternatives=0):
    """Ask OSRM for one or more paths through `stops`. Allows one request per second (its policy)."""
    global _osrm_last
    coordinates = ";".join(f"{lon:.5f},{lat:.5f}" for lon, lat in stops)
    key = f"osrm:{coordinates}:{alternatives}"
    if (hit := cache.get(key)) is not None:
        return hit
    with _osrm_lock:
        time.sleep(max(0.0, _osrm_last + 1 - time.monotonic()))
        _osrm_last = time.monotonic()
    params = {
        "alternatives": alternatives or "false",
        "overview": "full",
        "geometries": "geojson",
        "annotations": "duration,distance",
        "continue_straight": "true",
    }
    response = _get(OSRM_URL + coordinates, params, ("rutas", "routing"))
    try:
        body = response.json()
    except ValueError as error:
        raise UpstreamError(ROUTING_FAILED) from error
    if body.get("code") in ("NoRoute", "NoSegment"):
        raise NoRouteError
    if body.get("code") != "Ok":
        raise UpstreamError(ROUTING_FAILED)
    paths = [_to_path(route) for route in body["routes"]]
    cache.set(key, paths, 6 * 3600)
    return paths


def _to_path(route):
    miles, hours = [0.0], [0.0]
    for leg in route["legs"]:
        annotation = leg["annotation"]
        for meters, seconds in zip(annotation["distance"], annotation["duration"]):
            segment = meters / METERS_PER_MILE
            miles.append(miles[-1] + segment)
            hours.append(hours[-1] + max(seconds / 3600, segment / TRUCK_MAX_MPH))
    points = [tuple(c) for c in route["geometry"]["coordinates"]]
    if len(points) != len(miles):
        raise UpstreamError(both(
            "El servicio de rutas devolvió datos incoherentes.",
            "The routing service returned inconsistent data.",
        ))
    return Path(points, miles, hours)


# --- Weather ----------------------------------------------------------------

BATCH = 100
FIELDS = ("wind_speed_10m", "rain", "showers", "snowfall")


@dataclass(frozen=True)
class Forecast:
    """Hourly forecast at one place. `times` are unix seconds."""

    times: list
    wind: list
    rain: list
    snow: list

    def at(self, timestamp):
        # Wind is an instantaneous value, so interpolate it. Rain and snow are totals for the
        # hour that ENDS at each timestamp, so take the bucket that contains this moment.
        hour = ceil((timestamp - self.times[0]) / 3600)
        hour = min(max(hour, 0), len(self.times) - 1)
        return Weather(interpolate(self.times, self.wind, timestamp), self.rain[hour], self.snow[hour])


def cell(point):
    """Snap to 0.1 degrees (~7 mi), close to the forecast's own grid, to share lookups."""
    return round(point[0], 1), round(point[1], 1)


def fetch_forecasts(cells, start, end):
    """Return {cell: Forecast} covering start..end (aware UTC datetimes, whole hours)."""
    window = f"{start:%Y-%m-%dT%H:00}|{end:%Y-%m-%dT%H:00}"
    keys = {c: f"wx:{c[0]}:{c[1]}:{window}" for c in cells}
    cached = cache.get_many(keys.values())
    found = {c: cached[k] for c, k in keys.items() if k in cached}
    missing = [c for c in keys if c not in found]
    batches = [missing[i : i + BATCH] for i in range(0, len(missing), BATCH)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        for batch, forecasts in zip(batches, pool.map(lambda b: _fetch_batch(b, start, end), batches)):
            found.update(zip(batch, forecasts))
    cache.set_many({keys[c]: found[c] for c in missing}, 30 * 60)
    return found


def _fetch_batch(cells, start, end):
    response = _get(
        METEO_URL,
        {
            "latitude": ",".join(str(lat) for _, lat in cells),
            "longitude": ",".join(str(lon) for lon, _ in cells),
            "hourly": ",".join(FIELDS),
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timeformat": "unixtime",
            "timezone": "GMT",
            "start_hour": f"{start:%Y-%m-%dT%H:00}",
            "end_hour": f"{end:%Y-%m-%dT%H:00}",
        },
        ("clima", "weather"),
    )
    if not response.ok:
        raise UpstreamError(both(
            "El servicio de clima rechazó la consulta. Prueba otra hora de salida.",
            "The weather service rejected the request. Try another departure time.",
        ))
    body = response.json()
    return [_to_forecast(entry["hourly"]) for entry in (body if isinstance(body, list) else [body])]


def _to_forecast(hourly):
    # Never treat a gap as calm weather.
    if any(value is None for field in FIELDS for value in hourly[field]):
        raise UpstreamError(both(
            "El pronóstico está incompleto para esas fechas. Elige una salida más cercana.",
            "The forecast is incomplete for those dates. Choose an earlier departure.",
        ))
    rain = [a + b for a, b in zip(hourly["rain"], hourly["showers"])]
    return Forecast(hourly["time"], hourly["wind_speed_10m"], rain, hourly["snowfall"])
