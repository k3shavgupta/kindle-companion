"""Weather and air data use independent refreshes and the city's calendar day."""
from pathlib import Path
from unittest.mock import patch
from datetime import datetime, timezone, timedelta
from io import BytesIO
import json
import sys
import unittest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import server as s


class WeatherTest(unittest.TestCase):
    def setUp(self):
        self.instant = datetime(2026, 12, 22, 19, 5, tzinfo=timezone.utc)
        self.daily = {"time": ["2026-12-22", "2026-12-23"],
                      "sunrise": ["2026-12-22T06:52", "2026-12-23T06:53"],
                      "sunset": ["2026-12-22T17:21", "2026-12-23T17:22"]}
        self.forecast = {"current": {"temperature_2m": 18, "is_day": 0, "weather_code": 0},
                         "daily": self.daily, "utc_offset_seconds": 19800}
        for obj in (patch.multiple(s, CFG=dict(s.DEFAULT_CFG, city="Delhi", lat=28.61, lon=77.21), S={}),
                    patch.object(s, "now", return_value=self.instant)):
            obj.start()
            self.addCleanup(obj.stop)

    def report(self, value=250, category="Poor", age=0, **extra):
        stamp = (self.instant - timedelta(seconds=age)).isoformat().replace("+00:00", "Z")
        return dict({"city_name": "Delhi", "state_name": "Delhi", "aqi_value": value,
                     "severity_remark": category, "aqi_pollutant_time": stamp}, **extra)

    def read(self, *records):
        with patch.object(s, "http_get", return_value=json.dumps({"data": records})) as get:
            s.fetch_air()
            self.assertEqual(get.call_args.args[0], "https://cpcb.gov.in/backend/api/air-quality/marquee-data")
        return s.air_reading(self.instant)

    def test_city_category_and_cache(self):
        s.S["air"] = {"location": s.weather_location(), "value": 89, "time": self.instant.timestamp()}
        missing = ("—", "Unavailable")
        self.assertEqual(s.air_reading(self.instant), missing)
        other = self.report(90, "Satisfactory", city_name="New Delhi")
        self.assertEqual(self.read(other), missing)
        self.assertEqual(self.read(self.report(), self.report()), missing)
        for invalid in [self.report(None), self.report(501), self.report(-1), self.report(age=10801),
                        self.report(age=-901), self.report(aqi_pollutant_time="bad"), self.report(category=None)]:
            self.assertEqual(self.read(invalid), missing)
        valid = ("250", "Poor")
        self.assertEqual(self.read(other, self.report()), valid)
        self.assertEqual(self.read(self.report(55, "Satisfactory", age=3600)), valid)
        self.assertEqual(self.read(), valid)
        self.assertEqual(s.air_reading(self.instant + timedelta(seconds=10801)), missing)
        s.CFG["city"] = "Delhi, IN"
        self.assertEqual(s.air_reading(self.instant), valid)
        s.CFG["city"] = "Lucknow"
        self.assertEqual(s.air_reading(self.instant), missing)
        s.CFG.update(city="Delhi", lon=0.1)
        self.assertEqual(s.air_reading(self.instant), missing)

    def test_local_midnight_partial_forecast_and_missing_data(self):
        self.assertEqual(s.solar_time({}, "sunrise", "2026-12-23"), "—")
        self.assertEqual(s.solar_time(self.daily, "sunset", "2026-12-23"), "5:22 PM")
        with patch.object(s, "http_get", return_value=json.dumps(self.forecast)) as get:
            s.fetch_weather()
            self.assertIn("sunrise,sunset", get.call_args.args[0])
        with patch.object(s, "solar_time", wraps=s.solar_time) as solar:
            image = Image.open(BytesIO(s.render("weather", False)))
            self.assertEqual(image.size, (800, 600))
            self.assertEqual([call.args[2] for call in solar.call_args_list], ["2026-12-23"]*2)
        s.S["weather"]["daily"] = {"time": ["2026-12-23"], "sunrise": [None]}
        self.assertTrue(s.render("weather", False))

    def test_outages_and_city_changes(self):
        with patch.object(s, "http_get", side_effect=[json.dumps(self.forecast), TimeoutError()]), \
                patch.object(s, "save"), patch("builtins.print"):
            s.refresh_all()
        self.assertEqual(s.S["weather"]["daily"], self.daily)
        self.assertEqual(s.air_reading(self.instant)[0], "—")
        def move(url, **kwargs):
            s.CFG["lat"] = 1
            return json.dumps({"data": [self.report()]})
        with patch.object(s, "http_get", side_effect=move):
            s.fetch_air()
        self.assertNotIn("air", s.S)
        self.assertTrue(s.render("weather", False))
        s.CFG.update(lat=None, lon=None, city="")
        with patch.object(s, "http_get") as get:
            s.fetch_weather()
            s.fetch_air()
            get.assert_not_called()
