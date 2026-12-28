"""Small geometry helpers. Points are (lon, lat), like GeoJSON."""
from bisect import bisect_right
from math import asin, cos, radians, sin, sqrt

EARTH_MI = 3958.8
MI_PER_DEG = 69.0


def distance_mi(a, b):
    lon1, lat1, lon2, lat2 = map(radians, (*a, *b))
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_MI * asin(sqrt(h))


def interpolate(xs, ys, x):
    """Piecewise-linear lookup; xs must be non-decreasing."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    i = bisect_right(xs, x)
    x0, x1 = xs[i - 1], xs[i]
    f = (x - x0) / (x1 - x0)
    return ys[i - 1] + f * (ys[i] - ys[i - 1])


def point_beside(a, b, position, sideways):
    """Point at fraction `position` of a-b, moved sideways by a fraction of its length."""
    k = cos(radians((a[1] + b[1]) / 2))
    dx, dy = (b[0] - a[0]) * k, b[1] - a[1]
    lon = a[0] + (b[0] - a[0]) * position - dy * sideways / k
    return lon, a[1] + dy * position + dx * sideways
