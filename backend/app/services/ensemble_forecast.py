"""Pronóstico probabilístico de lluvia y helada a 15 días (ensamble multimodelo).

Fuente: ensambles ECMWF IFS ENS (51 miembros, 0.25°) y NOAA GEFS (31 miembros, 0.25°)
servidos por Open-Meteo (datos ECMWF bajo CC-BY-4.0). Cada miembro es un escenario
físicamente coherente de la atmósfera; las probabilidades son la fracción de miembros que
cumplen la condición (práctica estándar OMM para pronósticos probabilísticos).

Ajuste local:
* Temperatura: altitud real del escenario (DEM 30 m, parámetro `elevation`) y, en fondo de
  valle o ladera, el diferencial de drenaje de aire frío (TPI/CAD) de `agro_physics`, calculado
  escenario por escenario con su nubosidad y viento (noches despejadas y en calma = más frío).
* Lluvia: calibración mensual con la climatología local (scripts/build_climatology.py):
  umbral de "día con lluvia" que iguala la frecuencia observada en SENAMHI y factor de
  cantidad ERA5 -> CHIRPS. Se publica también la probabilidad sin calibrar.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Any, Dict, List, Optional

import httpx
import numpy as np

from app.services.agro_physics import compute_topographic_thermal_offset
from app.services.risk_scale import frost_risk_level

logger = logging.getLogger("agroalerta.ensemble")

ENSEMBLE_URL = "https://ensemble-api.open-meteo.com/v1/ensemble"
MODELS = "ecmwf_ifs025,gfs025"
FORECAST_DAYS = 16
MIN_MEMBERS_PER_DAY = 20          # días con menos miembros se descartan (fin del horizonte GEFS/ECMWF)
CACHE_TTL_S = 3 * 3600            # el ensamble ECMWF se actualiza cada 6 h
RAIN_DAY_MM = 1.0                 # día con lluvia (umbral OMM habitual)
HEAVY_RAIN_MM = 10.0
SOURCE = "ECMWF IFS ENS (51) + NOAA GEFS (31) vía Open-Meteo"

_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}
_lock = threading.Lock()


def _members(daily: Dict[str, Any], prefix: str) -> np.ndarray:
    """Matriz (miembros x días) con NaN donde falta dato."""
    keys = [key for key in daily if key.startswith(prefix)]
    rows = [[np.nan if value is None else float(value) for value in daily[key]] for key in keys]
    return np.array(rows, dtype=float) if rows else np.empty((0, len(daily.get("time", []))))


def _pct(values: np.ndarray, q: float) -> Optional[float]:
    values = values[np.isfinite(values)]
    return round(float(np.percentile(values, q)), 1) if values.size else None


def _prob(mask: np.ndarray, valid: np.ndarray) -> Optional[float]:
    n = int(valid.sum())
    return round(100.0 * float(mask[valid].sum()) / n, 0) if n else None


def _apply_topography(tmin: np.ndarray, daily: Dict[str, Any], topo: Optional[Dict[str, float]]) -> np.ndarray:
    """Suma a cada miembro el diferencial térmico nocturno del escenario respecto al distrito."""
    if not topo or tmin.size == 0:
        return tmin
    cloud = _members(daily, "cloud_cover_mean")
    wind = _members(daily, "wind_speed_10m_mean")
    if cloud.shape != tmin.shape or wind.shape != tmin.shape:
        return tmin
    offset = compute_topographic_thermal_offset(
        topo["tpi"], topo["cad"], np.nan_to_num(cloud, nan=100.0), np.nan_to_num(wind, nan=10.0),
        tpi_ref_m=topo["tpi_ref"], cad_ref=topo["cad_ref"],
    )
    return tmin + np.asarray(offset, dtype=float)


def summarize_ensemble(
    daily: Dict[str, Any],
    calibration: Optional[Dict[int, Dict[str, Any]]] = None,
    topo: Optional[Dict[str, float]] = None,
    frost_thresholds: Optional[tuple[float, float]] = None,
) -> Dict[str, Any]:
    """Convierte la respuesta diaria por miembro en probabilidades y percentiles por día.

    `frost_thresholds` = (umbral de alerta, umbral de daño) del cultivo en su etapa actual (°C):
    añade la probabilidad de no superarlos, para alertas por parcela.
    """
    times = list(daily.get("time", []))
    raw_rain = _members(daily, "precipitation_sum")
    tmin = _apply_topography(_members(daily, "temperature_2m_min"), daily, topo)
    calibration = calibration or {}
    months = [int(day[5:7]) for day in times]
    thresholds = np.array([float((calibration.get(m) or {}).get("umbral_modelo_mm") or RAIN_DAY_MM) for m in months])
    factors = np.array([float((calibration.get(m) or {}).get("factor_cantidad") or 1.0) for m in months])
    rain = raw_rain * factors if raw_rain.size else raw_rain

    days: List[Dict[str, Any]] = []
    kept: List[int] = []
    for index, day in enumerate(times):
        r = rain[:, index] if rain.size else np.array([])
        r_raw = raw_rain[:, index] if raw_rain.size else np.array([])
        t = tmin[:, index] if tmin.size else np.array([])
        r_valid, t_valid = np.isfinite(r), np.isfinite(t)
        if r_valid.sum() < MIN_MEMBERS_PER_DAY or t_valid.sum() < MIN_MEMBERS_PER_DAY:
            continue
        kept.append(index)
        prob_frost = _prob(t <= 0.0, t_valid)
        tmin_p50 = _pct(t, 50)
        days.append(
            {
                "fecha": day,
                "miembros": int(min(r_valid.sum(), t_valid.sum())),
                "lluvia": {
                    # Día con lluvia: el miembro supera el umbral calibrado del mes (equivale a >= 1 mm observado).
                    "prob_ge_1mm_pct": _prob(r_raw >= thresholds[index], r_valid),
                    "prob_ge_1mm_sin_calibrar_pct": _prob(r_raw >= RAIN_DAY_MM, r_valid),
                    "prob_ge_10mm_pct": _prob(r >= HEAVY_RAIN_MM, r_valid),
                    "mm_p10": _pct(r, 10),
                    "mm_p50": _pct(r, 50),
                    "mm_p90": _pct(r, 90),
                },
                "helada": {
                    "prob_tmin_le_0_pct": prob_frost,
                    "prob_tmin_le_m2_pct": _prob(t <= -2.0, t_valid),
                    "tmin_p10_c": _pct(t, 10),
                    "tmin_p50_c": tmin_p50,
                    "tmin_p90_c": _pct(t, 90),
                    "nivel_riesgo": frost_risk_level(prob_frost, tmin_p50),
                    **(
                        {
                            "prob_tmin_le_umbral_cultivo_pct": _prob(t <= frost_thresholds[0], t_valid),
                            "prob_tmin_le_dano_cultivo_pct": _prob(t <= frost_thresholds[1], t_valid),
                        }
                        if frost_thresholds
                        else {}
                    ),
                },
            }
        )

    def window_total(start: int, length: int) -> Optional[Dict[str, Any]]:
        columns = kept[start:start + length]
        if len(columns) < length:
            return None
        # Acumulado por miembro (no suma de percentiles): respeta la coherencia de cada escenario.
        totals = np.nansum(rain[:, columns], axis=1)
        complete = np.isfinite(rain[:, columns]).all(axis=1)
        totals = totals[complete]
        if totals.size < MIN_MEMBERS_PER_DAY:
            return None
        return {
            "desde": times[columns[0]],
            "hasta": times[columns[-1]],
            "mm_p10": _pct(totals, 10),
            "mm_p50": _pct(totals, 50),
            "mm_p90": _pct(totals, 90),
            "prob_ge_20mm_pct": round(100.0 * float((totals >= 20.0).mean()), 0),
        }

    return {
        "dias": days,
        "acumulados": [w for w in (window_total(0, 7), window_total(7, 7)) if w is not None],
    }


def fetch_district_ensemble(
    lat: float,
    lon: float,
    elevation_m: Optional[float],
    calibration: Optional[Dict[int, Dict[str, Any]]] = None,
    topo: Optional[Dict[str, float]] = None,
    frost_thresholds: Optional[tuple[float, float]] = None,
) -> Dict[str, Any]:
    """Pronóstico 15 días para un punto, con caché de 3 h."""
    key = f"{lat:.4f},{lon:.4f},{elevation_m or 0:.0f},{bool(calibration)},{sorted((topo or {}).items())},{frost_thresholds}"
    now = time.monotonic()
    with _lock:
        cached = _cache.get(key)
        if cached and cached[0] > now:
            return cached[1]

    params = {
        "latitude": lat,
        "longitude": lon,
        "daily": "precipitation_sum,temperature_2m_min,cloud_cover_mean,wind_speed_10m_mean",
        "wind_speed_unit": "ms",
        "models": MODELS,
        "forecast_days": FORECAST_DAYS,
        "timezone": "America/Lima",
    }
    if elevation_m is not None and np.isfinite(elevation_m):
        params["elevation"] = round(float(elevation_m))
    response = httpx.get(ENSEMBLE_URL, params=params, timeout=30.0)
    response.raise_for_status()
    payload = response.json()
    if payload.get("error"):
        raise RuntimeError(payload.get("reason", "Error del servicio de ensambles"))

    summary = summarize_ensemble(payload.get("daily", {}), calibration, topo, frost_thresholds)
    result = {
        **summary,
        "fuente": SOURCE,
        "modelos": ["ECMWF IFS ENS 0.25°", "NOAA GEFS 0.25°"],
        "elevacion_ajuste_m": payload.get("elevation"),
        "generado_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "calibracion_local": bool(calibration),
        "ajuste_topografico": bool(topo),
        "nota": (
            "Probabilidad = % de escenarios del ensamble que cumplen la condición. "
            "Temperatura ajustada a la altitud del escenario (DEM 30 m)"
            + (
                " y al drenaje de aire frío según la nubosidad y el viento medios del día "
                "(con nubes de la tarde puede subestimar el enfriamiento nocturno)"
                if topo
                else ""
            )
            + ". "
            + (
                "Lluvia calibrada con la frecuencia observada en SENAMHI y la climatología CHIRPS."
                if calibration
                else "Lluvia sin calibración local."
            )
        ),
    }
    with _lock:
        _cache[key] = (now + CACHE_TTL_S, result)
    return result
