from django.test import SimpleTestCase

from routing.risk import HIGH, LOW, MODERATE, NO_TRAVEL, SEVERE, Weather, classify, scores


def level(wind=0, rain=0, snow=0, load=0):
    return classify(Weather(wind, rain, snow), load)[0]


class ThresholdTests(SimpleTestCase):
    def test_wind_bands(self):
        cases = {24.9: LOW, 25: MODERATE, 34.9: MODERATE, 35: HIGH, 45: SEVERE, 54.9: SEVERE, 55: NO_TRAVEL}
        for mph, expected in cases.items():
            self.assertEqual(level(wind=mph), expected, mph)

    def test_rain_bands(self):
        cases = {0.09: LOW, 0.10: MODERATE, 0.25: HIGH, 0.50: SEVERE, 1.00: SEVERE, 1.01: NO_TRAVEL}
        for inches, expected in cases.items():
            self.assertEqual(level(rain=inches), expected, inches)

    def test_snow_bands(self):
        cases = {0.4: LOW, 0.5: MODERATE, 1.0: HIGH, 2.0: SEVERE, 3.0: SEVERE, 3.1: NO_TRAVEL}
        for inches, expected in cases.items():
            self.assertEqual(level(snow=inches), expected, inches)

    def test_load_rules(self):
        self.assertEqual(level(wind=45, load=30_000), SEVERE)
        self.assertEqual(level(wind=45, load=30_001), NO_TRAVEL)
        self.assertEqual(level(wind=35, load=40_000), HIGH)
        self.assertEqual(level(wind=35, load=40_001), SEVERE)
        self.assertEqual(level(wind=55, load=0), NO_TRAVEL)
        self.assertEqual(level(wind=34.9, load=80_000), MODERATE)

    def test_load_only_affects_wind(self):
        self.assertEqual(level(rain=0.6, snow=2.5, load=80_000), SEVERE)

    def test_worst_hazard_decides(self):
        self.assertEqual(classify(Weather(26, 0.6, 0), 0), (SEVERE, "rain"))
        self.assertEqual(classify(Weather(5, 0, 0), 0), (LOW, None))

    def test_heatmap_score_agrees_with_checkpoint_level(self):
        for load in (0, 35_000, 45_000):
            for tenth in range(0, 900):
                weather = Weather(tenth / 10, tenth / 500, tenth / 200)
                self.assertEqual(int(max(scores(weather, load).values())), classify(weather, load)[0])
