"""The assessment's risk rules. Pure functions, no I/O.

A hazard is turned into a continuous score whose integer part is the risk level:
0 Low, 1 Moderate, 2 High, 3 Severe, 4 No Travel. Checkpoints use the level, the
heatmap uses the score, so both always agree.
"""
from dataclasses import dataclass

LEVELS = ("low", "moderate", "high", "severe", "no_travel")
LOW, MODERATE, HIGH, SEVERE, NO_TRAVEL = range(5)

# Lower bound of Moderate, High, Severe and No Travel.
WIND_MPH = (25, 35, 45, 55)
RAIN_IN_HR = (0.10, 0.25, 0.50, 1.00)
SNOW_IN_HR = (0.5, 1.0, 2.0, 3.0)


@dataclass(frozen=True)
class Weather:
    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float


def _score(value, bounds, top_inclusive):
    """Interpolate inside each band. The table has wind >=55 but rain >1.00 and snow >3.0."""
    edges = (0, *bounds)
    top = bounds[-1]
    if value > top or (top_inclusive and value == top):
        return NO_TRAVEL + min((value - top) / top, 0.99)
    for level in range(SEVERE, -1, -1):
        if value >= edges[level]:
            fraction = (value - edges[level]) / (edges[level + 1] - edges[level])
            return level + min(fraction, 0.99)
    return 0.0


def wind_score(mph, load_lb):
    score = _score(mph, WIND_MPH, top_inclusive=True)
    level = int(score)
    if level == SEVERE and load_lb > 30_000:
        return score + 1  # 45-54 mph becomes No Travel
    if level == HIGH and load_lb > 40_000:
        return score + 1  # 35-44 mph becomes Severe
    return score


def scores(weather, load_lb):
    return {
        "wind": wind_score(weather.wind_mph, load_lb),
        "rain": _score(weather.rain_in_hr, RAIN_IN_HR, top_inclusive=False),
        "snow": _score(weather.snow_in_hr, SNOW_IN_HR, top_inclusive=False),
    }


def classify(weather, load_lb):
    """Return (level, hazard). The worst hazard decides; hazard is None when all are Low."""
    by_hazard = scores(weather, load_lb)
    hazard = max(by_hazard, key=by_hazard.get)
    level = int(by_hazard[hazard])
    return level, hazard if level > LOW else None
