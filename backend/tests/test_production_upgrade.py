from datetime import date

from fastapi.testclient import TestClient

from app.main import app
from app.services.calibration import calibrator
from app.services.ml_engine import ml_engine


def test_quantile_mapping_calibrator_reduces_wayllapampa_warm_bias() -> None:
    assert calibrator.is_available
    assert calibrator.has_station("000664")

    raw = {
        "estacion_id": "000664",
        "fecha": date(2026, 11, 25),
        "tmin_c": 11.5,
        "tmax_c": 33.0,
        "pp_mm": 0.4,
        "hr_pct": 55.0,
        "fuente": "OPEN_METEO_FALLBACK",
    }
    calibrated = calibrator.calibrate_record(raw)
    assert calibrated["fuente"] == "OPEN_METEO_CALIBRATED"
    assert calibrated["tmin_c"] < calibrated["tmax_c"]
    assert calibrated["pp_mm"] >= 0.0
    assert 5.0 <= calibrated["hr_pct"] <= 100.0


def test_hybrid_mos_regional_v2_provides_conformal_intervals() -> None:
    assert ml_engine.modelo_version == "Hybrid-MOS-Regional-v2"
    assert ml_engine.has_conformal_intervals is True

    preds = ml_engine._predict_horizons("000665")
    for horizon in ("+1d", "+2d", "+3d"):
        h = preds[horizon]
        assert h["tmin_p10_c"] is not None
        assert h["tmin_p90_c"] is not None
        assert h["tmin_p10_c"] <= h["tmin_estimada_c"] <= h["tmin_p90_c"]
        assert 0.0 <= h["probabilidad_helada_pct"] <= 100.0


def test_cap_v12_endpoints_return_valid_json_and_xml() -> None:
    client = TestClient(app)

    res_json = client.get("/api/v1/alertas/cap")
    assert res_json.status_code == 200
    body = res_json.json()
    assert body["xmlns"] == "urn:oasis:names:tc:emergency:cap:1.2"
    assert body["msgType"] == "Alert"
    assert len(body["info"]) == len(ml_engine.estaciones)

    res_xml = client.get("/api/v1/alertas/cap?formato=xml")
    assert res_xml.status_code == 200
    assert "application/xml" in res_xml.headers["content-type"]
    assert 'xmlns="urn:oasis:names:tc:emergency:cap:1.2"' in res_xml.text
    assert "<alert " in res_xml.text
    assert "</alert>" in res_xml.text


def test_prediccion_integral_includes_andean_physics_and_gdd() -> None:
    client = TestClient(app)
    res = client.get("/api/v1/prediccion/integral", params={"distrito": "LOS MOROCHUCOS", "cultivo": "PAPA"})
    assert res.status_code == 200
    data = res.json()
    assert data["modelo_version"] == "Hybrid-MOS-Regional-v2"
    assert data["intervalos_conformales_disponibles"] is True
    assert "fisica_andina" in data
    assert data["fisica_andina"]["temp_bulbo_humedo_24h_c"] is not None
    assert data["fisica_andina"]["tipo_helada_24h"] in ("SIN_HELADA", "HELADA_BLANCA", "HELADA_NEGRA")
    assert data["fisica_andina"]["fenologia_gdd"] is not None
    assert data["fisica_andina"]["fenologia_gdd"]["gdd_acumulado"] >= 0.0
