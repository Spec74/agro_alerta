from datetime import date, timedelta

import pandas as pd

from app.services import open_meteo_forecast


def test_fetch_open_meteo_conditions_uses_the_coldest_hour_and_metre_per_second_wind(
    monkeypatch,
) -> None:
    today = date(2026, 12, 7)
    times = []
    temperatures = []
    humidities = []
    cloud_cover = []
    wind_speeds = []
    for offset in range(1, 4):
        target = (today + timedelta(days=offset)).isoformat()
        times.extend([f"{target}T04:00", f"{target}T05:00"])
        temperatures.extend([3.0, 1.0])
        humidities.extend([70, 90])
        cloud_cover.extend([20, 80])
        wind_speeds.extend([1.0, 2.0])

    class Response:
        def raise_for_status(self) -> None:
            return None

        def json(self):
            return {
                "hourly": {
                    "time": times,
                    "temperature_2m": temperatures,
                    "relative_humidity_2m": humidities,
                    "cloud_cover": cloud_cover,
                    "wind_speed_10m": wind_speeds,
                }
            }

    request_params = {}

    def fake_get(url, params, timeout):
        request_params.update(params)
        assert url == open_meteo_forecast.OPEN_METEO_URL
        assert timeout == 12.0
        return Response()

    monkeypatch.setattr(open_meteo_forecast.httpx, "get", fake_get)
    stations = pd.DataFrame(
        [{"estacion_id": "664", "lat": -13.0, "lon": -74.0}]
    )

    forecasts, diagnostic = open_meteo_forecast.fetch_open_meteo_conditions(
        stations,
        today=today,
    )

    assert diagnostic is None
    assert request_params["wind_speed_unit"] == "ms"
    assert request_params["timezone"] == "America/Lima"
    assert forecasts["000664"]["+1d"] == {
        "nwp_tmin_c": 1.0,
        "humidity_pct": 90.0,
        "cloud_cover_pct": 80.0,
        "wind_speed_ms": 2.0,
        "forecast_time": "2026-12-08T05:00",
    }
    assert forecasts["000664"]["+3d"]["nwp_tmin_c"] == 1.0
