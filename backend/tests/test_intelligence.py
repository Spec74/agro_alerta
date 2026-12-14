
import json
from datetime import date

import pandas as pd
from fastapi.testclient import TestClient

from app.api.v1 import intelligence as intelligence_api
from app.main import app
from app.services import ml_engine as ml_engine_module
from app.services.ml_engine import AgroIntelligenceEngine


def test_dashboard_omits_observations_without_temperature() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    engine.obs_diaria = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "fecha": "2026-11-29",
                "tmin_c": 4.0,
                "tmax_c": 18.0,
                "pp_mm": 1.0,
            },
            {
                "estacion_id": "000001",
                "fecha": "2026-11-30",
                "tmin_c": float("nan"),
                "tmax_c": float("nan"),
                "pp_mm": float("nan"),
            },
        ]
    )
    engine.obs_diaria["fecha"] = pd.to_datetime(engine.obs_diaria["fecha"])
    engine.estaciones = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "nombre": "Estación de prueba",
                "provincia": "Prueba",
                "distrito": "Prueba",
                "altitud": 2500,
                "lat": -13.0,
                "lon": -74.0,
            }
        ]
    )
    engine._predict_horizons = lambda estacion_id: {
        "+1d": {
            "probabilidad_helada_pct": 60.0,
            "tmin_estimada_c": -1.0,
            "nivel_riesgo": "ALTO",
        }
    }

    dashboard = engine.get_dashboard_summary()

    assert [row["fecha"] for row in dashboard["serie_regional_14d"]] == ["2026-11-29"]
    assert dashboard["serie_regional_14d"][0]["tmax_c"] == 18.0
    assert dashboard["serie_regional_14d"][0]["tmin_c"] == 4.0
    assert dashboard["serie_regional_14d"][0]["pp_mm"] == 1.0
    assert dashboard["kpis"]["estaciones_monitoreadas"] == 1
    assert dashboard["ultimas_alertas"][0]["fecha_emision"] == "2026-11-29"
    assert dashboard["kpis"]["alertas_activas_count"] == 1


def test_prediction_uses_latest_observation_with_temperature() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    engine.obs_diaria = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "fecha": "2026-11-29",
                "tmin_c": 4.0,
                "tmax_c": 18.0,
            },
            {
                "estacion_id": "000001",
                "fecha": "2026-11-30",
                "tmin_c": float("nan"),
                "tmax_c": float("nan"),
            },
        ]
    )
    engine.obs_diaria["fecha"] = pd.to_datetime(engine.obs_diaria["fecha"])
    engine.estaciones = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "nombre": "Estación de prueba",
                "altitud": 2500,
            }
        ]
    )
    engine.riesgo_distrital = pd.DataFrame(
        [
            {
                "distrito_norm": "PRUEBA",
                "provincia_norm": "PRUEBA",
                "estacion_id": "000001",
                "prob_riesgo_campana": 0.2,
            }
        ]
    )
    engine.indices = pd.DataFrame(
        columns=["estacion_id", "dias_helada_0c", "dias_secos_consecutivos", "spi3"]
    )
    engine.reglas = {
        "PAPA": {
            "umbral_helada_c": 0.0,
            "etapas_criticas": [],
            "acciones": {},
        }
    }
    engine._predict_horizons = lambda estacion_id, tmin=None, hr=None: {
        "+1d": {
            "probabilidad_helada_pct": 5.0,
            "tmin_estimada_c": 8.0,
            "nivel_riesgo": "BAJO",
        }
    }

    prediction = engine.predecir_integral("PRUEBA", "PRUEBA", "PAPA")

    assert prediction["ubicacion"]["fecha_base"] == "2026-11-29"
    assert prediction["riesgo_campana"]["campana_evaluada"] == ml_engine_module._current_campaign_label()
    assert prediction["riesgo_campana"]["indicadores_fenologicos"]["tmin_absoluta_c"] == 4.0
def test_dashboard_counts_unique_province_district_pairs() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    engine.obs_diaria = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "fecha": "2026-12-01",
                "tmin_c": 4.0,
                "tmax_c": 18.0,
                "pp_mm": 1.0,
            }
        ]
    )
    engine.obs_diaria["fecha"] = pd.to_datetime(engine.obs_diaria["fecha"])
    engine.estaciones = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "nombre": "Estación de prueba",
                "provincia": "Prueba",
                "distrito": "Prueba",
                "altitud": 2500,
                "lat": -13.0,
                "lon": -74.0,
            }
        ]
    )
    engine.riesgo_distrital = pd.DataFrame(
        [
            {"provincia_norm": "PROVINCIA", "distrito_norm": "DISTRITO A"},
            {"provincia_norm": "PROVINCIA", "distrito_norm": "DISTRITO A"},
            {"provincia_norm": "PROVINCIA", "distrito_norm": "DISTRITO B"},
        ]
    )
    engine._predict_horizons = lambda estacion_id: {
        "+1d": {
            "probabilidad_helada_pct": 5.0,
            "tmin_estimada_c": 8.0,
            "nivel_riesgo": "BAJO",
        }
    }

    dashboard = engine.get_dashboard_summary()

    assert dashboard["kpis"]["distritos_cubiertos"] == 2


def test_gestion_agricola_averages_campaigns_per_district_before_province_totals() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    engine.reglas = {}
    engine.modelo_heladas = {
        "horizontes": {
            "h1": {"mae_tmin": 1.335},
            "h2": {"mae_tmin": 1.574},
            "h3": {"mae_tmin": 1.664},
        }
    }
    engine.riesgo_distrital = pd.DataFrame(
        [
            {
                "provincia_norm": "PROVINCIA A",
                "distrito_norm": "DISTRITO A",
                "sup_sembrada": 100.0,
                "sup_perdida": 10.0,
                "pct_perdida": 10.0,
            },
            {
                "provincia_norm": "PROVINCIA A",
                "distrito_norm": "DISTRITO A",
                "sup_sembrada": 200.0,
                "sup_perdida": 40.0,
                "pct_perdida": 20.0,
            },
            {
                "provincia_norm": "PROVINCIA A",
                "distrito_norm": "DISTRITO B",
                "sup_sembrada": 50.0,
                "sup_perdida": 5.0,
                "pct_perdida": 10.0,
            },
        ]
    )

    gestion = engine.get_gestion_agricola()
    provincia = gestion["estadisticas_provinciales_dra"][0]

    assert len(gestion["catalogo_distritos"]) == 2
    assert provincia["distritos"] == 2
    assert provincia["sup_sembrada_total_ha"] == 200.0
    assert provincia["sup_perdida_total_ha"] == 30.0
    assert provincia["pct_perdida_media"] == 12.5


def test_map_keeps_official_districts_without_dra_metrics(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(ml_engine_module, "ARTIFACTS_DIR", tmp_path)
    (tmp_path / "ayacucho_distrito_centroids.json").write_text(
        json.dumps(
            [
                {
                    "ubigeo": "050101",
                    "provincia_norm": "HUAMANGA",
                    "distrito_norm": "DISTRITO A",
                    "centroide_lat": -13.1,
                    "centroide_lon": -74.2,
                    "altitud_distrito_msnm": 3100,
                },
                {
                    "ubigeo": "050102",
                    "provincia_norm": "HUAMANGA",
                    "distrito_norm": "DISTRITO B",
                    "centroide_lat": -13.2,
                    "centroide_lon": -74.3,
                    "altitud_distrito_msnm": None,
                },
            ]
        ),
        encoding="utf-8",
    )
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    forecast_weather = {
        horizon: {
            "nwp_tmin_c": 1.0,
            "humidity_pct": 50.0,
            "cloud_cover_pct": 0.0,
            "wind_speed_ms": 0.0,
            "forecast_time": "2026-12-08T05:00",
        }
        for horizon in ("+1d", "+2d", "+3d")
    }
    engine._get_nwp_forecasts = lambda: ({"000001": forecast_weather}, None)
    engine.obs_diaria = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "fecha": "2026-12-01",
                "tmin_c": 1.0,
                "tmax_c": 18.0,
                "pp_mm": 0.0,
                "hr_pct": 50.0,
            }
        ]
    )
    engine.estaciones = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "nombre": "Estación de prueba",
                "provincia": "Huamanga",
                "distrito": "Distrito A",
                "altitud": 3000,
                "lat": -13.1,
                "lon": -74.2,
            }
        ]
    )
    engine.topografia = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "ubigeo": None,
                "tipo_entidad": "ESTACION",
                "tpi_500_m": 2.0,
                "tpi_2500_m": 10.0,
                "cad_index": 0.5,
            },
            {
                "estacion_id": None,
                "ubigeo": "050101",
                "nombre": "Distrito A",
                "tipo_entidad": "DISTRITO",
                "lat": -13.1,
                "lon": -74.2,
                "altitud_dem_m": 3100.0,
                "altitud_valle_p10_m": 2900.0,
                "altitud_ladera_p85_m": 3300.0,
                "tpi_500_m": 1.0,
                "tpi_2500_m": 20.0,
                "tpi_valle_p10_m": -20.0,
                "cad_index": 1.0,
                "cad_valle_p90": 1.5,
            },
            {
                "estacion_id": None,
                "ubigeo": "050103",
                "nombre": "Acos Vinchos",
                "tipo_entidad": "DISTRITO",
                "lat": -13.0,
                "lon": -74.0,
                "altitud_dem_m": 3200.0,
                "altitud_valle_p10_m": 3100.0,
                "altitud_ladera_p85_m": 3300.0,
                "tpi_500_m": 1.0,
                "tpi_2500_m": 5.0,
                "tpi_valle_p10_m": -10.0,
                "cad_index": 0.8,
                "cad_valle_p90": 1.2,
            },
        ]
    )
    engine.indices = pd.DataFrame(
        [
            {
                "estacion_id": "000001",
                "campana": "2026-27",
                "mes": 11,
                "spi3": -0.5,
                "dias_secos_consecutivos": 3,
                "dias_helada_0c": 0,
            }
        ]
    )
    engine.riesgo_distrital = pd.DataFrame(
        [
            {
                "provincia_norm": "HUAMANGA",
                "distrito_norm": "DISTRITO A",
                "estacion_id": "000001",
                "sup_sembrada": 100.0,
                "pct_perdida": 10.0,
                "prob_perdida_estimada": 0.1,
            },
            {
                "provincia_norm": "HUAMANGA",
                "distrito_norm": "DISTRITO A",
                "estacion_id": "000001",
                "sup_sembrada": 200.0,
                "pct_perdida": 20.0,
                "prob_perdida_estimada": 0.3,
            },
        ]
    )
    engine.reglas = {}
    engine.modelo_heladas = {
        "horizontes": {
            "h1": {"mae_tmin": 1.335},
            "h2": {"mae_tmin": 1.574},
            "h3": {"mae_tmin": 1.664},
        }
    }
    engine._predict_horizons = lambda estacion_id: {
        horizon: {
            "probabilidad_helada_pct": 10.0,
            "tmin_estimada_c": 2.0,
            "nivel_riesgo": "BAJO",
        }
        for horizon in ("+1d", "+2d", "+3d")
    }

    response = engine.get_datos_mapa(cultivo="papa")

    districts = response["distritos_riesgo"]
    assert response["estaciones"][0]["amplitud_termica_c"] == 17.0
    assert len(response["timeline_steps"]) == 10
    assert response["timeline_steps"][0]["etiqueta"] == "-6d"
    assert response["timeline_steps"][6]["etiqueta"] == "Hoy"
    assert [
        step["mae_c"] for step in response["timeline_steps"][7:]
    ] == [1.33, 1.57, 1.66]
    assert response["modelo_version"] == "Legacy-ExtraTrees-Calibrado-1.3d"
    assert response["intervalos_conformales_disponibles"] is False
    assert response["estaciones"][0]["punto_rocio_c"] is not None
    assert response["estaciones"][0]["indice_radiativo"] == "ALTO"
    assert response["estaciones"][0]["pronostico"]["+1d"]["tmin_p10_c"] is None
    assert response["topografia_disponible"] is True
    assert response["estaciones"][0]["pronostico"]["+1d"]["temp_bulbo_humedo_c"] is not None
    assert response["estaciones"][0]["pronostico"]["+1d"]["fenologia"]["cultivo"].startswith("Papa")
    assert len(response["estaciones"][0]["serie_10d"]) == 10
    assert response["estaciones"][0]["serie_10d"][6]["tmin_c"] == 1.0
    assert response["estaciones"][0]["serie_10d"][6]["prob_helada_pct"] == 0.0
    assert response["estaciones"][0]["serie_10d"][7]["tmin_c"] == 2.0
    assert response["estaciones"][0]["serie_10d"][7]["tmax_c"] is None
    assert response["estaciones"][0]["serie_10d"][7]["pp_mm"] is None
    assert response["estaciones"][0]["serie_10d"][7]["hr_pct"] is None
    assert len(districts) == 3
    assert len({(row["provincia_norm"], row["distrito_norm"]) for row in districts}) == 3
    district_a = next(row for row in districts if row["distrito_norm"] == "DISTRITO A")
    district_b = next(row for row in districts if row["distrito_norm"] == "DISTRITO B")
    district_c = next(row for row in districts if row["distrito_norm"] == "ACOSVINCHOS")
    assert district_a["estacion_id"] == "000001"
    assert district_a["delta_termico_c"] == -0.65
    assert district_a["temperatura_ajustada_por_altitud"] is True
    assert district_a["tmin_actual_c"] == 0.3
    assert district_a["pronostico_topografico"]["+1d"]["tmin_idw_altitudinal_c"] == 1.4
    assert district_a["pronostico_topografico"]["+1d"]["anomalia_topografica_cad_c"] == (
        ml_engine_module._topographic_anomaly(
            20.0,
            1.0,
            forecast_weather["+1d"],
            10.0,
            0.5,
        )
    )
    assert district_a["fondo_valle"]["altitud_valle_p10_m"] == 2900.0
    assert district_a["fondo_valle"]["tpi_valle_p10_m"] == -20.0
    assert district_a["fondo_valle"]["cad_valle_p90"] == 1.5
    assert district_a["ladera_media"]["altitud_ladera_p85_m"] == 3300.0
    assert district_a["ladera_media"]["tpi_2500_m"] == 20.0
    assert district_a["ladera_media"]["cad_index"] == 1.0
    assert district_b["estacion_id"] == "000001"
    assert district_b["delta_termico_c"] == 0.0
    assert district_c["ubigeo"] == "050103"
    assert district_c["datos_dra_disponibles"] is False
    assert district_a["datos_dra_disponibles"] is True
    assert district_a["sup_sembrada_prom_ha"] == 150.0
    assert district_a["prob_riesgo_campana"] == 0.2
    assert district_a["amplitud_termica_c"] == 17.0
    assert district_a["hr_actual_pct"] == 50.0
    assert district_a["riesgo_radiativo"] == "ALTO"
    assert "fondos de valle" in district_a["riesgo_radiativo_explicacion"]
    assert district_a["alerta_fogasa_sac"] is True
    assert "etapa_fenologica_actual" not in district_a  # sin etapas fijas por mes
    assert district_a["sup_en_riesgo_ha"] == 30.0
    assert [action["ventana"] for action in district_a["protocolo_finca"]] == [
        "24-48h antes",
        "6-12h antes (noche)",
        "Post-evento / Manejo de humedad",
    ]
    crop_thresholds = {
        crop["cultivo"]: crop["umbral_critico_c"]
        for crop in district_a["cultivos_vulnerables_detalle"]
    }
    # Tabla 4 (agro_physics.CROP_CONFIG): umbral de alerta de la etapa más sensible.
    assert crop_thresholds["PAPA"] == 1.0   # Floración e inicio tuberización
    assert crop_thresholds["QUINUA"] == -1.0  # Antesis y grano lechoso
    assert district_b["datos_dra_disponibles"] is False
    assert district_b["sup_sembrada_prom_ha"] == 0.0
    assert response["resumen_regional"]["distritos_sin_datos_dra"] == 2
    assert response["resumen_regional"]["sup_sembrada_total_ha"] == 150.0
    assert response["resumen_regional"]["sup_en_riesgo_total_ha"] == 30.0
    json.dumps(response, allow_nan=False)


def test_typical_sowing_date_follows_district_rain_onset() -> None:
    from datetime import date

    from app.services import climatology

    climatology._data = None
    onset = climatology.get_location("050108")["inicio_lluvias"]["fecha_p50"]  # Quinua
    month, day = (int(x) for x in onset.split("-"))
    after = date(2026 if month >= 8 else 2027, month, day)
    assert climatology.typical_sowing_date("050108", after + __import__("datetime").timedelta(days=20)) == after
    # Antes del inicio típico de lluvias aún no hay siembra de la campaña.
    assert climatology.typical_sowing_date("050108", date(2026, 8, 20)) is None
    assert climatology.typical_sowing_date("999999") is None


def test_get_map_route_returns_200(monkeypatch) -> None:
    payload = {
        "estaciones": [],
        "distritos_riesgo": [],
        "resumen_regional": {},
    }
    monkeypatch.setattr(ml_engine_module.ml_engine, "get_datos_mapa", lambda **_: payload)

    response = TestClient(app).get("/api/v1/mapa")

    assert response.status_code == 200
    assert response.json() == payload


def test_get_frost_forecast_route_returns_200_without_frontend_changes(monkeypatch) -> None:
    payload = {
        "modelo_version": "Legacy-ExtraTrees-Calibrado-1.3d",
        "intervalos_conformales_disponibles": False,
        "estaciones": [],
    }
    received = {}
    monkeypatch.setattr(
        ml_engine_module.ml_engine,
        "get_datos_mapa",
        lambda **kwargs: received.update(kwargs) or payload,
    )

    response = TestClient(app).get("/api/v1/prediccion/heladas")

    assert response.status_code == 200
    assert response.json() == payload
    assert received == {"cultivo": "papa", "fecha_siembra": None}


def test_frost_forecast_route_passes_phenology_parameters_and_rejects_unknown_crop(monkeypatch) -> None:
    received = {}
    payload = {
        "estaciones": [
            {"estacion_id": "000664"},
            {"estacion_id": "000665"},
        ],
        "distritos_riesgo": [
            {"estacion_id": "000664"},
            {"estacion_id": "000665"},
        ],
    }
    monkeypatch.setattr(
        ml_engine_module.ml_engine,
        "get_datos_mapa",
        lambda **kwargs: received.update(kwargs) or payload,
    )
    client = TestClient(app)

    response = client.get(
        "/api/v1/prediccion/heladas",
        params={
            "estacion_id": "664",
            "cultivo": "maiz",
            "fecha_siembra": "2026-10-15",
        },
    )

    assert response.status_code == 200
    assert received == {"cultivo": "maiz", "fecha_siembra": date(2026, 10, 15)}
    assert response.json()["estaciones"] == [{"estacion_id": "000664"}]
    assert response.json()["distritos_riesgo"] == [{"estacion_id": "000664"}]
    assert client.get(
        "/api/v1/prediccion/heladas",
        params={"cultivo": "cebolla"},
    ).status_code == 422


def test_topography_loader_normalizes_station_and_ubigeo_identifiers(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(ml_engine_module, "DATA_DIR", tmp_path)
    pd.DataFrame(
        [
            {
                "estacion_id": "664",
                "ubigeo": None,
                "tipo_entidad": "ESTACION",
                "tpi_500_m": 1.0,
                "tpi_2500_m": 2.0,
                "cad_index": 0.5,
            },
            {
                "estacion_id": None,
                "ubigeo": "50101",
                "tipo_entidad": "DISTRITO",
                "tpi_500_m": 1.0,
                "tpi_2500_m": 2.0,
                "cad_index": 0.5,
            },
        ]
    ).to_parquet(tmp_path / "ayacucho_topography_30m.parquet", index=False)
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)

    topography = engine._load_topography()

    assert topography.iloc[0]["estacion_id"] == "000664"
    assert topography.iloc[1]["ubigeo"] == "050101"


def test_frost_type_is_calculated_without_a_selected_crop() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)

    physics = engine._forecast_physics(
        tmin=0.0,
        weather={
            "humidity_pct": 75.0,
            "cloud_cover_pct": 80.0,
            "wind_speed_ms": 1.0,
        },
        altitude_m=3000.0,
        observations=pd.DataFrame(),
        cultivo=None,
        fecha_siembra=None,
        tpi_2500_m=None,
        cad_index=None,
        tpi_ref_m=None,
        cad_ref=None,
    )

    assert physics["temp_bulbo_humedo_c"] is not None
    assert physics["tipo_helada"] == "HELADA_BLANCA"
    assert physics["fenologia"] is None
    assert physics["anomalia_topografica_cad_c"] is None


def test_sync_and_batch_ingest_require_the_sync_key(monkeypatch) -> None:
    monkeypatch.setattr(intelligence_api.settings, "sync_api_key", "test-sync-secret")
    monkeypatch.setattr(
        intelligence_api,
        "ingest_senamhi_batch",
        lambda records: {"estado": "OK", "registros_procesados": len(records)},
    )

    async def sync_stations(motivo: str):
        return {"estado": "OK", "motivo": motivo}

    monkeypatch.setattr(intelligence_api, "sync_all_stations", sync_stations)
    client = TestClient(app)
    payload = {
        "records": [
            {
                "estacion_id": "664",
                "fecha": "2026-12-07",
                "tmin_c": 1.0,
                "tmax_c": 12.0,
                "pp_mm": 0.0,
                "hr_pct": 60.0,
            }
        ]
    }

    assert client.post("/api/v1/sync").status_code == 401
    assert client.post("/api/v1/ingest/batch", json=payload).status_code == 401
    sync_response = client.post(
        "/api/v1/sync",
        headers={"X-Sync-Key": "test-sync-secret"},
    )
    assert sync_response.status_code == 200
    assert sync_response.json() == {"estado": "OK", "motivo": "MANUAL_USUARIO"}
    response = client.post(
        "/api/v1/ingest/batch",
        headers={"X-Sync-Key": "test-sync-secret"},
        json=payload,
    )

    assert response.status_code == 200
    assert response.json() == {"estado": "OK", "registros_procesados": 1}


def test_datasets_reports_counts_by_source_and_senamhi_diagnostic(monkeypatch) -> None:
    observations = pd.DataFrame(
        [
            {"fecha": pd.Timestamp("2026-12-06"), "fuente": "SENAMHI_REAL"},
            {"fecha": pd.Timestamp("2026-12-07"), "fuente": "OPEN_METEO_FALLBACK"},
            {"fecha": pd.Timestamp("2026-12-07"), "fuente": "SENAMHI_REAL"},
        ]
    )
    diagnostic = {
        "estacion_id": "000664",
        "http_status": 403,
        "diagnostico": "HTTP 403; desafío Cloudflare Turnstile detectado",
    }
    monkeypatch.setattr(ml_engine_module.ml_engine, "obs_diaria", observations)
    monkeypatch.setattr(ml_engine_module.ml_engine, "observations_source", "POSTGRESQL")
    monkeypatch.setattr(ml_engine_module.ml_engine, "get_catalogo_datasets", lambda: [])
    monkeypatch.setattr(intelligence_api, "get_senamhi_diagnostics", lambda: [diagnostic])

    response = TestClient(app).get("/api/v1/datasets")

    assert response.status_code == 200
    assert response.json()["conteo_por_fuente"] == {
        "SENAMHI_REAL": 2,
        "OPEN_METEO_FALLBACK": 1,
    }
    assert response.json()["senamhi_diagnostico"] == [diagnostic]
    assert response.json()["fecha_maxima"] == "2026-12-07"


def test_model_features_match_the_saved_estimator_schema() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    engine.obs_diaria = pd.DataFrame(
        [
            {
                "estacion_id": "000664",
                "fecha": pd.Timestamp("2026-12-01") + pd.Timedelta(days=day),
                "tmin_c": float(day),
                "tmax_c": float(day + 10),
                "pp_mm": float(day + 1),
                "hr_pct": 60.0,
            }
            for day in range(5)
        ]
    )
    model_features = [
        "altitud", "tmin_c", "tmax_c", "tmean_c", "hr_pct", "pp_mm", "dtr_c",
        "punto_rocio_c", "margen_rocio_tmin", "vpd_kpa", "api_suelo", "delta_tmin_1d",
        "delta_rocio_1d", "tmin_min_3d", "pp_acum_5d", "tmin_lag1", "tmin_lag2",
        "tmin_lag3", "tmax_lag1", "tmax_lag2", "rocio_lag1", "rocio_lag2", "hr_lag1",
        "dtr_lag1", "sin_doy", "cos_doy", "est_000664", "est_000665", "est_000666",
        "est_000742", "est_000743",
    ]
    engine.modelo_heladas = {"features": model_features}
    engine._get_station_row = lambda station_id: pd.Series(
        {"altitud": 3500.0, "lat": -13.0, "lon": -74.0}
    )

    features, _ = engine._build_features_for_station("664")

    assert set(model_features).issubset(features.columns)
    assert features.iloc[0]["tmin_lag1"] == 3.0
    assert features.iloc[0]["tmin_min_3d"] == 2.0
    assert features.iloc[0]["pp_acum_5d"] == 15.0
    assert features.iloc[0]["est_000664"] == 1.0
    assert features.iloc[0]["est_000665"] == 0.0


def test_predict_horizons_reads_saved_classifier_and_regressor_keys() -> None:
    class Classifier:
        def __init__(self, probability: float):
            self.probability = probability

        def predict_proba(self, features):
            return [[1.0 - self.probability, self.probability]]

    class Regressor:
        def __init__(self, prediction: float):
            self.prediction = prediction

        def predict(self, features):
            return [self.prediction]

    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    engine.modelo_heladas = {
        "features": ["feature"],
        "horizontes": {
            f"h{horizon}": {
                "clasificador_calibrado": Classifier(horizon / 10),
                "regresor_tmin": Regressor(float(horizon)),
            }
            for horizon in range(1, 4)
        },
    }
    engine._build_features_for_station = lambda *args: (
        pd.DataFrame({"feature": [0.0]}),
        pd.Series({"tmin_c": 4.0}),
    )

    forecasts = engine._predict_horizons("000664")

    assert [forecasts[f"+{horizon}d"]["tmin_estimada_c"] for horizon in range(1, 4)] == [
        1.0,
        2.0,
        3.0,
    ]
    assert [forecasts[f"+{horizon}d"]["probabilidad_helada_pct"] for horizon in range(1, 4)] == [
        10.0,
        20.0,
        30.0,
    ]


def test_model_metrics_match_saved_artifact_values() -> None:
    engine = ml_engine_module.ml_engine

    reported = engine.get_metricas_modelos()["modelo_heladas"]["horizontes"]

    for horizon in range(1, 4):
        stored = engine.modelo_heladas["horizontes"][f"h{horizon}"]
        assert reported[f"h{horizon}"]["mae_tmin_c"] == stored["mae_tmin"]
        assert reported[f"h{horizon}"]["rmse_tmin_c"] == stored["rmse_tmin"]


def test_cached_dashboard_is_copied_and_invalidated_after_observation_reload() -> None:
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)
    calls = []

    def build_dashboard():
        calls.append(len(calls) + 1)
        return {"build": calls[-1]}

    engine._build_dashboard_summary = build_dashboard
    engine._load_observations_df = lambda: pd.DataFrame()
    first = engine.get_dashboard_summary()
    first["mutated"] = True

    assert engine.get_dashboard_summary() == {"build": 1}
    assert calls == [1]

    engine.reload_observations()

    assert engine.get_dashboard_summary() == {"build": 2}
    assert calls == [1, 2]


def test_large_map_response_uses_gzip(monkeypatch) -> None:
    payload = {"payload": "x" * 2048}
    monkeypatch.setattr(ml_engine_module.ml_engine, "get_datos_mapa", lambda **_: payload)

    response = TestClient(app).get(
        "/api/v1/mapa",
        headers={"Accept-Encoding": "gzip"},
    )

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert response.json() == payload
