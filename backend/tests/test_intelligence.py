import pandas as pd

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
