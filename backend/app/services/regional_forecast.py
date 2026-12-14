"""
Pronóstico regional precalculado: los 116 distritos y las 5 estaciones, de hoy a +15 días.

Se calcula en segundo plano con el ensamble multimodelo calibrado (ensemble_forecast) cada
REFRESH_HOURS y se sirve desde memoria, para que el mapa abra en menos de 3 s. Las 121 consultas van
en serie, espaciadas y solo con lluvia y mínima, para respetar los límites por minuto de la API
gratuita de Open-Meteo (uso no comercial; un uso comercial requiere su plan Professional).
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from app.services import climatology
from app.services.ensemble_forecast import fetch_district_ensemble
from app.services.risk_scale import RISK_SCALE

logger = logging.getLogger("agroalerta.regional")

REFRESH_HOURS = 6
PAUSE_S = 2.0  # entre consultas: respeta el límite por minuto de Open-Meteo (uso no comercial)

# Escala de palabras para la probabilidad (OMM/TD-N.º 1422: palabra y número juntos).
LIKELIHOOD = ((90, "Muy probable"), (60, "Probable"), (30, "Posible"), (0, "Poco probable"))

_lock = threading.Lock()
_snapshot: Optional[Dict[str, Any]] = None
_running = False
_progress = {"hechos": 0, "total": 0}


def likelihood_word(pct: Optional[float]) -> Optional[str]:
    if pct is None:
        return None
    return next(word for limit, word in LIKELIHOOD if pct >= limit)


def _summarize_location(location: Dict[str, Any]) -> Dict[str, Any]:
    location_id = location["id"]
    reference = (climatology.get_location(location_id) or {}).get("estacion_referencia") or (
        location_id if location["tipo"] == "ESTACION" else None
    )
    altitude = location["altitudes_m"].get("mediana")
    forecast = fetch_district_ensemble(
        location["lat"], location["lon"], altitude, climatology.monthly_calibration(location_id), None, None, reference,
        retries=3,
    )
    days: List[Dict[str, Any]] = []
    for day in forecast["dias"]:
        frost, rain = day["helada"], day["lluvia"]
        days.append({
            "fecha": day["fecha"],
            "modelos": day.get("modelos"),
            "helada_nivel": frost["nivel_riesgo"],
            "helada_prob": frost["prob_tmin_le_0_pct"],
            "tmin_p50": frost["tmin_p50_c"],
            "tmin_p10": frost["tmin_p10_c"],
            "lluvia_prob": rain["prob_ge_1mm_pct"],
            "lluvia_mm": rain["mm_p50"],
            "lluvia_fuerte_prob": rain["prob_ge_10mm_pct"],
        })
    return {
        "id": location_id,
        "tipo": location["tipo"],
        "nombre": location["nombre"],
        "provincia": location.get("provincia"),
        "lat": location["lat"],
        "lon": location["lon"],
        "altitud_m": altitude,
        "estacion_referencia": reference,
        "dias": days,
        "acumulados": forecast.get("acumulados", []),
    }


def build_snapshot(locations: List[Dict[str, Any]]) -> Dict[str, Any]:
    global _progress
    _progress = {"hechos": 0, "total": len(locations)}
    results: Dict[str, Any] = {}
    errors: List[str] = []

    # Secuencial y espaciado: la cuota gratuita de Open-Meteo se mide por minuto, hora y día.
    for location in locations:
        try:
            results[location["id"]] = _summarize_location(location)
        except Exception as exc:  # un distrito fallido no detiene el resto
            errors.append(location["id"])
            logger.warning("Pronóstico regional sin datos para %s: %s", location["id"], exc)
        finally:
            _progress["hechos"] += 1
        time.sleep(PAUSE_S)
    fechas = sorted({d["fecha"] for item in results.values() for d in item["dias"]})
    return {
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "fechas": fechas,
        "ubicaciones": results,
        "sin_datos": errors,
        "fuente": "Ensamble multimodelo calibrado (ECMWF IFS y AIFS, NOAA GEFS, ECCC GEPS, UKMO MOGREPS-G)",
        "niveles_helada": {level: {"etiqueta": spec["etiqueta"], "color": spec["color_hex"], "accion": spec["accion"]}
                           for level, spec in RISK_SCALE.items()},
        "escala_probabilidad": [{"desde_pct": limit, "palabra": word} for limit, word in LIKELIHOOD],
    }


def refresh() -> Dict[str, Any]:
    """Recalcula el pronóstico regional (bloqueante; usar en un hilo)."""
    global _snapshot, _running
    from app.services.ml_engine import ml_engine

    with _lock:
        if _running:
            return {"estado": "EN_CURSO"}
        _running = True
    try:
        started = time.monotonic()
        snapshot = build_snapshot([loc for loc in ml_engine.get_forecast_locations() if loc.get("lat") is not None])
        snapshot["segundos_calculo"] = round(time.monotonic() - started, 1)
        with _lock:
            _snapshot = snapshot
        save_snapshot(snapshot)
        logger.info("Pronóstico regional listo: %s ubicaciones en %s s", len(snapshot["ubicaciones"]), snapshot["segundos_calculo"])
        return {"estado": "OK", "ubicaciones": len(snapshot["ubicaciones"])}
    finally:
        with _lock:
            _running = False


CACHE_KEY = "pronostico_regional"


def save_snapshot(snapshot: Dict[str, Any]) -> bool:
    """Guarda el pronóstico en la base de datos para no perderlo si el servidor se reinicia."""
    from app.accounts import db

    if not db.is_ready():
        return False
    try:
        generated = datetime.fromisoformat(snapshot["generado_utc"]).astimezone(timezone.utc).replace(tzinfo=None)
        content = json.dumps(snapshot, ensure_ascii=False)
        with db.get_engine().begin() as conn:
            conn.execute(db.cache_entries.delete().where(db.cache_entries.c.clave == CACHE_KEY))
            conn.execute(db.cache_entries.insert().values(clave=CACHE_KEY, generado_en=generated, contenido=content))
        return True
    except Exception:
        logger.exception("No se pudo guardar el pronóstico regional")
        return False


def load_saved_snapshot(max_age_hours: float = REFRESH_HOURS) -> Optional[float]:
    """Carga el último pronóstico guardado si tiene menos de max_age_hours. Devuelve su edad en horas."""
    global _snapshot
    from app.accounts import db

    if not db.is_ready():
        return None
    try:
        with db.get_engine().connect() as conn:
            row = conn.execute(db.cache_entries.select().where(db.cache_entries.c.clave == CACHE_KEY)).first()
    except Exception:
        logger.exception("No se pudo leer el pronóstico regional guardado")
        return None
    if row is None:
        return None
    age_h = (datetime.now(timezone.utc).replace(tzinfo=None) - row.generado_en).total_seconds() / 3600
    if age_h >= max_age_hours:
        return None
    with _lock:
        if _snapshot is None:
            _snapshot = json.loads(row.contenido)
    logger.info("Pronóstico regional recuperado de la base de datos (%.1f h)", age_h)
    return age_h


def current() -> Dict[str, Any]:
    with _lock:
        if _snapshot is not None:
            return _snapshot
        return {"estado": "CALCULANDO", "progreso": dict(_progress)}


def set_snapshot(snapshot: Dict[str, Any]) -> None:
    """Pruebas: fijar un pronóstico regional."""
    global _snapshot
    with _lock:
        _snapshot = snapshot


def warm_response_caches() -> None:
    """Recalcula Resumen, mapa de estaciones y alertas para que ninguna visita espere el cálculo."""
    from app.services.ml_engine import ml_engine

    with ml_engine_cache_lock():
        cache = getattr(ml_engine, "_response_cache", None)
        if cache is not None:
            cache.clear()
    for name, call in (
        ("resumen", ml_engine.get_dashboard_summary),
        ("mapa", ml_engine.get_datos_mapa),
        ("alertas", ml_engine.get_alertas_activas),
    ):
        try:
            call()
        except Exception:
            logger.exception("No se pudo precalcular %s", name)


def ml_engine_cache_lock():
    from app.services.ml_engine import _RESPONSE_CACHE_LOCK

    return _RESPONSE_CACHE_LOCK


async def scheduler_loop() -> None:
    """Al iniciar y cada REFRESH_HOURS: pronóstico regional y cachés de respuesta precalculadas."""
    await asyncio.sleep(5)
    # Tras un reinicio, se usa el último pronóstico guardado y se recalcula cuando le toca.
    age_h = await asyncio.to_thread(load_saved_snapshot)
    if age_h is not None:
        await asyncio.to_thread(warm_response_caches)
        await asyncio.sleep(max(60.0, (REFRESH_HOURS - age_h) * 3600))
    while True:
        try:
            await asyncio.to_thread(warm_response_caches)
            await asyncio.to_thread(refresh)
        except Exception:
            logger.exception("Falló el precálculo regional")
        await asyncio.sleep(REFRESH_HOURS * 3600 / 2)  # cachés cada 3 h; el ensamble se renueva cada 6 h
        try:
            await asyncio.to_thread(warm_response_caches)
        except Exception:
            logger.exception("Falló el precálculo de cachés")
        await asyncio.sleep(REFRESH_HOURS * 3600 / 2)
