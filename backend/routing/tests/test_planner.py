from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from django.core.cache import cache
from django.test import SimpleTestCase

from routing import planner
from routing.providers import Forecast, NoRouteError, Path, UpstreamError, _to_forecast

T0 = 1_800_000_000 // 3600 * 3600


def route(no_travel=0, severe=0, high=0, average=0.0, hours=10.0):
    return {
        "id": "A",
        "miles_by_level": [100, 0, high, severe, no_travel],
        "average_risk": average,
        "duration_h": hours,
    }


def straight(a, b, bend=0.0, hours=4.0, n=200):
    """A synthetic path from a to b that bulges sideways by `bend` degrees."""
    points = [
        (a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n + bend * 4 * (i / n) * (1 - i / n))
        for i in range(n + 1)
    ]
    miles = [0.0]
    for p, q in zip(points, points[1:]):
        miles.append(miles[-1] + planner.distance_mi(p, q))
    return Path(points, miles, [hours * m / miles[-1] for m in miles])


class RecommendationTests(SimpleTestCase):
    def best(self, *routes):
        return min(routes, key=planner.preference)

    def test_order_of_the_criteria(self):
        cases = [
            (route(severe=1, hours=20), route(severe=2, high=0, hours=5)),
            (route(high=1, average=0.9), route(high=2, average=0.1)),
            (route(average=0.1, hours=20), route(average=0.2, hours=5)),
            (route(hours=5), route(hours=6)),
        ]
        for winner, loser in cases:
            self.assertIs(self.best(loser, winner), winner)

    def test_no_travel_loses_to_any_open_route(self):
        open_route = route(severe=300, hours=40)
        self.assertIs(self.best(route(no_travel=1), open_route), open_route)

    def test_no_recommendation_when_everything_is_blocked(self):
        result = planner.recommend([route(no_travel=5), route(no_travel=9)])
        self.assertIsNone(result["route_id"])

    def test_reason_names_the_deciding_criterion(self):
        result = planner.recommend([route(severe=0, high=5), route(severe=12, high=0)])
        self.assertIn("menos millas de riesgo Severo que la ruta B: 0 mi contra 12 mi", result["reason"])
        self.assertIn("fewer Severe miles than route B: 0 mi against 12 mi", result["reason"])


class CheckpointTests(SimpleTestCase):
    def test_marks_include_both_ends(self):
        self.assertEqual(planner.checkpoint_miles(55, 25), [0, 25, 50, 55])
        self.assertEqual(planner.checkpoint_miles(50, 25), [0, 25, 50])
        self.assertEqual(planner.checkpoint_miles(6, 25), [0, 6])

    def test_covered_miles_add_up_to_the_route(self):
        covered = planner.covered_miles([0, 25, 50, 55])
        self.assertEqual(covered, [12.5, 25, 15, 2.5])
        self.assertEqual(sum(covered), 55)


class ForecastTests(SimpleTestCase):
    forecast = Forecast([T0, T0 + 3600, T0 + 7200], [10, 20, 40], [0.1, 0.2, 0.3], [0, 1, 2])

    def test_wind_is_interpolated(self):
        self.assertEqual(self.forecast.at(T0 + 5400).wind_mph, 30)

    def test_rain_and_snow_use_the_hour_that_contains_the_moment(self):
        weather = self.forecast.at(T0 + 60)
        self.assertEqual((weather.rain_in_hr, weather.snow_in_hr), (0.2, 1))

    def test_missing_values_are_an_error_not_calm_weather(self):
        with self.assertRaises(UpstreamError):
            _to_forecast({"time": [T0], "wind_speed_10m": [None], "rain": [0], "showers": [0], "snowfall": [0]})


class FindPathsTests(SimpleTestCase):
    a, b = (-90.0, 40.0), (-86.0, 40.0)

    def test_builds_three_distinct_routes_from_one(self):
        def osrm(stops, alternatives=0):
            bend = 0 if len(stops) == 2 else stops[1][1] - 40.0
            return [straight(self.a, self.b, bend, hours=4 + abs(bend))]

        with patch.object(planner, "fetch_paths", osrm):
            paths = planner.find_paths(self.a, self.b)
        self.assertEqual(len(paths), 3)
        self.assertEqual(len({round(p.points[100][1], 2) for p in paths}), 3)

    def test_near_duplicates_are_replaced_by_a_real_alternative(self):
        def osrm(stops, alternatives=0):
            if alternatives:
                return [straight(self.a, self.b), straight(self.a, self.b, 0.01, hours=4.1)]
            return [straight(self.a, self.b, stops[1][1] - 40.0, hours=5)]

        with patch.object(planner, "fetch_paths", osrm):
            paths = planner.find_paths(self.a, self.b)
        self.assertEqual([p.hours[-1] for p in paths], [4, 5, 5])

    def test_out_and_back_detour_is_detected(self):
        out = straight(self.a, self.b)
        there_and_back = Path(
            out.points + out.points[::-1],
            out.miles + [out.miles[-1] * 2 - m for m in out.miles[::-1]],
            out.hours + [8 - h for h in out.hours[::-1]],
        )
        self.assertLess(planner.backtracking(planner.cells_along(out, 2, 40)), 0.03)
        self.assertGreater(planner.backtracking(planner.cells_along(there_and_back, 2, 40)), 0.3)

    def test_unreachable_place(self):
        with patch.object(planner, "fetch_paths", side_effect=NoRouteError):
            with self.assertRaises(planner.TripError):
                planner.find_paths(self.a, self.b)


class PlanEndpointTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.departure = datetime.now(timezone.utc) + timedelta(hours=2)

    def post(self, **changes):
        body = {
            "origin": {"lon": -90, "lat": 40},
            "destination": {"lon": -86, "lat": 40},
            "departure": self.departure.isoformat(),
            "load_lb": 42_000,
            "interval_mi": 25,
        } | changes
        return self.client.post("/api/plan", body, content_type="application/json")

    def test_storm_is_judged_at_arrival_time_not_at_departure(self):
        """The wind only blows two hours after departure: the start is Low, the end is No Travel."""
        def paths(stops, alternatives=0):
            return [straight((-90, 40), (-86, 40), bend) for bend in (0, 1.0, -1.0)]

        def forecasts(cells, start, end):
            hours = int((end - start).total_seconds() // 3600) + 1
            times = [int(start.timestamp()) + i * 3600 for i in range(hours)]
            wind = [50 if t >= self.departure.timestamp() + 7200 else 5 for t in times]
            return {c: Forecast(times, wind, [0] * hours, [0] * hours) for c in cells}

        with patch.object(planner, "fetch_paths", paths), patch.object(planner, "fetch_forecasts", forecasts):
            response = self.post()
        self.assertEqual(response.status_code, 200)
        plan = response.json()
        self.assertEqual(len(plan["routes"]), 3)
        levels = [c["level"] for c in plan["routes"][0]["checkpoints"]]
        self.assertEqual((levels[0], levels[-1]), (0, 4))
        self.assertIsNone(plan["recommendation"]["route_id"])
        self.assertEqual(len(plan["heatmap"]["points"][0]["wind"]), 49)

    def test_bad_input_is_explained(self):
        past = (self.departure - timedelta(days=2)).isoformat()
        for changes in ({"departure": past}, {"load_lb": -1}, {"interval_mi": 7}, {"origin": {}}):
            response = self.post(**changes)
            self.assertEqual(response.status_code, 400, changes)
            self.assertTrue(response.json()["error"])

    def test_upstream_failure_is_reported(self):
        with patch.object(planner, "fetch_paths", side_effect=UpstreamError("Try again.")):
            response = self.post()
        self.assertEqual((response.status_code, response.json()), (502, {"error": "Try again."}))
