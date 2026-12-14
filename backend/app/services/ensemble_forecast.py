"""Pronóstico probabilístico de lluvia y helada a 15 días (ensamble multimodelo calibrado).

Fuentes (vía Open-Meteo Ensemble API; datos ECMWF bajo CC-BY-4.0):
* ECMWF IFS ENS (Unión Europea, 51 miembros, 15 días)
* ECMWF AIFS ENS (Unión Europea, modelo de IA, 51 miembros, 15 días)
* NOAA GEFS (EE. UU., 31 miembros, 10 días)
* ECCC GEPS (Canadá, 21 miembros, 16 días)
* UK Met Office MOGREPS-G (Reino Unido, 18 miembros, 10 días)
Se eligieron por su acierto en Ayacucho (scripts/build_ensemble_calibration.py): ICON (DWD) y
JMA tuvieron mayor error y no se usan.

Calibración por modelo, estación de referencia y trimestre (MOS de sesgo), a partir de sus
pronósticos a 1 día frente a SENAMHI: se resta el sesgo de Tmin a cada miembro, el día con lluvia
usa el umbral del modelo que iguala la frecuencia observada y la cantidad se escala con su factor.
Cada modelo pesa lo mismo (no gana el que tiene más miembros); la probabilidad es la media de
las probabilidades de cada modelo disponible ese día.

Ajuste local adicional: altitud real del escenario y, en fondo de valle o ladera, el drenaje de
aire frío (TPI/CAD), miembro por miembro según su nubosidad y viento.
"""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
import numpy as np

from app.services.agro_physics import compute_topographic_thermal_offset
from app.services.risk_scale import frost_risk_level

logger = logging.getLogger("agroalerta.ensemble")

ENSEMBLE_URL = "https://ensemble-api.open-meteo.com/v1/ensemble"
MODELS = "ecmwf_ifs025,ecmwf_aifs025_ensemble,gfs025,gem_global_ensemble,ukmo_global_ensemble_20km"
MODEL_NAMES = {
    "ecmwf_ifs025_ensemble": "ECMWF IFS ENS (UE)",
    "ecmwf_aifs025_ensemble": "ECMWF AIFS ENS (UE, IA)",
    "ncep_gefs025": "NOAA GEFS (EE. UU.)",
    "gem_global_ensemble": "ECCC GEPS (Canadá)",
    "ukmo_global_ensemble_20km": "UK Met Office MOGREPS-G",
}
CALIBRATION_PATH = Path(__file__).resolve().parent.parent / "data" / "calibracion_ensamble.json"
SEASONS = {12: "DEF", 1: "DEF", 2: "DEF", 3: "MAM", 4: "MAM", 5: "MAM", 6: "JJA", 7: "JJA", 8: "JJA", 9: "SON", 10: "SON", 11: "SON"}
FORECAST_DAYS = 16
MIN_MEMBERS_PER_DAY = 20          # días con menos miembros se descartan (fin del horizonte GEFS/ECMWF)
CACHE_TTL_S = 3 * 3600            # el ensamble ECMWF se actualiza cada 6 h
RAIN_DAY_MM = 1.0                 # día con lluvia (umbral OMM habitual)
HEAVY_RAIN_MM = 10.0
SOURCE = "Ensamble multimodelo ECMWF IFS + AIFS, NOAA GEFS, ECCC GEPS y UKMO MOGREPS-G vía Open-Meteo, calibrado con SENAMHI"
_model_calibration: Optional[Dict[str, Any]] = None

_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}
_lock = threading.Lock()


def _members(daily: Dict[str, Any], prefix: str) -> np.ndarray:
    """Matriz (miembros x días) con NaN donde falta dato."""
    keys = [key for key in daily if key.startswith(prefix)]
    rows = [[np.nan if value is None else float(value) for value in daily[key]] for key in keys]
    return np.array(rows, dtype=float) if rows else np.empty((0, len(daily.get("time", []))))


def _model_of(key: str, prefix: str) -> str:
    """'temperature_2m_min_member07_ncep_gefs025' -> 'ncep_gefs025' ('' si no indica modelo)."""
    rest = key[len(prefix):].lstrip("_")
    return re.sub(r"^member\d+_?", "", rest)


def _model_index(daily: Dict[str, Any], prefix: str) -> List[str]:
    return [_model_of(key, prefix) for key in daily if key.startswith(prefix)]


def load_model_calibration() -> Dict[str, Any]:
    global _model_calibration
    with _lock:
        if _model_calibration is None:
            _model_calibration = json.loads(CALIBRATION_PATH.read_text(encoding="utf-8")) if CALIBRATION_PATH.exists() else {}
        return _model_calibration


def station_model_calibration(station_id: Optional[str]) -> Dict[str, Any]:
    """Calibración por modelo de la estación SENAMHI de referencia ({} si no hay)."""
    if not station_id:
        return {}
    return (load_model_calibration().get("estaciones") or {}).get(str(station_id).zfill(6), {})


def _weights(models: List[str], valid: np.ndarray) -> np.ndarray:
    """Peso por miembro para que cada modelo disponible ese día pese lo mismo."""
    weights = np.zeros(len(models))
    available = [m for m in dict.fromkeys(models) if any(valid[i] for i, mm in enumerate(models) if mm == m)]
    for model in available:
        idx = [i for i, mm in enumerate(models) if mm == model and valid[i]]
        for i in idx:
            weights[i] = 1.0 / (len(available) * len(idx))
    return weights


def _wprob(mask: np.ndarray, weights: np.ndarray) -> Optional[float]:
    total = weights.sum()
    return float(round(100.0 * float(weights[mask].sum()) / float(total), 0)) if total > 0 else None


def _wpct(values: np.ndarray, weights: np.ndarray, q: float) -> Optional[float]:
    ok = np.isfinite(values) & (weights > 0)
    if not ok.any():
        return None
    v, w = values[ok], weights[ok]
    order = np.argsort(v)
    v, w = v[order], w[order]
    cum = (np.cumsum(w) - 0.5 * w) / w.sum()
    return round(float(np.interp(q / 100.0, cum, v)), 1)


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
    model_calibration: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Convierte la respuesta diaria por miembro en probabilidades y percentiles por día.

    `frost_thresholds` = (umbral de alerta, umbral de daño) del cultivo en su etapa actual (°C):
    añade la probabilidad de no superarlos, para alertas por parcela.
    `model_calibration` = calibración por modelo de la estación de referencia (sesgo de Tmin,
    umbral y factor de lluvia por trimestre); sin ella se usa la calibración climatológica.
    """
    times = list(daily.get("time", []))
    raw_rain = _members(daily, "precipitation_sum")
    rain_models = _model_index(daily, "precipitation_sum")
    tmin = _members(daily, "temperature_2m_min")
    tmin_models = _model_index(daily, "temperature_2m_min")
    calibration = calibration or {}
    model_calibration = model_calibration or {}
    months = [int(day[5:7]) for day in times]

    def model_params(model: str, month: int) -> Optional[Dict[str, Any]]:
        entry = model_calibration.get(model)
        if not entry:
            return None
        return (entry.get("temporadas") or {}).get(SEASONS[month]) or entry.get("anual")

    # Corrección de sesgo de Tmin por modelo y trimestre.
    if tmin.size:
        for row, model in enumerate(tmin_models):
            for col, month in enumerate(months):
                params = model_params(model, month)
                if params:
                    tmin[row, col] -= float(params["sesgo_tmin_c"])
    tmin = _apply_topography(tmin, daily, topo)

    # Umbral de día con lluvia y factor de cantidad por miembro y día.
    thresholds = np.ones_like(raw_rain) * RAIN_DAY_MM
    factors = np.ones_like(raw_rain)
    for row, model in enumerate(rain_models):
        for col, month in enumerate(months):
            params = model_params(model, month)
            fallback = calibration.get(month) or {}
            thresholds[row, col] = float((params or {}).get("umbral_lluvia_mm") or fallback.get("umbral_modelo_mm") or RAIN_DAY_MM)
            factors[row, col] = float((params or {}).get("factor_lluvia") or fallback.get("factor_cantidad") or 1.0)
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
        rw = _weights(rain_models, r_valid)
        tw = _weights(tmin_models, t_valid)
        prob_frost = _wprob(np.where(t_valid, t <= 0.0, False), tw)
        tmin_p50 = _wpct(t, tw, 50)
        models_today = sorted({m for m, ok in zip(tmin_models, t_valid) if ok})
        days.append(
            {
                "fecha": day,
                "miembros": int(min(r_valid.sum(), t_valid.sum())),
                "modelos": len(models_today),
                "lluvia": {
                    "prob_ge_1mm_pct": _wprob(np.where(r_valid, r_raw >= thresholds[:, index], False), rw),
                    "prob_ge_1mm_sin_calibrar_pct": _wprob(np.where(r_valid, r_raw >= RAIN_DAY_MM, False), rw),
                    "prob_ge_10mm_pct": _wprob(np.where(r_valid, r >= HEAVY_RAIN_MM, False), rw),
                    "mm_p10": _wpct(r, rw, 10),
                    "mm_p50": _wpct(r, rw, 50),
                    "mm_p90": _wpct(r, rw, 90),
                },
                "helada": {
                    "prob_tmin_le_0_pct": prob_frost,
                    "prob_tmin_le_m2_pct": _wprob(np.where(t_valid, t <= -2.0, False), tw),
                    "tmin_p10_c": _wpct(t, tw, 10),
                    "tmin_p50_c": tmin_p50,
                    "tmin_p90_c": _wpct(t, tw, 90),
                    "nivel_riesgo": frost_risk_level(prob_frost, tmin_p50),
                    **(
                        {
                            "prob_tmin_le_umbral_cultivo_pct": _wprob(np.where(t_valid, t <= frost_thresholds[0], False), tw),
                            "prob_tmin_le_dano_cultivo_pct": _wprob(np.where(t_valid, t <= frost_thresholds[1], False), tw),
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
        if complete.sum() < MIN_MEMBERS_PER_DAY:
            return None
        weights = _weights(rain_models, complete)
        return {
            "desde": times[columns[0]],
            "hasta": times[columns[-1]],
            "mm_p10": _wpct(totals, weights, 10),
            "mm_p50": _wpct(totals, weights, 50),
            "mm_p90": _wpct(totals, weights, 90),
            "prob_ge_20mm_pct": _wprob(complete & (totals >= 20.0), weights),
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
    station_id: Optional[str] = None,
    retries: int = 0,
) -> Dict[str, Any]:
    """Pronóstico 15 días para un punto, con caché de 3 h. `station_id`: estación SENAMHI de referencia.

    Sin ajuste de terreno solo se piden lluvia y mínima (la consulta pesa la mitad en la cuota de
    Open-Meteo). `retries`: reintentos con espera creciente si el servicio responde 429.
    """
    key = f"{lat:.4f},{lon:.4f},{elevation_m or 0:.0f},{bool(calibration)},{sorted((topo or {}).items())},{frost_thresholds},{station_id}"
    now = time.monotonic()
    with _lock:
        cached = _cache.get(key)
        if cached and cached[0] > now:
            return cached[1]

    params = {
        "latitude": lat,
        "longitude": lon,
        "daily": "precipitation_sum,temperature_2m_min" + (",cloud_cover_mean,wind_speed_10m_mean" if topo else ""),
        "wind_speed_unit": "ms",
        "models": MODELS,
        "forecast_days": FORECAST_DAYS,
        "timezone": "America/Lima",
    }
    if elevation_m is not None and np.isfinite(elevation_m):
        params["elevation"] = round(float(elevation_m))
    for attempt in range(retries + 1):
        response = httpx.get(ENSEMBLE_URL, params=params, timeout=45.0)
        if response.status_code != 429 or attempt == retries:
            break
        time.sleep(30 * (attempt + 1))
    response.raise_for_status()
    payload = response.json()
    if payload.get("error"):
        raise RuntimeError(payload.get("reason", "Error del servicio de ensambles"))

    model_calibration = station_model_calibration(station_id)
    daily = payload.get("daily", {})
    summary = summarize_ensemble(daily, calibration, topo, frost_thresholds, model_calibration)
    present = sorted(set(_model_index(daily, "temperature_2m_min")))
    result = {
        **summary,
        "fuente": SOURCE,
        "modelos": [MODEL_NAMES.get(m, m) for m in present],
        "estacion_calibracion": station_id if model_calibration else None,
        "elevacion_ajuste_m": payload.get("elevation"),
        "generado_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "calibracion_local": bool(calibration) or bool(model_calibration),
        "ajuste_topografico": bool(topo),
        "nota": (
            "Probabilidad = promedio, entre modelos, del % de escenarios que cumplen la condición. "
            + ("Tmin corregida del sesgo de cada modelo frente a SENAMHI y ajustada a la altitud del escenario (DEM 30 m)"
               if model_calibration else "Temperatura ajustada a la altitud del escenario (DEM 30 m)")
            + (
                " y al drenaje de aire frío según la nubosidad y el viento medios del día "
                "(con nubes de la tarde puede subestimar el enfriamiento nocturno)"
                if topo
                else ""
            )
            + ". "
            + (
                "Lluvia calibrada por modelo con la frecuencia y cantidad observadas en SENAMHI."
                if model_calibration
                else "Lluvia calibrada con la frecuencia observada en SENAMHI y la climatología CHIRPS."
                if calibration
                else "Lluvia sin calibración local."
            )
        ),
    }
    with _lock:
        _cache[key] = (now + CACHE_TTL_S, result)
    return result
