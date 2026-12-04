import asyncio
import logging
import math
import os
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

import httpx
import pandas as pd
from bs4 import BeautifulSoup
from sqlalchemy import create_engine, text

from app.core.config import get_artifacts_dir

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
    WHERE COALESCE(agro_obs_diaria.fuente, '') <> 'SENAMHI_REAL'
       OR EXCLUDED.fuente = 'SENAMHI_REAL'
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


def _parse_float_senamhi(val: str) -> Optional[float]:
    clean = val.strip().upper()
    if clean in ("", "S/D", "SD", "-", "NONE", "NULL"):
        return None
    if clean == "T":
        return 0.0
    clean = re.sub(r"[^0-9.\-]", "", clean)
    try:
        return float(clean)
    except ValueError:
        return None


async def fetch_senamhi_station(
    client: httpx.AsyncClient,
    estacion_id: str,
    year_month: str,
    errors: Optional[List[str]] = None,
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
            if resp.status_code != 200 or len(resp.text) < 200:
                message = f"SENAMHI {estado} {year_month}: HTTP {resp.status_code} o respuesta vacía"
                if errors is not None:
                    errors.append(message)
                logger.warning("Estación %s: %s", estacion_id, message)
                continue

            soup = BeautifulSoup(resp.text, "html.parser")
            rows = soup.find_all("tr")
            for tr in rows:
                cells = [td.get_text(strip=True) for td in tr.find_all(["td", "th"])]
                if len(cells) < 3:
                    continue
                fecha_match = re.match(r"^(\d{4}-\d{2}-\d{2})$", cells[0])
                if not fecha_match:
                    continue

                fecha_obs = datetime.strptime(fecha_match.group(1), "%Y-%m-%d").date()
                tmax = _parse_float_senamhi(cells[1])
                tmin = _parse_float_senamhi(cells[2])
                hr = _parse_float_senamhi(cells[3]) if len(cells) > 3 else None
                pp = _parse_float_senamhi(cells[4]) if len(cells) > 4 else None

                if tmin is not None and tmax is not None and pp is not None and validar_registro_wmo488(
                    tmin, tmax, pp, hr
                ):
                    records.append(
                        {
                            "estacion_id": estacion_id,
                            "fecha": fecha_obs,
                            "tmin_c": round(float(tmin), 2),
                            "tmax_c": round(float(tmax), 2),
                            "pp_mm": round(float(pp), 2),
                            "hr_pct": round(float(hr), 1) if hr is not None else None,
                            "fuente": "SENAMHI_REAL",
                        }
                    )
                else:
                    logger.warning(
                        "Observación SENAMHI rechazada por QC: estación=%s fecha=%s",
                        estacion_id,
                        fecha_obs,
                    )
        except Exception as exc:
            message = f"SENAMHI {estado} {year_month}: {type(exc).__name__}: {exc}"
            if errors is not None:
                errors.append(message)
            logger.warning("Estación %s: %s", estacion_id, message)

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
        "past_days": 14,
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
                records.append(
                    {
                        "estacion_id": estacion_id,
                        "fecha": fecha_obs,
                        "tmin_c": round(tmin, 2),
                        "tmax_c": round(tmax, 2),
                        "pp_mm": round(pp, 2),
                        "hr_pct": round(hr, 1) if hr is not None else None,
                        "fuente": "OPEN_METEO_FALLBACK",
                    }
                )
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
        inicio_minimo = fecha_objetivo - timedelta(days=14)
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
                for year_month in _months_between(inicio_busqueda, fecha_objetivo):
                    registros_senamhi.extend(
                        await fetch_senamhi_station(client, est_id, year_month, errores_estacion)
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
                        fecha_inicio_fallback = max(inicio_busqueda, fecha_objetivo - timedelta(days=14))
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
        "fecha_maxima_bd": fecha_maxima.isoformat() if fecha_maxima else None,
        "ultima_sincronizacion_exitosa": ultima_sincronizacion_exitosa,
        "error_bd": error_bd,
        "ultimas_ejecuciones": logs,
    }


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