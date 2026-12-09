import asyncio
import logging
import math
import os
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
import unicodedata
from zoneinfo import ZoneInfo

import httpx
import pandas as pd
from bs4 import BeautifulSoup
from sqlalchemy import create_engine, text

from app.core.config import get_artifacts_dir
from app.services.calibration import calibrator

logger = logging.getLogger("agroalerta.ingestion")

LIMA_TZ = ZoneInfo("America/Lima")
ARTIFACTS_DIR = get_artifacts_dir()


def get_sync_db_url() -> str:
    raw_db_url = os.getenv("DATABASE_URL", "postgresql+psycopg://agroalerta:agroalerta@db:5432/agroalerta")
    if raw_db_url.startswith("postgres://"):
        raw_db_url = raw_db_url.replace("postgres://", "postgresql+psycopg://", 1)
    elif raw_db_url.startswith("postgresql://"):
        raw_db_url = raw_db_url.replace("postgresql://", "postgresql+psycopg://", 1)
    return raw_db_url
engine = create_engine(get_sync_db_url(), pool_pre_ping=True)
_sync_lock = asyncio.Lock()

_UPSERT_OBSERVATION = text(
    """
    INSERT INTO agro_obs_diaria
        (estacion_id, fecha, tmin_c, tmax_c, pp_mm, hr_pct, fuente, qc_valido, actualizado_en)
    VALUES
        (:estacion_id, :fecha, :tmin_c, :tmax_c, :pp_mm, :hr_pct, :fuente, TRUE, :actualizado_en)
    ON CONFLICT (estacion_id, fecha) DO UPDATE SET
        tmin_c = EXCLUDED.tmin_c,
        tmax_c = EXCLUDED.tmax_c,
        pp_mm = EXCLUDED.pp_mm,
        hr_pct = EXCLUDED.hr_pct,
        fuente = EXCLUDED.fuente,
        qc_valido = TRUE,
        actualizado_en = EXCLUDED.actualizado_en
    WHERE EXCLUDED.fuente = 'SENAMHI_REAL'
       OR agro_obs_diaria.fuente = EXCLUDED.fuente
       OR (
           agro_obs_diaria.fuente = 'OPEN_METEO_FALLBACK'
           AND EXCLUDED.fuente = 'OPEN_METEO_CALIBRATED'
       )
    RETURNING (xmax = 0) AS insertado
    """
)
_INSERT_HISTORY = text(
    """
    INSERT INTO agro_obs_diaria
        (estacion_id, fecha, tmin_c, tmax_c, pp_mm, hr_pct, fuente, qc_valido, actualizado_en)
    VALUES
        (:estacion_id, :fecha, :tmin_c, :tmax_c, :pp_mm, :hr_pct, :fuente, TRUE, :actualizado_en)
    ON CONFLICT (estacion_id, fecha) DO NOTHING
    """
)
_UPSERT_SENAMHI_DIAGNOSTIC = text(
    """
    INSERT INTO senamhi_diagnostico
        (estacion_id, periodo, estado, http_status, diagnostico, consultado_en)
    VALUES
        (:estacion_id, :periodo, :estado, :http_status, :diagnostico, :consultado_en)
    ON CONFLICT (estacion_id, periodo, estado) DO UPDATE SET
        http_status = EXCLUDED.http_status,
        diagnostico = EXCLUDED.diagnostico,
        consultado_en = EXCLUDED.consultado_en
    """
)


def _as_optional_float(value: Any) -> Optional[float]:
    if value is None or pd.isna(value):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _upsert_observation(conn: Any, record: Dict[str, Any], updated_at: datetime) -> Optional[bool]:
    result = conn.execute(
        _UPSERT_OBSERVATION,
        {**record, "actualizado_en": updated_at},
    )
    inserted = result.scalar_one_or_none()
    return bool(inserted) if inserted is not None else None


def ingest_senamhi_batch(records: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Valida y persiste observaciones SENAMHI recientes recibidas por el endpoint protegido."""
    if not records:
        raise ValueError("El lote de observaciones está vacío")

    today = datetime.now(LIMA_TZ).date()
    earliest_date = today - timedelta(days=29)
    normalized_records = []
    seen_keys = set()
    for record in records:
        estacion_id = str(record.get("estacion_id", "")).strip().zfill(6)
        fecha = record.get("fecha")
        if isinstance(fecha, datetime):
            fecha = fecha.date()
        if not isinstance(fecha, date):
            raise ValueError(f"Fecha no válida para la estación {estacion_id}")
        if fecha < earliest_date or fecha > today:
            raise ValueError(f"Fecha fuera de la ventana permitida de 30 días: {fecha.isoformat()}")
        if record.get("fuente") != "SENAMHI_REAL":
            raise ValueError("El endpoint de lote solo admite registros SENAMHI_REAL")

        key = (estacion_id, fecha)
        if key in seen_keys:
            raise ValueError(f"Registro duplicado en el lote: estación {estacion_id}, fecha {fecha.isoformat()}")
        seen_keys.add(key)

        normalized = {
            "estacion_id": estacion_id,
            "fecha": fecha,
            "tmin_c": _as_optional_float(record.get("tmin_c")),
            "tmax_c": _as_optional_float(record.get("tmax_c")),
            "pp_mm": _as_optional_float(record.get("pp_mm")),
            "hr_pct": _as_optional_float(record.get("hr_pct")),
            "fuente": "SENAMHI_REAL",
        }
        if not validar_registro_wmo488(
            normalized["tmin_c"],
            normalized["tmax_c"],
            normalized["pp_mm"],
            normalized["hr_pct"],
        ):
            raise ValueError(f"Registro rechazado por control WMO-No. 488: {estacion_id} {fecha.isoformat()}")
        normalized_records.append(normalized)

    now = datetime.now(LIMA_TZ).replace(tzinfo=None)
    inserted_count = 0
    updated_count = 0
    with engine.begin() as conn:
        for record in normalized_records:
            inserted = _upsert_observation(conn, record, now)
            if inserted is True:
                inserted_count += 1
            elif inserted is False:
                updated_count += 1

    from app.services.ml_engine import ml_engine

    ml_engine.reload_observations()
    return {
        "estado": "OK",
        "fuente": "SENAMHI_REAL",
        "registros_procesados": len(normalized_records),
        "registros_insertados": inserted_count,
        "registros_actualizados": updated_count,
        "fecha_minima": min(record["fecha"] for record in normalized_records).isoformat(),
        "fecha_maxima": max(record["fecha"] for record in normalized_records).isoformat(),
    }


def init_db_and_seed() -> Dict[str, Any]:
    """Crea las tablas de observaciones e ingesta en PostgreSQL y carga el histórico inicial si está vacío."""
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS agro_obs_diaria (
                    estacion_id VARCHAR(16) NOT NULL,
                    fecha DATE NOT NULL,
                    tmin_c DOUBLE PRECISION,
                    tmax_c DOUBLE PRECISION,
                    pp_mm DOUBLE PRECISION DEFAULT 0.0,
                    hr_pct DOUBLE PRECISION,
                    fuente VARCHAR(64) DEFAULT 'SENAMHI_HISTORICO',
                    qc_valido BOOLEAN DEFAULT TRUE,
                    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (estacion_id, fecha)
                );
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE INDEX IF NOT EXISTS idx_agro_obs_estacion_fecha
                ON agro_obs_diaria (estacion_id, fecha DESC);
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS agro_ingesta_logs (
                    id SERIAL PRIMARY KEY,
                    ejecutado_en TIMESTAMP NOT NULL,
                    motivo VARCHAR(32) NOT NULL,
                    registros_insertados INTEGER NOT NULL,
                    registros_actualizados INTEGER NOT NULL DEFAULT 0,
                    fuentes_usadas VARCHAR(128) NOT NULL,
                    detalle TEXT,
                    estado VARCHAR(16) NOT NULL DEFAULT 'OK'
                );
                """
            )
        )
        conn.execute(
            text(
                """
                ALTER TABLE agro_ingesta_logs
                    ADD COLUMN IF NOT EXISTS registros_actualizados INTEGER NOT NULL DEFAULT 0;
                """
            )
        )
        conn.execute(
            text(
                """
                ALTER TABLE agro_ingesta_logs
                    ADD COLUMN IF NOT EXISTS estado VARCHAR(16) NOT NULL DEFAULT 'OK';
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS senamhi_diagnostico (
                    estacion_id VARCHAR(16) NOT NULL,
                    periodo VARCHAR(6) NOT NULL,
                    estado VARCHAR(24) NOT NULL,
                    http_status INTEGER,
                    diagnostico TEXT NOT NULL,
                    consultado_en TIMESTAMP NOT NULL,
                    PRIMARY KEY (estacion_id, periodo, estado)
                );
                """
            )
        )

        conn.execute(text("SELECT pg_advisory_xact_lock(72639041)"))
        count = conn.execute(text("SELECT COUNT(*) FROM agro_obs_diaria")).scalar() or 0
        if count == 0:
            parquet_path = ARTIFACTS_DIR / "obs_diaria.parquet"
            if not parquet_path.exists():
                logger.warning("No existe el parquet histórico para inicializar PostgreSQL: %s", parquet_path)
                return {"seeded": False, "rows": 0, "rejected": 0}

            df = pd.read_parquet(parquet_path)
            required_columns = {"estacion_id", "fecha", "tmin_c", "tmax_c"}
            missing_columns = required_columns.difference(df.columns)
            if missing_columns:
                raise ValueError(f"El parquet histórico no contiene columnas requeridas: {sorted(missing_columns)}")

            df["estacion_id"] = df["estacion_id"].astype("string").str.zfill(6)
            df["fecha"] = pd.to_datetime(df["fecha"], errors="coerce").dt.date
            has_quality_flag = "flag_calidad" in df.columns
            now = datetime.now(LIMA_TZ).replace(tzinfo=None)
            valid_rows = []
            rejected = 0
            for row in df.to_dict(orient="records"):
                tmin = _as_optional_float(row.get("tmin_c"))
                tmax = _as_optional_float(row.get("tmax_c"))
                pp = _as_optional_float(row.get("pp_mm"))
                hr = _as_optional_float(row.get("hr_pct"))
                if (
                    pd.isna(row.get("estacion_id"))
                    or pd.isna(row.get("fecha"))
                    or (has_quality_flag and str(row.get("flag_calidad")).upper() != "OK")
                    or tmin is None
                    or tmax is None
                    or pp is None
                    or not validar_registro_wmo488(tmin, tmax, pp, hr)
                ):
                    rejected += 1
                    logger.warning(
                        "Observación histórica rechazada por QC: estación=%s fecha=%s",
                        row.get("estacion_id"),
                        row.get("fecha"),
                    )
                    continue
                valid_rows.append(
                    {
                        "estacion_id": str(row["estacion_id"]),
                        "fecha": row["fecha"],
                        "tmin_c": tmin,
                        "tmax_c": tmax,
                        "pp_mm": 0.0 if pp is None else pp,
                        "hr_pct": hr,
                        "fuente": "SENAMHI_HISTORICO",
                        "actualizado_en": now,
                    }
                )

            valid_rows = list(
                {
                    (row["estacion_id"], row["fecha"]): row
                    for row in valid_rows
                }.values()
            )
            for offset in range(0, len(valid_rows), 1000):
                conn.execute(_INSERT_HISTORY, valid_rows[offset : offset + 1000])
            inserted = len(valid_rows)

            logger.info(
                "PostgreSQL inicializado desde parquet histórico: %d registros, %d rechazados por QC.",
                inserted,
                rejected,
            )
            return {"seeded": inserted > 0, "rows": inserted, "rejected": rejected}

    return {"seeded": False, "rows": 0, "rejected": 0}


def validar_registro_wmo488(tmin: Optional[float], tmax: Optional[float], pp: Optional[float], hr: Optional[float]) -> bool:
    """Control de calidad físico WMO-No. 488 para estaciones altoandinas de Ayacucho."""
    if tmin is None or tmax is None or pp is None:
        return False
    if not all(math.isfinite(value) for value in (tmin, tmax, pp)):
        return False
    if not (-25.0 <= tmin <= 45.0) or not (-25.0 <= tmax <= 45.0):
        return False
    if tmin >= tmax:
        return False
    if pp < 0.0:
        return False
    if hr is not None and (not math.isfinite(hr) or not (0.0 <= hr <= 100.0)):
        return False
    return True


def _parse_float_senamhi(val: Any) -> Optional[float]:
    if val is None:
        return None
    clean = str(val).strip().upper()
    if clean in ("", "S/D", "SD", "-", "--", "---", "—", "–", "NONE", "NULL", "N/A", "ND"):
        return None
    if clean == "T":
        return 0.05
    clean = clean.replace(",", ".")
    clean = re.sub(r"[^0-9.\-]", "", clean)
    try:
        parsed = float(clean)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def _parse_senamhi_timestamp(value: str) -> Optional[datetime]:
    clean = re.sub(r"\s+", " ", value.strip())
    if not clean:
        return None
    try:
        parsed = datetime.fromisoformat(clean.replace("Z", "+00:00"))
    except ValueError:
        parsed = None
        for date_format in (
            "%d/%m/%Y %H:%M:%S",
            "%d-%m-%Y %H:%M:%S",
            "%d/%m/%Y %H:%M",
            "%d-%m-%Y %H:%M",
            "%Y-%m-%d",
            "%d/%m/%Y",
            "%d-%m-%Y",
            "%d/%m/%y",
        ):
            try:
                parsed = datetime.strptime(clean, date_format)
                break
            except ValueError:
                continue
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=LIMA_TZ)
    return parsed.astimezone(LIMA_TZ)


def _normalize_senamhi_header(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_text = "".join(char for char in decomposed if not unicodedata.combining(char))
    return re.sub(r"[^a-z0-9]+", "", ascii_text.lower())


def _parse_senamhi_html(estacion_id: str, html: str) -> List[Dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    daily_records: List[Dict[str, Any]] = []
    hourly_records: Dict[date, Dict[datetime, Dict[str, Optional[float]]]] = {}

    for table in soup.find_all("table"):
        column_indexes: Dict[str, int] = {"fecha": 0, "tmax": 1, "tmin": 2, "hr": 3, "pp": 4}
        hourly_temperature_index: Optional[int] = None
        has_header = False
        has_daily_temperature_columns = False
        for row in table.find_all("tr"):
            cells = row.find_all(["td", "th"], recursive=False)
            if not cells:
                continue
            values = [cell.get_text(" ", strip=True) for cell in cells]
            if row.find("th", recursive=False):
                has_header = True
                found_tmax = False
                found_tmin = False
                normalized = [_normalize_senamhi_header(value) for value in values]
                for index, header in enumerate(normalized):
                    if header in ("fecha", "date", "datetime", "fechahora", "dia"):
                        column_indexes["fecha"] = index
                    elif any(token in header for token in ("tmax", "tempmax", "temperaturamax", "maxima")):
                        column_indexes["tmax"] = index
                        found_tmax = True
                    elif any(token in header for token in ("tmin", "tempmin", "temperaturamin", "minima")):
                        column_indexes["tmin"] = index
                        found_tmin = True
                    elif header.startswith("hr") or header in (
                        "humedad",
                        "humedadrelativa",
                        "hrmedia",
                    ) or "humedadrelativa" in header:
                        column_indexes["hr"] = index
                    elif header in ("pp", "ppmm", "pp24h", "ppdiaria") or "precipit" in header or "lluvia" in header:
                        column_indexes["pp"] = index
                    elif header in ("t", "temperatura", "temp", "temperaturac", "t2m", "t2mc"):
                        hourly_temperature_index = index
                has_daily_temperature_columns = found_tmax and found_tmin
                continue

            if not row.find("td", recursive=False):
                continue
            timestamp_index = column_indexes["fecha"]
            if timestamp_index >= len(values):
                continue
            timestamp = _parse_senamhi_timestamp(values[timestamp_index])
            if timestamp is None:
                continue

            tmax_index = column_indexes["tmax"]
            tmin_index = column_indexes["tmin"]
            pp_index = column_indexes["pp"]
            hr_index = column_indexes["hr"]
            pp = _parse_float_senamhi(values[pp_index]) if pp_index < len(values) else None
            hr = _parse_float_senamhi(values[hr_index]) if hr_index < len(values) else None

            if has_daily_temperature_columns or not has_header:
                if tmax_index >= len(values) or tmin_index >= len(values):
                    continue
                tmax = _parse_float_senamhi(values[tmax_index])
                tmin = _parse_float_senamhi(values[tmin_index])
                if tmin is None or tmax is None or pp is None:
                    continue
                if not validar_registro_wmo488(tmin, tmax, pp, hr):
                    continue
                daily_records.append(
                    {
                        "estacion_id": estacion_id,
                        "fecha": timestamp.date(),
                        "tmin_c": round(tmin, 2),
                        "tmax_c": round(tmax, 2),
                        "pp_mm": round(pp, 2),
                        "hr_pct": round(hr, 1) if hr is not None else None,
                        "fuente": "SENAMHI_REAL",
                    }
                )
                continue

            if hourly_temperature_index is None or hourly_temperature_index >= len(values):
                continue
            temperature = _parse_float_senamhi(values[hourly_temperature_index])
            if temperature is None:
                continue
            hourly_records.setdefault(timestamp.date(), {})[timestamp] = {
                "temperature": temperature,
                "pp": pp,
                "hr": hr,
            }

    for observed_date, hourly_by_time in hourly_records.items():
        valid_temperatures = [
            values["temperature"]
            for values in hourly_by_time.values()
            if values["temperature"] is not None
        ]
        if len(valid_temperatures) < 18:
            continue
        precipitation_values = [values["pp"] for values in hourly_by_time.values() if values["pp"] is not None]
        humidity_values = [values["hr"] for values in hourly_by_time.values() if values["hr"] is not None]
        if not precipitation_values:
            continue
        record = {
            "estacion_id": estacion_id,
            "fecha": observed_date,
            "tmin_c": min(valid_temperatures),
            "tmax_c": max(valid_temperatures),
            "pp_mm": round(sum(precipitation_values), 2),
            "hr_pct": round(sum(humidity_values) / len(humidity_values), 1) if humidity_values else None,
            "fuente": "SENAMHI_REAL",
        }
        if validar_registro_wmo488(record["tmin_c"], record["tmax_c"], record["pp_mm"], record["hr_pct"]):
            daily_records.append(record)

    return daily_records


def _senamhi_response_diagnostic(http_status: int, body: str) -> Optional[str]:
    lowered = body.lower()
    challenge_detected = any(
        marker in lowered
        for marker in ("cf-turnstile", "cloudflare turnstile", "cf-chl-", "challenge-platform")
    )
    if http_status != 200:
        if challenge_detected:
            return f"HTTP {http_status}; desafío Cloudflare Turnstile detectado"
        return f"HTTP {http_status}"
    if not body.strip():
        return "HTTP 200; HTML vacío"
    if challenge_detected:
        return "HTTP 200; desafío Cloudflare Turnstile detectado"
    return None


def _append_senamhi_diagnostic(
    errors: Optional[List[str]],
    diagnostics: Optional[List[Dict[str, Any]]],
    estacion_id: str,
    periodo: str,
    estado: str,
    http_status: Optional[int],
    message: str,
) -> None:
    if errors is not None:
        errors.append(f"SENAMHI {estado} {periodo}: {message}")
    if diagnostics is not None:
        diagnostics.append(
            {
                "estacion_id": estacion_id,
                "periodo": periodo,
                "estado": estado,
                "http_status": http_status,
                "diagnostico": message,
            }
        )


async def fetch_senamhi_station(
    client: httpx.AsyncClient,
    estacion_id: str,
    year_month: str,
    errors: Optional[List[str]] = None,
    diagnostics: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Consulta la tabla hidrometeorológica pública de SENAMHI para una estación y mes (YYYYMM)."""
    url = "https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/_dato_esta_tipo02.php"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AgroAlerta-Ayacucho/1.0",
        "Referer": "https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/",
    }
    records: List[Dict[str, Any]] = []

    for estado in ("AUTOMATICA", "REAL", "DIFERIDA"):
        try:
            resp = await client.get(
                url,
                params={"estaciones": estacion_id, "CBOFiltro": year_month, "t_e": "M", "estado": estado},
                headers=headers,
                timeout=10.0,
            )
            html = resp.content.decode("latin-1", errors="replace")
            response_diagnostic = _senamhi_response_diagnostic(resp.status_code, html)
            if response_diagnostic is not None:
                _append_senamhi_diagnostic(
                    errors,
                    diagnostics,
                    estacion_id,
                    year_month,
                    estado,
                    resp.status_code,
                    response_diagnostic,
                )
                logger.warning("Estación %s: %s", estacion_id, response_diagnostic)
                continue

            parsed_records = _parse_senamhi_html(estacion_id, html)
            if not parsed_records:
                _append_senamhi_diagnostic(
                    errors,
                    diagnostics,
                    estacion_id,
                    year_month,
                    estado,
                    resp.status_code,
                    "HTTP 200; HTML sin observaciones diarias válidas parseables",
                )
                continue
            records.extend(parsed_records)
            if diagnostics is not None:
                diagnostics.append(
                    {
                        "estacion_id": estacion_id,
                        "periodo": year_month,
                        "estado": estado,
                        "http_status": resp.status_code,
                        "diagnostico": f"HTTP 200; {len(parsed_records)} observaciones diarias válidas",
                    }
                )
        except Exception as exc:
            message = f"{type(exc).__name__}: {exc}"
            _append_senamhi_diagnostic(
                errors,
                diagnostics,
                estacion_id,
                year_month,
                estado,
                None,
                message,
            )
            logger.warning("Estación %s: SENAMHI %s", estacion_id, message)

    return records


async def fetch_open_meteo_station(
    client: httpx.AsyncClient,
    estacion_id: str,
    lat: float,
    lon: float,
    elevation: float,
    start_date: date,
    end_date: date,
    errors: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """Respaldo satelital/reanalysis por coordenadas (Open-Meteo) cuando SENAMHI no responde o tiene vacíos."""
    if start_date > end_date:
        return []

    url = "https://api.open-meteo.com/v1/forecast"
    params = {
        "latitude": lat,
        "longitude": lon,
        "elevation": elevation,
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum,relative_humidity_2m_mean",
        "timezone": "America/Lima",
        "past_days": 30,
    }
    records: List[Dict[str, Any]] = []
    try:
        resp = await client.get(url, params=params, timeout=12.0)
        resp.raise_for_status()
        payload = resp.json().get("daily", {})
        fechas = payload.get("time", [])
        tmaxs = payload.get("temperature_2m_max", [])
        tmins = payload.get("temperature_2m_min", [])
        pps = payload.get("precipitation_sum", [])
        hrs = payload.get("relative_humidity_2m_mean", [])

        for f_str, tmax_value, tmin_value, pp_value, hr_value in zip(fechas, tmaxs, tmins, pps, hrs):
            fecha_obs = datetime.strptime(f_str, "%Y-%m-%d").date()
            if fecha_obs < start_date or fecha_obs > end_date:
                continue
            tmax = float(tmax_value) if tmax_value is not None else None
            tmin = float(tmin_value) if tmin_value is not None else None
            pp = float(pp_value) if pp_value is not None else None
            hr = float(hr_value) if hr_value is not None else None

            if tmin is not None and tmax is not None and pp is not None and validar_registro_wmo488(
                tmin, tmax, pp, hr
            ):
                raw_record = {
                    "estacion_id": estacion_id,
                    "fecha": fecha_obs,
                    "tmin_c": round(tmin, 2),
                    "tmax_c": round(tmax, 2),
                    "pp_mm": round(pp, 2),
                    "hr_pct": round(hr, 1) if hr is not None else None,
                    "fuente": "OPEN_METEO_FALLBACK",
                }
                calibrated_record = (
                    calibrator.calibrate_record(raw_record)
                    if calibrator.has_station(estacion_id)
                    else raw_record
                )
                if validar_registro_wmo488(
                    calibrated_record.get("tmin_c"),
                    calibrated_record.get("tmax_c"),
                    calibrated_record.get("pp_mm"),
                    calibrated_record.get("hr_pct"),
                ):
                    records.append(calibrated_record)
                else:
                    records.append(raw_record)
            else:
                logger.warning(
                    "Observación Open-Meteo rechazada por QC: estación=%s fecha=%s",
                    estacion_id,
                    fecha_obs,
                )
    except Exception as exc:
        logger.warning("Error en respaldo Open-Meteo para estación %s: %s", estacion_id, exc)
        if errors is not None:
            errors.append(f"Open-Meteo: {type(exc).__name__}: {exc}")

    return records


def _months_between(start_date: date, end_date: date) -> List[str]:
    months = []
    current = start_date.replace(day=1)
    last = end_date.replace(day=1)
    while current <= last:
        months.append(current.strftime("%Y%m"))
        current = (current.replace(day=28) + timedelta(days=4)).replace(day=1)
    return months


async def sync_all_stations(motivo: str = "SCHEDULER_0730") -> Dict[str, Any]:
    """Actualiza observaciones hasta hoy en America/Lima y recarga el motor de inferencia."""
    async with _sync_lock:
        init_db_and_seed()

        estaciones_path = ARTIFACTS_DIR / "estaciones.parquet"
        df_est = pd.read_parquet(estaciones_path)
        required_columns = {"estacion_id", "nombre", "provincia", "distrito", "lat", "lon", "altitud"}
        missing_columns = required_columns.difference(df_est.columns)
        if missing_columns:
            raise ValueError(f"El catálogo de estaciones no contiene columnas requeridas: {sorted(missing_columns)}")
        if df_est.empty:
            raise ValueError(f"El catálogo de estaciones está vacío: {estaciones_path}")
        df_est["estacion_id"] = df_est["estacion_id"].astype("string").str.zfill(6)

        ahora_lima = datetime.now(LIMA_TZ)
        fecha_objetivo = ahora_lima.date()
        inicio_minimo = fecha_objetivo - timedelta(days=29)
        total_insertados = 0
        total_actualizados = 0
        total_rechazados = 0
        fuentes_usadas = set()
        resumen_estaciones = []
        errores_por_estacion = []
        hay_estacion_incompleta = False

        async with httpx.AsyncClient() as client:
            for _, row in df_est.iterrows():
                est_id = str(row["estacion_id"])
                errores_estacion: List[str] = []
                lat = _as_optional_float(row["lat"])
                lon = _as_optional_float(row["lon"])
                altitud = _as_optional_float(row["altitud"])
                if est_id in ("<NA>", "nan", ""):
                    error = "estacion_id vacío o no válido en el catálogo"
                    logger.error("Estación %s omitida: %s", est_id, error)
                    errores_por_estacion.append({"estacion_id": est_id, "errores": [error]})
                    hay_estacion_incompleta = True
                    continue

                with engine.connect() as conn:
                    ultima_fecha = conn.execute(
                        text("SELECT MAX(fecha) FROM agro_obs_diaria WHERE estacion_id = :eid"),
                        {"eid": est_id},
                    ).scalar()

                inicio_busqueda = min(ultima_fecha + timedelta(days=1), inicio_minimo) if ultima_fecha else inicio_minimo
                registros_senamhi: List[Dict[str, Any]] = []
                diagnosticos_estacion: List[Dict[str, Any]] = []
                for year_month in _months_between(inicio_busqueda, fecha_objetivo):
                    registros_senamhi.extend(
                        await fetch_senamhi_station(
                            client,
                            est_id,
                            year_month,
                            errores_estacion,
                            diagnosticos_estacion,
                        )
                    )

                mapa_registros: Dict[date, Dict[str, Any]] = {
                    record["fecha"]: record
                    for record in registros_senamhi
                    if inicio_busqueda <= record["fecha"] <= fecha_objetivo
                }
                dias_esperados = {
                    inicio_busqueda + timedelta(days=offset)
                    for offset in range((fecha_objetivo - inicio_busqueda).days + 1)
                }
                fechas_faltantes = dias_esperados.difference(mapa_registros)

                if fechas_faltantes:
                    if lat is not None and lon is not None and altitud is not None:
                        fecha_inicio_fallback = max(inicio_busqueda, fecha_objetivo - timedelta(days=29))
                        registros_open_meteo = await fetch_open_meteo_station(
                            client,
                            est_id,
                            lat,
                            lon,
                            altitud,
                            fecha_inicio_fallback,
                            fecha_objetivo,
                            errores_estacion,
                        )
                        for record in registros_open_meteo:
                            mapa_registros.setdefault(record["fecha"], record)
                    else:
                        errores_estacion.append("No se puede consultar Open-Meteo: faltan coordenadas o altitud")

                fechas_faltantes = dias_esperados.difference(mapa_registros)
                if fechas_faltantes:
                    hay_estacion_incompleta = True
                    detalle_faltantes = (
                        f"Sin observaciones validadas para {len(fechas_faltantes)} fecha(s), "
                        f"desde {min(fechas_faltantes).isoformat()} hasta {max(fechas_faltantes).isoformat()}"
                    )
                    errores_estacion.append(detalle_faltantes)
                    logger.error("Estación %s: %s", est_id, detalle_faltantes)

                ahora_naive = ahora_lima.replace(tzinfo=None)
                insertados_estacion = 0
                actualizados_estacion = 0
                try:
                    with engine.begin() as conn:
                        for diagnostic in diagnosticos_estacion:
                            conn.execute(
                                _UPSERT_SENAMHI_DIAGNOSTIC,
                                {
                                    **diagnostic,
                                    "consultado_en": ahora_naive,
                                },
                            )
                        for record in sorted(mapa_registros.values(), key=lambda item: item["fecha"]):
                            if not validar_registro_wmo488(
                                record.get("tmin_c"),
                                record.get("tmax_c"),
                                record.get("pp_mm"),
                                record.get("hr_pct"),
                            ):
                                total_rechazados += 1
                                logger.warning(
                                    "Observación rechazada por QC antes de persistir: estación=%s fecha=%s fuente=%s",
                                    est_id,
                                    record.get("fecha"),
                                    record.get("fuente"),
                                )
                                continue
                            fuentes_usadas.add(record["fuente"])
                            inserted = _upsert_observation(conn, record, ahora_naive)
                            if inserted is True:
                                insertados_estacion += 1
                            elif inserted is False:
                                actualizados_estacion += 1
                except Exception as exc:
                    error = f"Error persistiendo observaciones: {type(exc).__name__}: {exc}"
                    errores_estacion.append(error)
                    hay_estacion_incompleta = True
                    logger.exception("No se pudieron guardar observaciones de estación %s", est_id)
                    insertados_estacion = 0
                    actualizados_estacion = 0

                total_insertados += insertados_estacion
                total_actualizados += actualizados_estacion
                resumen_estaciones.append(
                    {
                        "estacion_id": est_id,
                        "nombre": str(row["nombre"]),
                        "provincia": str(row["provincia"]),
                        "distrito": str(row["distrito"]),
                        "registros_procesados": len(mapa_registros),
                        "registros_insertados": insertados_estacion,
                        "registros_actualizados": actualizados_estacion,
                        "fecha_maxima": max(mapa_registros).isoformat() if mapa_registros else None,
                        "errores": errores_estacion,
                    }
                )
                if errores_estacion:
                    errores_por_estacion.append({"estacion_id": est_id, "errores": errores_estacion})

        estado = "PARCIAL" if hay_estacion_incompleta else "OK"

        fuentes_str = ", ".join(sorted(fuentes_usadas)) if fuentes_usadas else "SIN_CAMBIOS"
        detalle = f"Evaluado hasta {fecha_objetivo.isoformat()}; rechazados por QC: {total_rechazados}"
        if errores_por_estacion:
            detalle += f"; estaciones con advertencias/errores: {len(errores_por_estacion)}"
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    INSERT INTO agro_ingesta_logs
                        (ejecutado_en, motivo, registros_insertados, registros_actualizados,
                         fuentes_usadas, detalle, estado)
                    VALUES
                        (:ejecutado_en, :motivo, :registros_insertados, :registros_actualizados,
                         :fuentes_usadas, :detalle, :estado)
                    """
                ),
                {
                    "ejecutado_en": ahora_lima.replace(tzinfo=None),
                    "motivo": motivo,
                    "registros_insertados": total_insertados,
                    "registros_actualizados": total_actualizados,
                    "fuentes_usadas": fuentes_str,
                    "detalle": detalle,
                    "estado": estado,
                },
            )
            fecha_maxima = conn.execute(text("SELECT MAX(fecha) FROM agro_obs_diaria")).scalar()

        from app.services.ml_engine import ml_engine

        ml_engine.reload_observations()
        return {
            "estado": estado,
            "motivo": motivo,
            "ejecutado_en": ahora_lima.isoformat(),
            "fecha_objetivo": fecha_objetivo.isoformat(),
            "fecha_cierre_sinoptico": fecha_objetivo.isoformat(),
            "fecha_maxima_alcanzada": fecha_maxima.isoformat() if fecha_maxima else None,
            "registros_procesados": total_insertados + total_actualizados,
            "registros_insertados": total_insertados,
            "registros_actualizados": total_actualizados,
            "registros_rechazados_qc": total_rechazados,
            "fuentes_utilizadas": sorted(fuentes_usadas),
            "errores_por_estacion": errores_por_estacion,
            "estaciones": resumen_estaciones,
        }


def get_sync_status() -> Dict[str, Any]:
    """Retorna el estado de PostgreSQL, las fuentes y el scheduler diario."""
    ahora = datetime.now(LIMA_TZ)
    proxima = ahora.replace(hour=7, minute=30, second=0, microsecond=0)
    if proxima <= ahora:
        proxima += timedelta(days=1)

    logs = []
    total_registros = None
    fecha_maxima = None
    conteo_por_fuente: Dict[str, int] = {}
    diagnosticos_senamhi: List[Dict[str, Any]] = []
    ultima_sincronizacion_exitosa = None
    error_bd = None
    try:
        with engine.connect() as conn:
            total_registros = conn.execute(text("SELECT COUNT(*) FROM agro_obs_diaria")).scalar() or 0
            fecha_maxima = conn.execute(text("SELECT MAX(fecha) FROM agro_obs_diaria")).scalar()
            source_rows = conn.execute(
                text(
                    """
                    SELECT fuente, COUNT(*)
                    FROM agro_obs_diaria
                    WHERE qc_valido = TRUE
                    GROUP BY fuente
                    ORDER BY fuente
                    """
                )
            ).fetchall()
            conteo_por_fuente = {str(row[0]): int(row[1]) for row in source_rows}
            diagnostic_rows = conn.execute(
                text(
                    """
                    SELECT estacion_id, periodo, estado, http_status, diagnostico, consultado_en
                    FROM senamhi_diagnostico
                    ORDER BY consultado_en DESC
                    LIMIT 20
                    """
                )
            ).fetchall()
            diagnosticos_senamhi = [
                {
                    "estacion_id": str(row[0]),
                    "periodo": str(row[1]),
                    "estado": str(row[2]),
                    "http_status": int(row[3]) if row[3] is not None else None,
                    "diagnostico": str(row[4]),
                    "consultado_en": row[5].strftime("%Y-%m-%d %H:%M:%S") if row[5] else None,
                }
                for row in diagnostic_rows
            ]
            rows = conn.execute(
                text(
                    """
                    SELECT ejecutado_en, motivo, registros_insertados, registros_actualizados,
                           fuentes_usadas, detalle, estado
                    FROM agro_ingesta_logs
                    ORDER BY id DESC
                    LIMIT 8
                    """
                )
            ).fetchall()
            for r in rows:
                logs.append(
                    {
                        "ejecutado_en": r[0].strftime("%Y-%m-%d %H:%M:%S"),
                        "motivo": r[1],
                        "registros_insertados": r[2],
                        "registros_actualizados": r[3],
                        "fuentes_usadas": r[4],
                        "detalle": r[5],
                        "estado": r[6],
                    }
                )
            last_success = conn.execute(
                text("SELECT MAX(ejecutado_en) FROM agro_ingesta_logs WHERE estado = 'OK'")
            ).scalar()
            if last_success:
                ultima_sincronizacion_exitosa = last_success.strftime("%Y-%m-%d %H:%M:%S")
    except Exception as exc:
        error_bd = f"{type(exc).__name__}: {exc}"
        logger.warning("No se pudo consultar el estado de sincronización en PostgreSQL: %s", error_bd)

    from app.services.ml_engine import ml_engine

    origen_observaciones = getattr(ml_engine, "observations_source", "DESCONOCIDO")

    return {
        "scheduler_activo": True,
        "hora_programada": "07:30 America/Lima",
        "proxima_ejecucion": proxima.strftime("%Y-%m-%d %H:%M:%S"),
        "origen_observaciones": origen_observaciones,
        "total_registros_bd": total_registros,
        "conteo_por_fuente": conteo_por_fuente,
        "senamhi_diagnostico": diagnosticos_senamhi,
        "fecha_maxima_bd": fecha_maxima.isoformat() if fecha_maxima else None,
        "ultima_sincronizacion_exitosa": ultima_sincronizacion_exitosa,
        "error_bd": error_bd,
        "calibracion_qm": calibrator.summary(),
        "ultimas_ejecuciones": logs,
    }


def get_senamhi_diagnostics(limit: int = 20) -> List[Dict[str, Any]]:
    bounded_limit = min(max(int(limit), 1), 100)
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT estacion_id, periodo, estado, http_status, diagnostico, consultado_en
                FROM senamhi_diagnostico
                ORDER BY consultado_en DESC
                LIMIT :limit
                """
            ),
            {"limit": bounded_limit},
        ).fetchall()
    return [
        {
            "estacion_id": str(row[0]),
            "periodo": str(row[1]),
            "estado": str(row[2]),
            "http_status": int(row[3]) if row[3] is not None else None,
            "diagnostico": str(row[4]),
            "consultado_en": row[5].strftime("%Y-%m-%d %H:%M:%S") if row[5] else None,
        }
        for row in rows
    ]


async def sync_if_stale() -> Optional[Dict[str, Any]]:
    """Ejecuta una puesta al día al iniciar si la fecha máxima es anterior a ayer en Lima."""
    with engine.connect() as conn:
        fecha_maxima = conn.execute(text("SELECT MAX(fecha) FROM agro_obs_diaria")).scalar()
    fecha_limite = datetime.now(LIMA_TZ).date() - timedelta(days=1)
    if fecha_maxima is not None and fecha_maxima >= fecha_limite:
        logger.info("Puesta al día inicial omitida; la BD llega hasta %s.", fecha_maxima)
        return None

    logger.info(
        "Puesta al día inicial requerida: fecha máxima=%s, fecha límite=%s.",
        fecha_maxima,
        fecha_limite,
    )
    return await sync_all_stations(motivo="STARTUP_CATCHUP")


async def daily_scheduler_loop() -> None:
    """Bucle asíncrono que ejecuta la ingesta automáticamente cada día a las 07:30 a. m. (America/Lima)."""
    while True:
        ahora = datetime.now(LIMA_TZ)
        objetivo = ahora.replace(hour=7, minute=30, second=0, microsecond=0)
        if objetivo <= ahora:
            objetivo += timedelta(days=1)

        espera_segundos = (objetivo - ahora).total_seconds()
        logger.info("Próxima sincronización automática SENAMHI/Open-Meteo programada para %s (en %.0f s).", objetivo, espera_segundos)
        await asyncio.sleep(espera_segundos)

        try:
            logger.info("Iniciando tarea automática diaria 07:30 a. m. (America/Lima)...")
            resultado = await sync_all_stations(motivo="SCHEDULER_0730")
            if resultado["estado"] == "OK":
                logger.info("Tarea automática completada: %s", resultado)
            else:
                logger.warning("Tarea automática completada con advertencias: %s", resultado)
        except Exception as exc:
            logger.exception("Fallo en tarea automática diaria: %s", exc)