"""Importación de los CSV exportados del portal de estaciones de SENAMHI."""
from datetime import date
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.api.v1 import intelligence as intelligence_api
from app.main import app
from app.services.senamhi_csv import parse_number, parse_senamhi_csv

FIXTURES = Path(__file__).parent / "fixtures" / "senamhi_csv"
STATIONS = pd.read_parquet(Path(__file__).resolve().parents[2] / "intelligence" / "artifacts" / "estaciones.parquet")


def _read(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8-sig")


def test_parse_number_handles_portal_codes() -> None:
    assert parse_number("S/D") is None
    assert parse_number("T", trace=True) == 0.05
    assert parse_number(".8") == 0.8
    assert parse_number("15") == 15.0


@pytest.mark.parametrize(
    ("fixture", "station", "rule", "valid", "rejected"),
    [
        ("wayllapampa_co_202612.csv", "000664", "codigo", 12, 0),
        ("vilcashuaman_co_202612.csv", "000666", "alias_verificado", 12, 0),
        ("coracora_co_202612.csv", "000743", "codigo", 10, 2),
        ("pampa_cangallo_ema_202612.csv", "000665", "alias_verificado", 12, 1),
    ],
)
def test_parses_both_portal_formats(fixture, station, rule, valid, rejected) -> None:
    result = parse_senamhi_csv(_read(fixture), STATIONS)
    assert result["estacion_id"] == station
    assert result["regla_emparejamiento"] == rule
    assert len(result["registros_validos"]) == valid
    assert len(result["rechazados"]) == rejected
    assert all(r["fuente"] == "SENAMHI_REAL" and r["tmin_c"] < r["tmax_c"] for r in result["registros_validos"])


def test_conventional_values_are_read_exactly() -> None:
    first = parse_senamhi_csv(_read("wayllapampa_co_202612.csv"), STATIONS)["registros_validos"][0]
    assert (first["fecha"], first["tmax_c"], first["tmin_c"], first["hr_pct"], first["pp_mm"]) == (
        date(2026, 12, 1), 29.1, 15.0, 72.0, 1.0,
    )


def test_hourly_station_is_aggregated_with_omm_completeness() -> None:
    result = parse_senamhi_csv(_read("pampa_cangallo_ema_202612.csv"), STATIONS)
    first = result["registros_validos"][0]
    assert (first["tmin_c"], first["tmax_c"]) == (9.1, 20.7)  # mín./máx. de las 24 h del 1-dic
    assert result["rechazados"] == [{"fecha": "2026-12-13", "motivo": "Solo 9 h válidas (mínimo 18)"}]


def test_endpoint_previews_without_saving_and_imports_with_key(monkeypatch) -> None:
    monkeypatch.setattr(intelligence_api, "_lima_today", lambda: date(2026, 12, 13))
    monkeypatch.setattr(intelligence_api.settings, "sync_api_key", "clave-prueba")
    saved = []
    monkeypatch.setattr(
        intelligence_api,
        "ingest_senamhi_batch",
        lambda records: saved.extend(records) or {"registros_insertados": len(records), "registros_actualizados": 0},
    )
    client = TestClient(app)
    body = (FIXTURES / "coracora_co_202612.csv").read_bytes()

    preview = client.post("/api/v1/ingest/senamhi-csv", content=body, headers={"Content-Type": "text/csv"})
    assert preview.status_code == 200
    assert preview.json()["modo"] == "VISTA_PREVIA" and saved == []
    assert len(preview.json()["registros_validos"]) == 10

    denied = client.post(
        "/api/v1/ingest/senamhi-csv", params={"confirmar": True}, content=body,
        headers={"Content-Type": "text/csv", "X-Sync-Key": "incorrecta"},
    )
    assert denied.status_code == 401 and saved == []

    imported = client.post(
        "/api/v1/ingest/senamhi-csv", params={"confirmar": True}, content=body,
        headers={"Content-Type": "text/csv", "X-Sync-Key": "clave-prueba"},
    )
    assert imported.status_code == 200
    assert imported.json()["resultado_ingesta"]["registros_insertados"] == 10
    assert {r["estacion_id"] for r in saved} == {"000743"}


def test_endpoint_rejects_rows_outside_the_window_and_unknown_files(monkeypatch) -> None:
    monkeypatch.setattr(intelligence_api, "_lima_today", lambda: date(2027, 3, 1))
    client = TestClient(app)
    late = client.post(
        "/api/v1/ingest/senamhi-csv", content=(FIXTURES / "wayllapampa_co_202612.csv").read_bytes(),
        headers={"Content-Type": "text/csv"},
    ).json()
    assert late["registros_validos"] == []
    assert all("Fuera de la ventana" in r["motivo"] for r in late["rechazados"])

    bad = client.post("/api/v1/ingest/senamhi-csv", content=b"a,b\n1,2\n", headers={"Content-Type": "text/csv"})
    assert bad.status_code == 422
