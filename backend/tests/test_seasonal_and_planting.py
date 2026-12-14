"""Fase 3 (perspectiva por fase ENSO) y fase 4 (asesor de siembra)."""
from datetime import date

from fastapi.testclient import TestClient

from app.main import app
from app.services import climatology, planting_advisor, seasonal_outlook

ONI_TEXT = """ SEAS  YR   TOTAL   ANOM
  JAS 2026  29.12   2.16
  ASO 2026  29.28   2.51
  SON 2026  29.44   2.73
"""
NINO = seasonal_outlook.parse_oni(ONI_TEXT)


def test_parse_oni_classifies_phase():
    assert NINO["temporada"] == "SON" and NINO["anio"] == 2026
    assert NINO["anomalia_c"] == 2.73 and NINO["fase"] == "nino"
    assert seasonal_outlook.enso_phase(-0.7) == "nina"
    assert seasonal_outlook.enso_phase(0.2) == "neutro"


def test_seasonal_outlook_uses_current_phase(monkeypatch):
    climatology._data = None
    monkeypatch.setattr(seasonal_outlook, "current_oni", lambda: NINO)
    body = TestClient(app).get("/api/v1/perspectiva-estacional", params={"id": "050101"}).json()
    assert body["enso"]["fase"] == "nino"
    hist = body["historico"]
    assert hist["fase"] == "nino" and hist["anios"] >= 4
    for month in hist["mensual"]:
        assert month["seco_pct"] + month["normal_pct"] + month["lluvioso_pct"] in (99, 100, 101)
    assert TestClient(app).get("/api/v1/perspectiva-estacional", params={"id": "059999"}).status_code == 404


def test_planting_advice_endpoint(monkeypatch):
    climatology._data = None
    monkeypatch.setattr(seasonal_outlook, "current_oni", lambda: NINO)
    client = TestClient(app)
    body = client.get("/api/v1/asesor-siembra", params={"id": "050101", "cultivo": "papa"}).json()
    assert body["cultivo_clave"] == "papa" and body["base_agua"] == "nino"
    assert len(body["fechas"]) == 30
    assert body["mejor_ventana"]["nivel"] in ("BAJO", "MODERADO", "ALTO", "CRITICO")
    assert client.get("/api/v1/asesor-siembra", params={"id": "050101", "cultivo": "cebolla"}).status_code == 422


def test_higher_field_matures_later_and_can_fail():
    climatology._data = None
    low = planting_advisor.planting_advice("050601", "papa", "nino", date(2026, 9, 1), altitud_m=3430)
    high = planting_advisor.planting_advice("050601", "papa", "nino", date(2026, 9, 1), altitud_m=4140)
    first_low, first_high = low["fechas"][0], high["fechas"][0]
    assert first_low["alcanza_madurez"] is True
    assert first_high["alcanza_madurez"] is False and first_high["riesgo"] == "CRITICO"


def test_dry_sowing_is_riskier_than_after_onset():
    climatology._data = None
    advice = planting_advisor.planting_advice("000666", "quinua", None, date(2026, 8, 15))
    by_date = {r["fecha_siembra"][5:]: r for r in advice["fechas"]}
    assert by_date["09-01"]["seco_10d_pct"] > by_date["12-01"]["seco_10d_pct"]
    assert by_date["09-01"]["riesgo_agua"] in ("ALTO", "CRITICO")
    assert advice["base_agua"] == "todos"


def test_seas5_months_are_flagged_only_with_local_skill(tmp_path, monkeypatch):
    import json

    data = {"inicio": "2026-12", "fuente": "SEAS5", "verificacion": "x", "generado_utc": "x", "ubicaciones": {"050101": {
        "celda": {"lat": -13.0, "lon": -74.0},
        "meses": [
            {"anio": 2027, "mes": 1, "plazo_meses": 2, "prob_seco_pct": 50, "prob_normal_pct": 30, "prob_lluvioso_pct": 20,
             "aciertos_pct": 54, "rpss": 0.12, "anios_verificados": 24},
            {"anio": 2027, "mes": 2, "plazo_meses": 3, "prob_seco_pct": 40, "prob_normal_pct": 30, "prob_lluvioso_pct": 30,
             "aciertos_pct": 33, "rpss": -0.05, "anios_verificados": 24},
        ],
    }}}
    path = tmp_path / "seas5.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(seasonal_outlook, "SEAS5_PATH", path)
    monkeypatch.setattr(seasonal_outlook, "_seas5", None)
    model = seasonal_outlook.model_outlook("050101")
    assert [m["util"] for m in model["meses"]] == [True, False]
    assert seasonal_outlook.model_outlook("059999") is None


def test_regional_forecast_endpoint_and_likelihood_words():
    from app.services import regional_forecast

    assert regional_forecast.likelihood_word(95) == "Muy probable"
    assert regional_forecast.likelihood_word(70) == "Probable"
    assert regional_forecast.likelihood_word(30) == "Posible"
    assert regional_forecast.likelihood_word(5) == "Poco probable"
    client = TestClient(app)
    regional_forecast.set_snapshot(None)
    pending = client.get("/api/v1/pronostico/regional")
    assert pending.status_code == 202 and pending.json()["estado"] == "CALCULANDO"
    regional_forecast.set_snapshot({"generado_utc": "x", "fechas": ["2026-12-14"], "ubicaciones": {"050101": {"id": "050101"}}})
    ready = client.get("/api/v1/pronostico/regional")
    assert ready.status_code == 200 and "050101" in ready.json()["ubicaciones"]
    regional_forecast.set_snapshot(None)


def test_regional_snapshot_survives_restart():
    """El pronóstico regional se guarda en la base de datos y se recupera al reiniciar si es reciente."""
    from datetime import datetime, timedelta, timezone

    from sqlalchemy import create_engine
    from sqlalchemy.pool import StaticPool

    from app.accounts import db
    from app.services import regional_forecast

    previous = (db._engine, db._ready)
    db.set_engine(create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool))
    assert db.init_accounts_db()
    try:
        fresh = {"generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"), "ubicaciones": {"050108": {"id": "050108"}}}
        assert regional_forecast.save_snapshot(fresh)
        regional_forecast.set_snapshot(None)
        age = regional_forecast.load_saved_snapshot()
        assert age is not None and age < 0.1
        assert "050108" in regional_forecast.current()["ubicaciones"]

        old = dict(fresh, generado_utc=(datetime.now(timezone.utc) - timedelta(hours=7)).isoformat(timespec="seconds"))
        assert regional_forecast.save_snapshot(old)
        regional_forecast.set_snapshot(None)
        assert regional_forecast.load_saved_snapshot() is None
        assert regional_forecast.current()["estado"] == "CALCULANDO"
    finally:
        regional_forecast.set_snapshot(None)
        db._engine, db._ready = previous
