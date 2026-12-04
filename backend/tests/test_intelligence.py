
import json
import pandas as pd
from fastapi.testclient import TestClient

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
    assert prediction["riesgo_campana"]["campana_evaluada"] == (
        "Campaña vigente (2026-2027 · Sep-Abr)"
    )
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
    engine._predict_horizons = lambda estacion_id: {
        horizon: {
            "probabilidad_helada_pct": 10.0,
            "tmin_estimada_c": 2.0,
            "nivel_riesgo": "BAJO",
        }
        for horizon in ("+1d", "+2d", "+3d")
    }

    response = engine.get_datos_mapa()

    districts = response["distritos_riesgo"]
    assert response["estaciones"][0]["amplitud_termica_c"] == 17.0
    assert len(response["timeline_steps"]) == 10
    assert response["timeline_steps"][0]["etiqueta"] == "-6d"
    assert response["timeline_steps"][6]["etiqueta"] == "Hoy"
    assert [
        step["mae_c"] for step in response["timeline_steps"][7:]
    ] == [1.18, 1.42, 1.61]
    assert len(response["estaciones"][0]["serie_10d"]) == 10
    assert response["estaciones"][0]["serie_10d"][6]["tmin_c"] == 1.0
    assert response["estaciones"][0]["serie_10d"][6]["prob_helada_pct"] == 0.0
    assert response["estaciones"][0]["serie_10d"][7]["tmin_c"] == 2.0
    assert response["estaciones"][0]["serie_10d"][7]["tmax_c"] is None
    assert response["estaciones"][0]["serie_10d"][7]["pp_mm"] is None
    assert response["estaciones"][0]["serie_10d"][7]["hr_pct"] is None
    assert len(districts) == 2
    assert len({(row["provincia_norm"], row["distrito_norm"]) for row in districts}) == 2
    district_a = next(row for row in districts if row["distrito_norm"] == "DISTRITO A")
    district_b = next(row for row in districts if row["distrito_norm"] == "DISTRITO B")
    assert district_a["estacion_id"] == "000001"
    assert district_a["delta_termico_c"] == -0.65
    assert district_a["temperatura_ajustada_por_altitud"] is True
    assert district_a["tmin_actual_c"] == 0.3
    assert district_b["estacion_id"] == "000001"
    assert district_b["delta_termico_c"] == 0.0
    assert district_a["datos_dra_disponibles"] is True
    assert district_a["sup_sembrada_prom_ha"] == 150.0
    assert district_a["prob_riesgo_campana"] == 0.2
    assert district_a["amplitud_termica_c"] == 17.0
    assert district_a["hr_actual_pct"] == 50.0
    assert district_a["riesgo_radiativo"] == "ALTO"
    assert "fondos de valle" in district_a["riesgo_radiativo_explicacion"]
    assert district_a["alerta_fogasa_sac"] is True
    assert district_a["etapa_fenologica_actual"] == ml_engine_module._fenological_stage_for_month(
        ml_engine_module.datetime.now().month
    )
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
    assert crop_thresholds["PAPA"] == 0.0
    assert crop_thresholds["QUINUA"] == -2.0
    assert district_b["datos_dra_disponibles"] is False
    assert district_b["sup_sembrada_prom_ha"] == 0.0
    assert response["resumen_regional"]["distritos_sin_datos_dra"] == 1
    assert response["resumen_regional"]["sup_sembrada_total_ha"] == 150.0
    assert response["resumen_regional"]["sup_en_riesgo_total_ha"] == 30.0
    json.dumps(response, allow_nan=False)


def test_fenological_stage_for_campaign_months() -> None:
    assert ml_engine_module._fenological_stage_for_month(8) == "Preparación y Siembra"
    assert ml_engine_module._fenological_stage_for_month(11) == "Emergencia y Desarrollo Vegetativo"
    assert ml_engine_module._fenological_stage_for_month(1) == "Floración y Tuberización (Crítica)"
    assert ml_engine_module._fenological_stage_for_month(4) == "Maduración y Cosecha"
    assert ml_engine_module._fenological_stage_for_month(7) == "Período entre campañas"


def test_get_map_route_returns_200(monkeypatch) -> None:
    payload = {
        "estaciones": [],
        "distritos_riesgo": [],
        "resumen_regional": {},
    }
    monkeypatch.setattr(ml_engine_module.ml_engine, "get_datos_mapa", lambda: payload)

    response = TestClient(app).get("/api/v1/mapa")

    assert response.status_code == 200
    assert response.json() == payload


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
    monkeypatch.setattr(ml_engine_module.ml_engine, "get_datos_mapa", lambda: payload)

    response = TestClient(app).get(
        "/api/v1/mapa",
        headers={"Accept-Encoding": "gzip"},
    )

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert response.json() == payload
