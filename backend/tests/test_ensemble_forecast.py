"""Pronóstico probabilístico a 15 días: cálculo de probabilidades y endpoint (sin red)."""
from fastapi.testclient import TestClient

from app.api.v1 import intelligence as intelligence_api
from app.main import app
from app.services.ensemble_forecast import summarize_ensemble


def _daily(rain_members, tmin_members):
    days = len(rain_members[0])
    daily = {"time": [f"2026-12-{13 + d:02d}" for d in range(days)]}
    for i, series in enumerate(rain_members):
        daily[f"precipitation_sum_member{i:02d}_ecmwf"] = series
    for i, series in enumerate(tmin_members):
        daily[f"temperature_2m_min_member{i:02d}_ecmwf"] = series
    return daily


def test_probabilities_are_member_fractions() -> None:
    # 40 miembros: 30 llueven 5 mm y 10 no llueven; 10 con helada (-1 °C) y 30 a 4 °C.
    rain = [[5.0] * 14 for _ in range(30)] + [[0.0] * 14 for _ in range(10)]
    tmin = [[-1.0] * 14 for _ in range(10)] + [[4.0] * 14 for _ in range(30)]
    result = summarize_ensemble(_daily(rain, tmin))
    day = result["dias"][0]
    assert day["miembros"] == 40
    assert day["lluvia"]["prob_ge_1mm_pct"] == 75.0
    assert day["lluvia"]["prob_ge_10mm_pct"] == 0.0
    assert day["helada"]["prob_tmin_le_0_pct"] == 25.0
    assert day["helada"]["nivel_riesgo"] == "MODERADO"  # 25 % -> amarillo
    # Acumulado semanal por miembro: 30 miembros con 35 mm y 10 con 0 mm.
    week = result["acumulados"][0]
    assert week["mm_p50"] == 35.0 and week["prob_ge_20mm_pct"] == 75.0


def test_days_without_enough_members_are_dropped() -> None:
    rain = [[1.0, None] for _ in range(30)]
    tmin = [[3.0, None] for _ in range(30)]
    result = summarize_ensemble(_daily(rain, tmin))
    assert [d["fecha"] for d in result["dias"]] == ["2026-12-13"]


def test_endpoint_uses_dem_altitude_of_the_requested_scenario(monkeypatch) -> None:
    received = {}

    def fake_fetch(lat, lon, elevation_m):
        received["elevation"] = elevation_m
        return {"dias": [], "acumulados": [], "fuente": "test"}

    monkeypatch.setattr(intelligence_api, "fetch_district_ensemble", fake_fetch)
    client = TestClient(app)
    locations = client.get("/api/v1/pronostico/15dias/ubicaciones").json()["ubicaciones"]
    assert sum(1 for loc in locations if loc["tipo"] == "DISTRITO") == 116
    chiara = next(loc for loc in locations if loc["id"] == "050105")

    body = client.get("/api/v1/pronostico/15dias", params={"id": "050105", "escenario": "fondo_valle"}).json()
    assert received["elevation"] == chiara["altitudes_m"]["fondo_valle"]
    assert body["ubicacion"]["escenario"] == "fondo_valle"
    assert client.get("/api/v1/pronostico/15dias", params={"id": "999999"}).status_code == 404


def test_endpoint_returns_503_when_the_provider_fails(monkeypatch) -> None:
    def broken(*_args):
        raise RuntimeError("timeout")

    monkeypatch.setattr(intelligence_api, "fetch_district_ensemble", broken)
    assert TestClient(app).get("/api/v1/pronostico/15dias", params={"id": "000664"}).status_code == 503
