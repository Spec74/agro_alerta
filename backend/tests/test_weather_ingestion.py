import asyncio
from contextlib import nullcontext
from datetime import date, datetime, timedelta
from pathlib import Path

import pandas as pd
import pytest
import httpx

from app.services import ml_engine as ml_engine_module
from app.services import weather_ingestion as ingestion_module
from app.services.ml_engine import AgroIntelligenceEngine
from app.services.weather_ingestion import (
    LIMA_TZ,
    _parse_float_senamhi,
    _parse_senamhi_html,
    fetch_senamhi_station,
    fetch_open_meteo_station,
    ingest_senamhi_batch,
    sync_all_stations,
    validar_registro_wmo488,
)


@pytest.mark.parametrize(
    ("tmin", "tmax", "precipitation", "humidity"),
    [
        (-25.0, 45.0, 0.0, 0.0),
        (0.0, 1.0, 12.5, 100.0),
        (-1.0, 2.0, 0.0, None),
    ],
)
def test_wmo_qc_accepts_physical_bounds_and_missing_humidity(
    tmin: float,
    tmax: float,
    precipitation: float,
    humidity: float | None,
) -> None:
    assert validar_registro_wmo488(tmin, tmax, precipitation, humidity)


@pytest.mark.parametrize(
    ("tmin", "tmax", "precipitation", "humidity"),
    [
        (1.0, 1.0, 0.0, 50.0),
        (-25.1, 0.0, 0.0, 50.0),
        (0.0, 45.1, 0.0, 50.0),
        (0.0, 1.0, -0.1, 50.0),
        (0.0, 1.0, 0.0, 100.1),
    ],
)
def test_wmo_qc_rejects_invalid_physical_values(
    tmin: float,
    tmax: float,
    precipitation: float,
    humidity: float,
) -> None:
    assert not validar_registro_wmo488(tmin, tmax, precipitation, humidity)


@pytest.mark.parametrize(("raw", "expected"), [("S/D", None), ("---", None), ("", None), ("T", 0.05), ("1,25", 1.25)])
def test_senamhi_parser_normalizes_missing_values_and_trace_precipitation(
    raw: str,
    expected: float | None,
) -> None:
    assert _parse_float_senamhi(raw) == expected


def test_senamhi_daily_html_parser_uses_named_columns_and_trace_rain() -> None:
    html = """
    <table>
      <tr><th>Fecha</th><th>T. Máx. (°C)</th><th>T. Mín. (°C)</th><th>Humedad relativa</th><th>Precipitación (mm)</th></tr>
      <tr><td>2026-12-01</td><td>12.4</td><td>2.1</td><td>S/D</td><td>T</td></tr>
    </table>
    """

    records = _parse_senamhi_html("000664", html)

    assert records == [
        {
            "estacion_id": "000664",
            "fecha": date(2026, 12, 1),
            "tmin_c": 2.1,
            "tmax_c": 12.4,
            "pp_mm": 0.05,
            "hr_pct": None,
            "fuente": "SENAMHI_REAL",
        }
    ]


@pytest.mark.parametrize(("valid_hours", "expected_records"), [(17, 0), (18, 1)])
def test_senamhi_hourly_html_aggregation_requires_eighteen_valid_hours(
    valid_hours: int,
    expected_records: int,
) -> None:
    rows = "".join(
        f"<tr><td>2026-12-01T{hour:02d}:00:00</td><td>{hour - 1}</td><td>60</td><td>0.1</td></tr>"
        for hour in range(valid_hours)
    )
    html = (
        "<table><tr><th>Fecha y hora</th><th>Temperatura</th>"
        "<th>Humedad relativa</th><th>Precipitación</th></tr>"
        f"{rows}</table>"
    )

    records = _parse_senamhi_html("000664", html)

    assert len(records) == expected_records
    if records:
        assert records[0]["tmin_c"] == -1.0
        assert records[0]["tmax_c"] == 16.0
        assert records[0]["pp_mm"] == 1.8
        assert records[0]["hr_pct"] == 60.0


def test_senamhi_http_failure_records_cloudflare_diagnostic_without_browser_retry() -> None:
    requests = []
    errors = []
    diagnostics = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            403,
            content=b'<html><div class="cf-turnstile"></div></html>',
        )

    async def fetch_records():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await fetch_senamhi_station(
                client,
                "000664",
                "202612",
                errors,
                diagnostics,
            )

    records = asyncio.run(fetch_records())

    assert records == []
    assert len(requests) == 3
    assert len(diagnostics) == 3
    assert {item["http_status"] for item in diagnostics} == {403}
    assert all("Cloudflare Turnstile" in item["diagnostico"] for item in diagnostics)
    assert all("HTTP 403" in error for error in errors)


def test_senamhi_batch_accepts_only_valid_recent_real_observations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Database:
        def begin(self):
            return self

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            return False

    persisted = []
    monkeypatch.setattr(ingestion_module, "engine", Database())
    monkeypatch.setattr(
        ingestion_module,
        "_upsert_observation",
        lambda conn, record, updated_at: persisted.append(record) or True,
    )
    monkeypatch.setattr(ml_engine_module.ml_engine, "reload_observations", lambda: None)
    observed_date = datetime.now(LIMA_TZ).date()
    payload = {
        "estacion_id": "664",
        "fecha": observed_date,
        "tmin_c": 1.0,
        "tmax_c": 12.0,
        "pp_mm": 0.05,
        "hr_pct": None,
        "fuente": "SENAMHI_REAL",
    }

    result = ingest_senamhi_batch([payload])

    assert result["registros_insertados"] == 1
    assert persisted[0]["estacion_id"] == "000664"
    assert persisted[0]["fuente"] == "SENAMHI_REAL"
    with pytest.raises(ValueError, match="ventana permitida"):
        ingest_senamhi_batch([{**payload, "fecha": observed_date - timedelta(days=30)}])


def test_open_meteo_uses_georeferenced_thirty_day_fallback() -> None:
    requests = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            json={
                "daily": {
                    "time": ["2026-12-01", "2026-12-02"],
                    "temperature_2m_max": [12.0, 13.0],
                    "temperature_2m_min": [2.0, 3.0],
                    "precipitation_sum": [0.0, 1.0],
                    "relative_humidity_2m_mean": [None, 70.0],
                }
            },
        )

    async def fetch_records():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await fetch_open_meteo_station(
                client,
                "000664",
                -13.1,
                -74.2,
                2470.0,
                date(2026, 12, 2),
                date(2026, 12, 2),
            )

    records = asyncio.run(fetch_records())

    assert len(records) == 1
    assert records[0]["fecha"] == date(2026, 12, 2)
    assert records[0]["fuente"] == "OPEN_METEO_CALIBRATED"
    assert records[0]["hr_pct"] is not None
    assert 0.0 <= records[0]["hr_pct"] <= 100.0
    params = requests[0].url.params
    assert params["elevation"] == "2470.0"
    assert params["past_days"] == "30"
    assert params["timezone"] == "America/Lima"


def test_empty_postgresql_table_does_not_silently_switch_to_parquet(monkeypatch: pytest.MonkeyPatch) -> None:
    class Database:
        def connect(self):
            return nullcontext(object())

    monkeypatch.setattr(ml_engine_module, "db_engine", Database())
    monkeypatch.setattr(
        ml_engine_module.pd,
        "read_sql",
        lambda *args, **kwargs: pd.DataFrame(
            columns=["estacion_id", "fecha", "tmin_c", "tmax_c", "pp_mm", "hr_pct", "fuente"]
        ),
    )
    monkeypatch.setattr(
        ml_engine_module.pd,
        "read_parquet",
        lambda *args, **kwargs: pytest.fail("No debe usarse parquet cuando PostgreSQL responde vacío"),
    )
    engine = AgroIntelligenceEngine.__new__(AgroIntelligenceEngine)

    result = engine._load_observations_df()

    assert result.empty
    assert engine.observations_source == "POSTGRESQL"


def test_seed_imports_only_existing_and_physical_quality_passes(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    class Result:
        def scalar(self):
            return 0

    class Database:
        def __init__(self) -> None:
            self.inserted = []

        def begin(self):
            return self

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            return False

        def execute(self, statement, params=None):
            if isinstance(params, list):
                self.inserted.extend(params)
            return Result()

    historical = pd.DataFrame(
        [
            {
                "estacion_id": "664",
                "fecha": "2026-11-29",
                "tmin_c": 0.0,
                "tmax_c": 1.0,
                "pp_mm": 0.0,
                "hr_pct": None,
                "flag_calidad": "OK",
            },
            {
                "estacion_id": "664",
                "fecha": "2026-11-28",
                "tmin_c": 0.0,
                "tmax_c": 1.0,
                "pp_mm": 0.0,
                "hr_pct": 50.0,
                "flag_calidad": "INCOMPLETO",
            },
            {
                "estacion_id": "664",
                "fecha": "2026-11-27",
                "tmin_c": 0.0,
                "tmax_c": 1.0,
                "pp_mm": None,
                "hr_pct": 50.0,
                "flag_calidad": "OK",
            },
        ]
    )
    (tmp_path / "obs_diaria.parquet").touch()
    database = Database()
    monkeypatch.setattr(ingestion_module, "engine", database)
    monkeypatch.setattr(ingestion_module, "ARTIFACTS_DIR", tmp_path)
    monkeypatch.setattr(ingestion_module.pd, "read_parquet", lambda path: historical)

    result = ingestion_module.init_db_and_seed()

    assert result == {"seeded": True, "rows": 1, "rejected": 2}
    assert database.inserted[0]["estacion_id"] == "000664"
    assert database.inserted[0]["fuente"] == "SENAMHI_HISTORICO"


def test_sync_upserts_recent_observations_and_preserves_senamhi_over_fallback(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    class Result:
        def __init__(self, value=None) -> None:
            self.value = value

        def scalar(self):
            return self.value

        def scalar_one_or_none(self):
            return self.value

    class InMemoryDatabase:
        def __init__(self) -> None:
            self.rows = {}

        def connect(self):
            return self

        def begin(self):
            return self

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            return False

        def execute(self, statement, params=None):
            query = str(statement)
            if "SELECT MAX(fecha) FROM agro_obs_diaria WHERE estacion_id" in query:
                dates = [
                    observed_date
                    for (station_id, observed_date) in self.rows
                    if station_id == params["eid"]
                ]
                return Result(max(dates) if dates else None)
            if "SELECT MAX(fecha) FROM agro_obs_diaria" in query:
                dates = [observed_date for _, observed_date in self.rows]
                return Result(max(dates) if dates else None)
            if "INSERT INTO agro_obs_diaria" in query:
                key = (params["estacion_id"], params["fecha"])
                previous = self.rows.get(key)
                if previous:
                    can_update = (
                        params["fuente"] == "SENAMHI_REAL"
                        or previous["fuente"] == params["fuente"]
                        or (
                            previous["fuente"] == "OPEN_METEO_FALLBACK"
                            and params["fuente"] == "OPEN_METEO_CALIBRATED"
                        )
                    )
                    if not can_update:
                        return Result(None)
                self.rows[key] = dict(params)
                return Result(previous is None)
            return Result()

    class AsyncClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_value, traceback):
            return False

    today = datetime.now(LIMA_TZ).date()
    database = InMemoryDatabase()
    database.rows[("000664", today - timedelta(days=1))] = {
        "estacion_id": "000664",
        "fecha": today - timedelta(days=1),
        "tmin_c": 0.0,
        "tmax_c": 8.0,
        "pp_mm": 1.0,
        "hr_pct": 70.0,
        "fuente": "SENAMHI_HISTORICO",
    }
    primary_enabled = {"value": True}
    stations = pd.DataFrame(
        [
            {
                "estacion_id": "664",
                "nombre": "Estación de prueba",
                "provincia": "Huamanga",
                "distrito": "Ayacucho",
                "lat": -13.1,
                "lon": -74.2,
                "altitud": 2470.0,
            }
        ]
    )

    async def senamhi(client, station_id, year_month, errors, diagnostics=None):
        if primary_enabled["value"] and year_month == today.strftime("%Y%m"):
            return [
                {
                    "estacion_id": station_id,
                    "fecha": today,
                    "tmin_c": 2.0,
                    "tmax_c": 10.0,
                    "pp_mm": 0.0,
                    "hr_pct": None,
                    "fuente": "SENAMHI_REAL",
                }
            ]
        return []

    async def open_meteo(client, station_id, lat, lon, elevation, start_date, end_date, errors):
        return [
            {
                "estacion_id": station_id,
                "fecha": start_date + timedelta(days=offset),
                "tmin_c": 1.0,
                "tmax_c": 9.0,
                "pp_mm": 0.0,
                "hr_pct": None,
                "fuente": "OPEN_METEO_FALLBACK",
            }
            for offset in range((end_date - start_date).days + 1)
            if not primary_enabled["value"] or start_date + timedelta(days=offset) != today
        ]

    monkeypatch.setattr(ingestion_module, "engine", database)
    monkeypatch.setattr(ingestion_module, "ARTIFACTS_DIR", tmp_path)
    monkeypatch.setattr(ingestion_module, "init_db_and_seed", lambda: {"seeded": False, "rows": 0})
    monkeypatch.setattr(ingestion_module.pd, "read_parquet", lambda path: stations)
    monkeypatch.setattr(ingestion_module.httpx, "AsyncClient", AsyncClient)
    monkeypatch.setattr(ingestion_module, "fetch_senamhi_station", senamhi)
    monkeypatch.setattr(ingestion_module, "fetch_open_meteo_station", open_meteo)
    monkeypatch.setattr(ml_engine_module.ml_engine, "reload_observations", lambda: None)

    async def run_syncs():
        initial = await sync_all_stations("TEST")
        primary_enabled["value"] = False
        fallback_only = await sync_all_stations("TEST")
        return initial, fallback_only

    initial, fallback_only = asyncio.run(run_syncs())

    assert initial["estado"] == "OK"
    assert initial["registros_insertados"] == 29
    assert initial["registros_actualizados"] == 0
    assert fallback_only["registros_insertados"] == 0
    assert fallback_only["registros_actualizados"] == 28
    assert len(database.rows) == 30
    assert database.rows[("000664", today - timedelta(days=1))]["fuente"] == "SENAMHI_HISTORICO"
    assert database.rows[("000664", today)]["fuente"] == "SENAMHI_REAL"
