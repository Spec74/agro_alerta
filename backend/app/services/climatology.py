"""Climatología por ubicación (lluvia CHIRPS, heladas de la estación SENAMHI de referencia, calibración ERA5).

La genera scripts/build_climatology.py.
"""
from __future__ import annotations

import json
import logging
import threading
from pathlib import Path
from typing import Any, Dict, Optional

logger = logging.getLogger("agroalerta.climatology")

CLIMATOLOGY_PATH = Path(__file__).resolve().parent.parent / "data" / "climatologia_ayacucho.json"

_lock = threading.Lock()
_data: Optional[Dict[str, Any]] = None


def _load() -> Dict[str, Any]:
    global _data
    with _lock:
        if _data is None:
            if CLIMATOLOGY_PATH.exists():
                _data = json.loads(CLIMATOLOGY_PATH.read_text(encoding="utf-8"))
            else:
                logger.warning("No existe %s; el pronóstico se mostrará sin calibrar.", CLIMATOLOGY_PATH)
                _data = {"ubicaciones": {}, "fuentes": {}}
        return _data


def get_location(location_id: str) -> Optional[Dict[str, Any]]:
    return _load()["ubicaciones"].get(str(location_id).zfill(6))


def sources() -> Dict[str, str]:
    return dict(_load().get("fuentes", {}))


def monthly_calibration(location_id: str) -> Dict[int, Dict[str, Any]]:
    """{mes: {umbral_modelo_mm, factor_cantidad, ...}} o {} si no hay climatología."""
    location = get_location(location_id)
    if not location:
        return {}
    return {int(month["mes"]): month.get("calibracion") or {} for month in location.get("mensual", [])}


def station(station_id: str) -> Optional[Dict[str, Any]]:
    """Metadatos de una estación SENAMHI de referencia (nombre, altitud, temperatura media típica diaria)."""
    return (_load().get("estaciones") or {}).get(str(station_id).zfill(6))


def typical_sowing_date(location_id: Optional[str], today: Optional["date"] = None) -> Optional["date"]:
    """Fecha de siembra de la campaña actual = inicio típico de lluvias del distrito (mediana CHIRPS).

    Si en la campaña actual aún no llega esa fecha, se devuelve la de la campaña anterior solo si
    todavía estamos dentro de su ciclo (antes de setiembre); si no, None (aún no se siembra).
    """
    from datetime import date as _date

    if not location_id:
        return None
    location = get_location(location_id)
    onset = ((location or {}).get("inicio_lluvias") or {}).get("fecha_p50")
    if not onset:
        return None
    today = today or _date.today()
    month, day = (int(x) for x in onset.split("-"))
    season_year = today.year if today.month >= 8 else today.year - 1
    sowing = _date(season_year if month >= 8 else season_year + 1, month, day)
    return sowing if sowing <= today else None
