"""Escala única de riesgo de 4 niveles (ISO 22324 + OASIS CAP v1.2)."""
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.risk_scale import (
    NIVELES,
    RISK_SCALE,
    campaign_risk_level,
    cap_severity,
    frost_risk_level,
    max_level,
)


@pytest.mark.parametrize(
    ("prob", "tmin", "expected"),
    [
        (10.0, 5.0, "BAJO"),
        (24.9, 0.1, "BAJO"),
        (25.0, 3.0, "MODERADO"),
        (5.0, 0.0, "MODERADO"),
        (50.0, 2.0, "ALTO"),
        (5.0, -2.0, "ALTO"),
        (75.0, 1.0, "CRITICO"),
        (5.0, -4.0, "CRITICO"),
        (None, None, "BAJO"),
    ],
)
def test_frost_risk_level_thresholds(prob, tmin, expected) -> None:
    assert frost_risk_level(prob, tmin) == expected


def test_levels_map_one_to_one_to_iso22324_colours_and_cap_severity() -> None:
    assert NIVELES == ("BAJO", "MODERADO", "ALTO", "CRITICO")
    assert [RISK_SCALE[n]["color_iso22324"] for n in NIVELES] == ["verde", "amarillo", "naranja", "rojo"]
    assert [cap_severity(n) for n in NIVELES] == ["Minor", "Moderate", "Severe", "Extreme"]
    assert max_level("BAJO", "ALTO", "MODERADO") == "ALTO"
    assert campaign_risk_level(80) == "CRITICO" and campaign_risk_level(20) == "BAJO"


def test_risk_scale_endpoint_publishes_the_scale() -> None:
    body = TestClient(app).get("/api/v1/escala-riesgo").json()
    assert [n["nivel"] for n in body["niveles"]] == list(NIVELES)
    assert all(n["color_hex"].startswith("#") for n in body["niveles"])


def test_scale_maps_to_senamhi_warning_levels() -> None:
    assert [RISK_SCALE[n]["nivel_aviso"] for n in NIVELES] == [1, 2, 3, 4]
    assert "rojo SENAMHI" in RISK_SCALE["CRITICO"]["equivalente_senamhi"]
