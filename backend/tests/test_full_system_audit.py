"""Pruebas integrales de la auditoría completa (DEM 30 m, física andina, endpoints, ingesta).

Usan el motor real (`ml_engine`) con sus artefactos y el parquet topográfico. Solo se
sustituye el pronóstico NWP de Open-Meteo por valores deterministas distintos por
horizonte, para no depender de la red durante las pruebas.
"""
from __future__ import annotations

import json
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import ml_engine as ml_engine_module
from app.services.agro_physics import (
    CROP_CONFIG,
    classify_frost_type,
    compute_gdd,
    compute_topographic_thermal_offset,
    compute_wet_bulb_temperature,
    evaluate_phenological_risk,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = REPO_ROOT / "backend" / "app" / "data"
TOPO_PARQUET = DATA_DIR / "ayacucho_topography_30m.parquet"
TOPO_META = DATA_DIR / "ayacucho_topography_30m.meta.json"

ESTACIONES_OFICIALES = {
    "000664": 2470.0,
    "000665": 3330.0,
    "000666": 3490.0,
    "000742": 3215.0,
    "000743": 3175.0,
}
HORIZONTES = ("+1d", "+2d", "+3d")

# NWP sintético: noche despejada y en calma, más fría en cada horizonte.
FAKE_NWP = {
    "+1d": {"nwp_tmin_c": 1.5, "humidity_pct": 72.0, "cloud_cover_pct": 10.0, "wind_speed_ms": 1.0},
    "+2d": {"nwp_tmin_c": -0.5, "humidity_pct": 58.0, "cloud_cover_pct": 5.0, "wind_speed_ms": 0.8},
    "+3d": {"nwp_tmin_c": -2.5, "humidity_pct": 40.0, "cloud_cover_pct": 0.0, "wind_speed_ms": 0.5},
}


@pytest.fixture()
def engine_with_fake_nwp(monkeypatch):
    engine = ml_engine_module.ml_engine

    def fake_fetch(estaciones):
        ids = estaciones["estacion_id"].astype(str).str.zfill(6)
        return {sid: {h: dict(v, forecast_time=None) for h, v in FAKE_NWP.items()} for sid in ids}, None

    monkeypatch.setattr(ml_engine_module, "fetch_open_meteo_conditions", fake_fetch)
    monkeypatch.setattr(engine, "_nwp_cache_expires_at", 0.0)
    engine.reload_observations()  # vacía la caché de respuestas
    yield engine
    engine._nwp_cache_expires_at = 0.0
    engine.reload_observations()


# ---------------------------------------------------------------------------
# 1. Topografía DEM 30 m
# ---------------------------------------------------------------------------
def test_topography_parquet_has_5_stations_and_116_districts() -> None:
    topo = pd.read_parquet(TOPO_PARQUET)
    counts = topo["tipo_entidad"].value_counts().to_dict()
    assert counts == {"DISTRITO": 116, "ESTACION": 5}

    stations = topo[topo["tipo_entidad"] == "ESTACION"]
    assert set(stations["estacion_id"]) == set(ESTACIONES_OFICIALES)
    for _, row in stations.iterrows():
        # El DEM debe coincidir con la altitud oficial SENAMHI dentro de ±60 m.
        assert abs(row["altitud_dem_m"] - ESTACIONES_OFICIALES[row["estacion_id"]]) <= 60.0

    districts = topo[topo["tipo_entidad"] == "DISTRITO"]
    assert districts["ubigeo"].is_unique
    assert districts["ubigeo"].str.match(r"^05\d{4}$").all()
    for column in (
        "altitud_dem_m", "tpi_500_m", "tpi_2500_m", "cad_index",
        "altitud_valle_p10_m", "altitud_ladera_p85_m", "tpi_valle_p10_m", "cad_valle_p90",
    ):
        assert districts[column].notna().all(), column
    assert (districts["altitud_valle_p10_m"] <= districts["altitud_ladera_p85_m"]).all()
    assert (districts["cad_valle_p90"] >= districts["cad_index"]).all()

    meta = json.loads(TOPO_META.read_text(encoding="utf-8"))
    assert meta["distritos"] == 116 and meta["estaciones"] == 5


def test_engine_loads_topography_in_memory() -> None:
    engine = ml_engine_module.ml_engine
    assert not engine.topografia.empty
    assert (engine.topografia["tipo_entidad"] == "DISTRITO").sum() == 116
    assert engine._topography_for_station("664")["tpi_2500_m"] is not None


def test_dem_indices_are_float32_and_match_reference_slope() -> None:
    pytest.importorskip("scipy")
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import build_dem_ayacucho_30m as dem

    assert {e["estacion_id"]: e["alt_oficial_m"] for e in dem.ESTACIONES} == ESTACIONES_OFICIALES
    y, x = np.mgrid[0:240, 0:300].astype(np.float32)
    surface = (3000 + 250 * np.sin(x / 40) + 150 * np.cos(y / 35)).astype(np.float32)
    layers = dem.compute_topographic_indices(surface, 30.0, 30.0)
    for name in ("elev", "tpi_500", "tpi_2500", "slope_deg", "cad_index"):
        assert layers[name].dtype == np.float32, name
    gy, gx = np.gradient(surface.astype(np.float64) - np.median(surface), 30.0, 30.0)
    reference = np.degrees(np.arctan(np.hypot(gx, gy)))
    valid = np.isfinite(layers["slope_deg"])
    assert np.abs(layers["slope_deg"][valid] - reference[valid]).max() < 1e-3


# ---------------------------------------------------------------------------
# 2. Física andina
# ---------------------------------------------------------------------------
def test_wet_bulb_is_bounded_and_lower_at_altitude() -> None:
    tw_sea = compute_wet_bulb_temperature(2.0, 40.0, 0.0)
    tw_andes = compute_wet_bulb_temperature(2.0, 40.0, 3500.0)
    assert tw_andes < tw_sea < 2.0  # menor presión -> mayor enfriamiento evaporativo
    assert abs(compute_wet_bulb_temperature(5.0, 100.0, 3000.0) - 5.0) < 0.05
    arr = compute_wet_bulb_temperature(np.array([0.0, -2.0]), np.array([50.0, 80.0]), np.array([3300.0, 3300.0]))
    assert arr.shape == (2,) and (arr <= np.array([0.0, -2.0])).all()


def test_black_vs_white_frost_classification() -> None:
    assert classify_frost_type(5.0, 2.0, 40.0) == "SIN_HELADA"
    tw_dry = compute_wet_bulb_temperature(-1.0, 35.0, 3400.0)
    assert classify_frost_type(-1.0, tw_dry, 35.0) == "HELADA_NEGRA"
    tw_humid = compute_wet_bulb_temperature(-0.5, 85.0, 3400.0)
    assert classify_frost_type(-0.5, tw_humid, 85.0) == "HELADA_BLANCA"


def test_gdd_horizontal_cutoff_and_phenology_for_all_crops() -> None:
    start = date(2026, 10, 15)
    obs = pd.DataFrame(
        {"fecha": [start + timedelta(days=i) for i in range(10)], "tmax_c": 20.0, "tmin_c": 6.0}
    )
    # papa: Tbase 4 -> (20 + 6) / 2 - 4 = 9 °C·d por día
    assert compute_gdd(obs, CROP_CONFIG["papa"], start, start + timedelta(days=9))["gdd"] == pytest.approx(90.0)

    for crop in ("papa", "maiz", "quinua", "cebada", "haba"):
        result = evaluate_phenological_risk(
            obs, crop, start,
            tmin_pronosticada=-2.0, tw_pronosticada=-3.0, rh_pronosticada=40.0,
            hoy=start + timedelta(days=9),
        )
        assert result["tipo_helada"] == "HELADA_NEGRA"
        assert result["nivel_riesgo_fenologico"] in {"BAJO", "MODERADO", "ALTO", "CRITICO"}
        assert {"gdd_acumulado", "etapa_fenologica", "umbral_alerta_lt10_c", "umbral_severo_lt50_c"} <= set(result)

    with pytest.raises(ValueError):
        evaluate_phenological_risk(obs, "invalido", start, tmin_pronosticada=0.0, tw_pronosticada=0.0, rh_pronosticada=50.0)


def test_relative_topographic_offset() -> None:
    same = compute_topographic_thermal_offset(-80.0, 0.6, 0.0, 0.0, tpi_ref_m=-80.0, cad_ref=0.6)
    assert same == 0.0
    valley = compute_topographic_thermal_offset(-150.0, 1.5, 0.0, 0.0, tpi_ref_m=40.0, cad_ref=0.0)
    slope = compute_topographic_thermal_offset(120.0, 0.0, 0.0, 0.0, tpi_ref_m=0.0, cad_ref=0.0)
    cloudy = compute_topographic_thermal_offset(-150.0, 1.5, 100.0, 0.0, tpi_ref_m=40.0, cad_ref=0.0)
    assert -3.5 <= valley < 0.0 < slope <= 1.5
    assert cloudy == 0.0  # con cielo cubierto no hay drenaje catabático


# ---------------------------------------------------------------------------
# 3. Endpoints REST
# ---------------------------------------------------------------------------
def test_frost_forecast_for_wayllapampa_has_three_differentiated_horizons(engine_with_fake_nwp) -> None:
    response = TestClient(app).get(
        "/api/v1/prediccion/heladas", params={"estacion_id": "000664", "cultivo": "papa"}
    )
    assert response.status_code == 200
    body = response.json()
    assert [s["estacion_id"] for s in body["estaciones"]] == ["000664"]
    forecast = body["estaciones"][0]["pronostico"]
    assert set(forecast) == set(HORIZONTES)

    tmins = []
    for horizon in HORIZONTES:
        item = forecast[horizon]
        # campos previos (retrocompatibilidad)
        for legacy in ("probabilidad_helada_pct", "tmin_estimada_c", "nivel_riesgo", "tmin_p10_c", "tmin_p90_c"):
            assert legacy in item, (horizon, legacy)
        assert item["tmin_p10_c"] <= item["tmin_estimada_c"] <= item["tmin_p90_c"]
        # campos físicos nuevos
        assert item["temp_bulbo_humedo_c"] is not None
        assert item["temp_bulbo_humedo_c"] <= item["tmin_estimada_c"] + 0.05
        assert item["tipo_helada"] in {"SIN_HELADA", "HELADA_BLANCA", "HELADA_NEGRA"}
        assert "anomalia_topografica_cad_c" in item
        feno = item["fenologia"]
        assert feno is not None
        assert feno["cultivo"].startswith("Papa")
        for key in ("gdd_acumulado", "etapa_fenologica", "nivel_riesgo_fenologico",
                    "umbral_alerta_lt10_c", "umbral_severo_lt50_c", "tipo_helada", "fecha_siembra"):
            assert key in feno, key
        tmins.append(item["tmin_estimada_c"])
    assert len(set(tmins)) > 1, "los horizontes +24/+48/+72 h deben diferenciarse"


def test_frost_forecast_rejects_invalid_crop_with_422(engine_with_fake_nwp) -> None:
    response = TestClient(app).get(
        "/api/v1/prediccion/heladas", params={"estacion_id": "000664", "cultivo": "invalido"}
    )
    assert response.status_code == 422
    assert "Cultivo no soportado" in response.text


def test_map_returns_116_districts_with_valley_and_slope_scenarios(engine_with_fake_nwp) -> None:
    response = TestClient(app).get("/api/v1/mapa")
    assert response.status_code == 200
    districts = response.json()["distritos_riesgo"]
    assert len(districts) == 116
    keys = {(d["provincia_norm"], d["distrito_norm"]) for d in districts}
    assert len(keys) == 116

    with_profiles = 0
    for district in districts:
        valley, slope = district.get("fondo_valle"), district.get("ladera_media")
        assert valley is not None and slope is not None, district["distrito_norm"]
        if valley["altitud_valle_p10_m"] is None:
            continue
        with_profiles += 1
        assert {"altitud_valle_p10_m", "tpi_valle_p10_m", "cad_valle_p90", "pronostico"} <= set(valley)
        assert {"altitud_ladera_p85_m", "tpi_2500_m", "cad_index", "pronostico"} <= set(slope)
        assert set(valley["pronostico"]) == set(HORIZONTES) == set(slope["pronostico"])
    assert with_profiles == 116


def test_map_rejects_invalid_crop_with_422() -> None:
    assert TestClient(app).get("/api/v1/mapa", params={"cultivo": "cebolla"}).status_code == 422


# ---------------------------------------------------------------------------
# 4. Ingesta SENAMHI (parser del worker Playwright)
# ---------------------------------------------------------------------------
def test_senamhi_parser_handles_latin1_sd_dashes_and_trace() -> None:
    pytest.importorskip("bs4")
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import senamhi_playwright_sync as worker

    today = date.today()
    d1, d2, d3 = (today - timedelta(days=i) for i in (3, 2, 1))
    html = (
        "<table><tr><th>Fecha</th><th>Temperatura Máxima</th><th>Temperatura Mínima</th>"
        "<th>Humedad Relativa</th><th>Precipitación</th></tr>"
        f"<tr><td>{d1:%d/%m/%Y}</td><td>21.4</td><td>-1.2</td><td>55</td><td>T</td></tr>"
        f"<tr><td>{d2:%d/%m/%Y}</td><td>S/D</td><td>2.0</td><td>60</td><td>0.0</td></tr>"
        f"<tr><td>{d3:%d/%m/%Y}</td><td>19.0</td><td>3.1</td><td>---</td><td>4,2</td></tr>"
        "</table>"
    ).encode("latin-1").decode("latin-1")
    records = worker.parse_senamhi_html("664", html)
    by_date = {r["fecha"]: r for r in records}
    assert set(by_date) == {d1.isoformat(), d3.isoformat()}  # S/D en Tmax -> descartado por QC
    assert by_date[d1.isoformat()]["pp_mm"] == 0.05            # traza "T"
    assert by_date[d3.isoformat()]["hr_pct"] is None           # "---"
    assert by_date[d3.isoformat()]["pp_mm"] == 4.2              # coma decimal
    assert all(r["estacion_id"] == "000664" and r["fuente"] == "SENAMHI_REAL" for r in records)


def test_senamhi_worker_fails_fast_without_secrets(monkeypatch) -> None:
    pytest.importorskip("bs4")
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import senamhi_playwright_sync as worker

    monkeypatch.delenv("RAILWAY_BACKEND_URL", raising=False)
    monkeypatch.delenv("SYNC_API_KEY", raising=False)
    monkeypatch.setattr(sys, "argv", ["senamhi_playwright_sync.py"])
    called = []
    monkeypatch.setattr(worker, "extract_with_playwright", lambda **_: called.append(True) or [])
    assert worker.main() == 1
    assert called == []  # no abre Chromium si faltan secretos


def test_map_and_alert_levels_use_the_unified_scale_and_match_cap(engine_with_fake_nwp) -> None:
    from app.services.risk_scale import NIVELES, cap_severity

    client = TestClient(app)
    mapa = client.get("/api/v1/mapa").json()
    assert [n["nivel"] for n in mapa["escala_riesgo"]] == list(NIVELES)
    assert {d["nivel_riesgo_actual"] for d in mapa["distritos_riesgo"]} <= set(NIVELES)
    resumen = mapa["resumen_regional"]
    assert sum(resumen[f"distritos_{n.lower()}"] for n in NIVELES) == resumen["total_distritos"]

    for alerta in client.get("/api/v1/alertas").json()["alertas"]:
        assert alerta["nivel_riesgo"] in NIVELES
        assert alerta["cap_severidad"] == cap_severity(alerta["nivel_riesgo"])


def test_integral_prediction_never_substitutes_another_district(engine_with_fake_nwp) -> None:
    client = TestClient(app)
    # Distrito oficial sin registros DRA: debe usar su propia estación cercana y no inventar el riesgo.
    sin_dra = client.get("/api/v1/prediccion/integral", params={"distrito": "SIVIA", "provincia": "HUANTA"})
    if sin_dra.status_code == 200:
        body = sin_dra.json()
        assert body["riesgo_campana"]["probabilidad_perdida_pct"] is None
        assert body["riesgo_campana"]["datos_dra_disponibles"] is False
    else:
        assert sin_dra.status_code == 404
    assert client.get("/api/v1/prediccion/integral", params={"distrito": "NO EXISTE"}).status_code == 404


def test_crop_thresholds_are_unified_with_table_4(engine_with_fake_nwp) -> None:
    from app.services.agro_physics import CROP_CONFIG, crop_threshold_profile

    # Etapa más sensible de la Tabla 4 del informe.
    expected = {"PAPA": 1.0, "MAIZ AMILACEO": 1.5, "QUINUA": -1.0, "CEBADA": -1.5, "HABA": 0.0}
    for name, threshold in expected.items():
        assert crop_threshold_profile(name)["umbral_helada_c"] == threshold
    # Con GDD conocido se usa la etapa actual (papa, 300 GDD -> Desarrollo vegetativo, -1.0 °C).
    assert crop_threshold_profile("papa", 300.0)["umbral_helada_c"] == -1.0
    assert crop_threshold_profile("TRIGO") is None

    client = TestClient(app)
    catalog = client.get("/api/v1/gestion-agricola").json()["cultivos_priorizados"]
    for name, threshold in expected.items():
        assert catalog[name]["umbral_helada_c"] == threshold
        assert catalog[name]["fenologia_gdd"] is True
        assert len(catalog[name]["etapas"]) == len(CROP_CONFIG[crop_threshold_profile(name)["cultivo_clave"]]["etapas"])
    assert catalog["TRIGO"]["fenologia_gdd"] is False

    pred = client.get("/api/v1/prediccion/integral", params={"distrito": "CHIARA", "cultivo": "PAPA"}).json()
    reco, feno = pred["recomendaciones"], pred["fisica_andina"]["fenologia_gdd"]
    if feno is not None:
        # Predicción y fenología usan el mismo umbral de la etapa actual.
        assert reco["criterio_umbral"] == "etapa_actual"
        assert reco["umbral_helada_c"] == feno["umbral_alerta_lt10_c"]
        assert reco["etapa_referencia"] == feno["etapa_fenologica"]


def test_published_metrics_come_from_artifacts_not_constants() -> None:
    from datetime import date

    from app.services.ml_engine import _current_campaign_label

    metrics_file = REPO_ROOT / "intelligence" / "artifacts" / "metricas_modelo_campana.json"
    saved = json.loads(metrics_file.read_text(encoding="utf-8"))
    body = TestClient(app).get("/api/v1/prediccion/metricas").json()
    campaign = body["modelo_riesgo_campana"]
    assert campaign["roc_auc_loco"] == saved["roc_auc_loco"]
    assert campaign["pod_recall"] == saved["pod_recall"]
    assert campaign["brier_score"] == saved["brier_score"]

    artifact_auc = ml_engine_module.ml_engine.modelo_heladas["horizontes"]["h1"]["roc_auc_helada"]
    dashboard = TestClient(app).get("/api/v1/dashboard").json()
    assert dashboard["kpis"]["precision_modelo_24h_auc"] == round(artifact_auc, 3)

    assert _current_campaign_label(date(2026, 12, 13)) == "Campaña 2026-2027 · Sep-Abr"
    assert _current_campaign_label(date(2027, 3, 1)) == "Campaña 2026-2027 · Sep-Abr"
    assert _current_campaign_label(date(2027, 9, 1)) == "Campaña 2027-2028 · Sep-Abr"


def test_campaign_risk_is_scored_by_the_model_not_a_default() -> None:
    engine = ml_engine_module.ml_engine
    probs = engine.riesgo_distrital["prob_riesgo_campana"]
    assert probs.notna().all()
    assert probs.nunique() > 50  # varía por distrito y campaña; antes era 0.32 fijo
    pred = TestClient(app).get(
        "/api/v1/prediccion/integral", params={"distrito": "CHIARA", "provincia": "HUAMANGA"}
    ).json()
    assert pred["riesgo_campana"]["datos_dra_disponibles"] is True
    assert pred["riesgo_campana"]["probabilidad_perdida_pct"] != 32.0
