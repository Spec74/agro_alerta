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

    def fake_fetch(lat, lon, elevation_m, calibration=None, topo=None, frost_thresholds=None, station_id=None):
        received.update(elevation=elevation_m, topo=topo)
        return {"dias": [], "acumulados": [], "fuente": "test"}

    monkeypatch.setattr(intelligence_api, "fetch_district_ensemble", fake_fetch)
    client = TestClient(app)
    locations = client.get("/api/v1/pronostico/15dias/ubicaciones").json()["ubicaciones"]
    assert sum(1 for loc in locations if loc["tipo"] == "DISTRITO") == 116
    chiara = next(loc for loc in locations if loc["id"] == "050105")

    body = client.get("/api/v1/pronostico/15dias", params={"id": "050105", "escenario": "fondo_valle"}).json()
    assert received["elevation"] == chiara["altitudes_m"]["fondo_valle"]
    # El fondo de valle usa sus descriptores de aire frío relativos a la mediana del distrito.
    assert received["topo"]["cad"] == chiara["topografia"]["fondo_valle"]["cad"]
    assert received["topo"]["cad_ref"] == chiara["topografia"]["mediana"]["cad"]
    client.get("/api/v1/pronostico/15dias", params={"id": "050105", "escenario": "mediana"})
    assert received["topo"] is None
    assert body["ubicacion"]["escenario"] == "fondo_valle"
    assert client.get("/api/v1/pronostico/15dias", params={"id": "999999"}).status_code == 404


def test_endpoint_returns_503_when_the_provider_fails(monkeypatch) -> None:
    def broken(*_args):
        raise RuntimeError("timeout")

    monkeypatch.setattr(intelligence_api, "fetch_district_ensemble", broken)
    assert TestClient(app).get("/api/v1/pronostico/15dias", params={"id": "000664"}).status_code == 503


def test_calibration_threshold_and_amount_factor_are_applied() -> None:
    # 40 miembros con 0.5 mm: crudo cuenta 0 % de días >= 1 mm; con umbral calibrado de 0.3 mm -> 100 %.
    rain = [[0.5] * 14 for _ in range(40)]
    tmin = [[5.0] * 14 for _ in range(40)]
    calibration = {12: {"umbral_modelo_mm": 0.3, "factor_cantidad": 2.0}}
    day = summarize_ensemble(_daily(rain, tmin), calibration)["dias"][0]
    assert day["lluvia"]["prob_ge_1mm_sin_calibrar_pct"] == 0.0
    assert day["lluvia"]["prob_ge_1mm_pct"] == 100.0
    assert day["lluvia"]["mm_p50"] == 1.0  # 0.5 mm x factor 2


def test_valley_floor_is_colder_on_clear_calm_nights() -> None:
    tmin = [[2.0] * 14 for _ in range(40)]
    daily = _daily([[0.0] * 14 for _ in range(40)], tmin)
    for i in range(40):
        daily[f"cloud_cover_mean_member{i:02d}_ecmwf"] = [0.0] * 14
        daily[f"wind_speed_10m_mean_member{i:02d}_ecmwf"] = [0.5] * 14
    valley = {"tpi": -150.0, "cad": 2.0, "tpi_ref": 0.0, "cad_ref": 0.2}
    plain = summarize_ensemble(daily)["dias"][0]["helada"]["tmin_p50_c"]
    cold = summarize_ensemble(daily, topo=valley)["dias"][0]["helada"]["tmin_p50_c"]
    assert cold < plain


def test_climatology_endpoint_serves_location_or_404(monkeypatch) -> None:
    from app.services import climatology

    fake = {
        "fuentes": {"lluvia": "CHIRPS v3"},
        "ubicaciones": {
            "000664": {
                "mensual": [{"mes": 12, "lluvia_mm_p50": 90.0, "calibracion": {"umbral_modelo_mm": 2.5, "factor_cantidad": 0.8}}],
                "inicio_lluvias": {"temporadas": 30, "fecha_p50": "11-20"},
                "heladas": {"anios": 26},
            }
        },
    }
    monkeypatch.setattr(climatology, "_data", fake)
    client = TestClient(app)
    body = client.get("/api/v1/climatologia", params={"id": "000664"}).json()
    assert body["inicio_lluvias"]["fecha_p50"] == "11-20"
    assert climatology.monthly_calibration("000664")[12]["umbral_modelo_mm"] == 2.5
    assert client.get("/api/v1/climatologia", params={"id": "050105"}).status_code == 404


def test_real_climatology_labels_frost_reference_station():
    """Las heladas de un distrito no se extrapolan: vienen de una estación SENAMHI rotulada."""
    from app.services import climatology

    climatology._data = None
    district = climatology.get_location("050101")  # Ayacucho (Huamanga)
    station = climatology.get_location("000664")   # Wayllapampa
    assert district is not None and station is not None
    ref = district["heladas"]["referencia"]
    assert ref["id"] == "000664" and ref["es_propia"] is False
    assert station["heladas"]["referencia"]["es_propia"] is True
    assert [m["prob_helada_dia_pct"] for m in district["mensual"]] == [m["prob_helada_dia_pct"] for m in station["mensual"]]
    # Lluvia sí es propia del distrito (promedio de su polígono CHIRPS).
    assert all(isinstance(m["lluvia_mm_p50"], float) for m in district["mensual"])
    assert "falso_inicio_pct" in district["inicio_lluvias"]


def test_multimodel_bias_correction_and_equal_weights():
    """Un modelo con muchos miembros no domina, y el sesgo de Tmin de cada modelo se corrige."""
    from app.services.ensemble_forecast import summarize_ensemble

    times = ["2026-07-10", "2026-07-11"]
    daily = {"time": times}
    for i in range(40):  # modelo A: 40 miembros, 3 °C más cálido de lo real
        daily[f"temperature_2m_min_member{i:02d}_model_a"] = [2.0, 2.0]
        daily[f"precipitation_sum_member{i:02d}_model_a"] = [0.0, 0.0]
    for i in range(10):  # modelo B: 10 miembros, sin sesgo, todos con helada
        daily[f"temperature_2m_min_member{i:02d}_model_b"] = [-1.0, -1.0]
        daily[f"precipitation_sum_member{i:02d}_model_b"] = [5.0, 5.0]
    raw = summarize_ensemble(daily)
    # Sin calibración, cada modelo pesa 50 %: la helada es 50 % (no 20 % como al contar miembros).
    assert raw["dias"][0]["helada"]["prob_tmin_le_0_pct"] == 50.0
    assert raw["dias"][0]["lluvia"]["prob_ge_1mm_pct"] == 50.0
    calibration = {
        "model_a": {"anual": {"sesgo_tmin_c": 3.0, "umbral_lluvia_mm": 1.0, "factor_lluvia": 1.0}},
        "model_b": {"anual": {"sesgo_tmin_c": 0.0, "umbral_lluvia_mm": 6.0, "factor_lluvia": 0.5}},
    }
    fixed = summarize_ensemble(daily, model_calibration=calibration)
    day = fixed["dias"][0]
    assert day["modelos"] == 2
    assert day["helada"]["prob_tmin_le_0_pct"] == 100.0  # 2 - 3 = -1 °C en el modelo A
    assert day["lluvia"]["prob_ge_1mm_pct"] == 0.0  # 5 mm del modelo B no alcanza su umbral calibrado de 6 mm
