"""Open-Meteo hourly weather inputs used by the physical post-processing layer."""
from __future__ import annotations

import logging
import math
from datetime import date, datetime, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx
import pandas as pd

logger = logging.getLogger("agroalerta.open_meteo_forecast")
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
HORIZONS = ("+1d", "+2d", "+3d")
HOURLY_VARIABLES = (
    "temperature_2m",
    "relative_humidity_2m",
    "cloud_cover",
    "wind_speed_10m",
)


def _finite_float(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def fetch_open_meteo_conditions(
    stations: pd.DataFrame,
    today: Optional[date] = None,
) -> tuple[dict[str, dict[str, dict[str, Any]]], Optional[str]]:
    """Fetch conditions at each station's forecast Tmin hour for the next 3 days."""
    required = {"estacion_id", "lat", "lon"}
    if not required.issubset(stations.columns):
        missing = sorted(required - set(stations.columns))
        return {}, f"Faltan columnas de estación para Open-Meteo: {missing}"

    station_rows = []
    skipped_station_ids = []
    for _, station in stations.iterrows():
        station_id = str(station["estacion_id"]).zfill(6)
        lat = _finite_float(station["lat"])
        lon = _finite_float(station["lon"])
        if lat is None or lon is None:
            skipped_station_ids.append(station_id)
            logger.warning("Estación %s sin coordenadas válidas; se omite de Open-Meteo.", station_id)
            continue
        station_rows.append((station_id, lat, lon))
    if not station_rows:
        return {}, "No hay estaciones con coordenadas válidas para Open-Meteo."

    params = {
        "latitude": ",".join(str(row[1]) for row in station_rows),
        "longitude": ",".join(str(row[2]) for row in station_rows),
        "hourly": ",".join(HOURLY_VARIABLES),
        "forecast_days": 4,
        "timezone": "America/Lima",
        "wind_speed_unit": "ms",
    }
    try:
        response = httpx.get(OPEN_METEO_URL, params=params, timeout=12.0)
        response.raise_for_status()
    except httpx.HTTPError as exc:
        diagnostic = f"Open-Meteo no disponible: {type(exc).__name__}: {exc}"
        logger.error(diagnostic)
        return {}, diagnostic

    try:
        payload = response.json()
    except ValueError as exc:
        diagnostic = f"Respuesta JSON inválida de Open-Meteo: {exc}"
        logger.error(diagnostic)
        return {}, diagnostic

    locations = payload if isinstance(payload, list) else [payload]
    if len(locations) != len(station_rows):
        diagnostic = (
            "Open-Meteo devolvió un número de ubicaciones distinto al solicitado "
            f"({len(locations)} frente a {len(station_rows)})."
        )
        logger.error(diagnostic)
        return {}, diagnostic

    today = today or datetime.now(ZoneInfo("America/Lima")).date()
    result: dict[str, dict[str, dict[str, Any]]] = {}
    missing_days = []
    for (station_id, _, _), location in zip(station_rows, locations):
        hourly = location.get("hourly") if isinstance(location, dict) else None
        if not isinstance(hourly, dict):
            diagnostic = f"Open-Meteo no devolvió datos horarios para la estación {station_id}."
            logger.error(diagnostic)
            return {}, diagnostic

        arrays = {name: hourly.get(name) for name in HOURLY_VARIABLES}
        times = hourly.get("time")
        if not isinstance(times, list) or any(
            not isinstance(values, list) or len(values) != len(times)
            for values in arrays.values()
        ):
            diagnostic = f"Series horarias incompletas o desalineadas para la estación {station_id}."
            logger.error(diagnostic)
            return {}, diagnostic

        station_forecasts = {}
        for day_offset, horizon in enumerate(HORIZONS, start=1):
            target_date = (today + timedelta(days=day_offset)).isoformat()
            candidates = [
                (temperature, index)
                for index, timestamp in enumerate(times)
                if isinstance(timestamp, str)
                and timestamp[:10] == target_date
                and (temperature := _finite_float(arrays["temperature_2m"][index])) is not None
            ]
            if not candidates:
                missing_days.append(f"{station_id}:{target_date}")
                station_forecasts[horizon] = {
                    "nwp_tmin_c": None,
                    "humidity_pct": None,
                    "cloud_cover_pct": None,
                    "wind_speed_ms": None,
                    "forecast_time": None,
                }
                continue

            nwp_tmin, index = min(candidates)
            station_forecasts[horizon] = {
                "nwp_tmin_c": nwp_tmin,
                "humidity_pct": _finite_float(arrays["relative_humidity_2m"][index]),
                "cloud_cover_pct": _finite_float(arrays["cloud_cover"][index]),
                "wind_speed_ms": _finite_float(arrays["wind_speed_10m"][index]),
                "forecast_time": times[index],
            }
        result[station_id] = station_forecasts

    diagnostic_parts = []
    if skipped_station_ids:
        diagnostic_parts.append(
            "Estaciones omitidas por coordenadas inválidas: "
            + ", ".join(skipped_station_ids)
        )
    if missing_days:
        diagnostic_parts.append(
            "Open-Meteo no entregó Tmin horaria para: " + ", ".join(missing_days)
        )
    diagnostic = "; ".join(diagnostic_parts) or None
    if diagnostic:
        logger.warning(diagnostic)
    return result, diagnostic
