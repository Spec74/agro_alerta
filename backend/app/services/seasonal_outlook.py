"""
Perspectiva estacional de lluvia por distrito según la fase de El Niño-Oscilación del Sur.

Fase actual: índice ONI de NOAA CPC. Para esa fase se muestra cómo fue cada mes de la temporada
(set-abr) en los años 1991-2025 con la misma fase, frente a los terciles CHIRPS 1991-2020 del propio
distrito. Es una perspectiva empírica y verificable.

No se usa el pronóstico estacional ECMWF SEAS5 de Open-Meteo: sin sus retropronósticos (hindcast,
solo en el Copernicus CDS con clave) no se puede quitar su sesgo húmedo en los Andes; en diciembre
de 2026 daba 69-100 % de meses "lluviosos" de enero a mayo, también en meses secos.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Dict, Optional

import httpx

from app.services import climatology

ONI_URL = "https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt"
ONI_TTL_S = 24 * 3600
ENSO_THRESHOLD = 0.5

_lock = threading.Lock()
_oni_cache: Optional[tuple[float, Dict[str, Any]]] = None

FASES = {
    "nino": "El Niño",
    "nina": "La Niña",
    "neutro": "Neutral",
}


def enso_phase(anomaly: float) -> str:
    if anomaly >= ENSO_THRESHOLD:
        return "nino"
    if anomaly <= -ENSO_THRESHOLD:
        return "nina"
    return "neutro"


def parse_oni(text: str) -> Dict[str, Any]:
    """Último valor del ONI: {'temporada': 'SON', 'anio': 2026, 'anomalia_c': 2.73, 'fase': 'nino'}."""
    rows = [line.split() for line in text.splitlines()[1:] if line.strip()]
    seas, year, _, anom = rows[-1][:4]
    anomaly = float(anom)
    return {
        "temporada": seas,
        "anio": int(year),
        "anomalia_c": anomaly,
        "fase": enso_phase(anomaly),
        "fase_nombre": FASES[enso_phase(anomaly)],
        "ultimos": [{"temporada": r[0], "anio": int(r[1]), "anomalia_c": float(r[3])} for r in rows[-6:]],
        "fuente": "NOAA CPC · Oceanic Niño Index (ONI)",
    }


def current_oni() -> Optional[Dict[str, Any]]:
    """ONI más reciente (caché 24 h). None si NOAA no responde."""
    global _oni_cache
    now = time.time()
    with _lock:
        if _oni_cache and _oni_cache[0] > now:
            return _oni_cache[1]
    try:
        response = httpx.get(ONI_URL, timeout=20.0)
        response.raise_for_status()
        value = parse_oni(response.text)
    except Exception:
        return _oni_cache[1] if _oni_cache else None
    with _lock:
        _oni_cache = (now + ONI_TTL_S, value)
    return value


def history_for_phase(location: Dict[str, Any], fase: str) -> Optional[Dict[str, Any]]:
    data = (location.get("enso_lluvia") or {}).get(fase)
    if not data or not data.get("mensual"):
        return None
    return {"fase": fase, "fase_nombre": FASES[fase], **data}


def seasonal_outlook(location_id: str) -> Dict[str, Any]:
    """Perspectiva para un distrito o estación. ValueError si no hay climatología."""
    location = climatology.get_location(location_id)
    if location is None:
        raise ValueError(f"Sin climatología para {location_id}")
    oni = current_oni()
    return {
        "id": location_id,
        "enso": oni,
        "historico": history_for_phase(location, oni["fase"]) if oni else None,
        "todas_las_fases": {
            fase: history_for_phase(location, fase) for fase in FASES
        },
        "terciles": "Seco: por debajo del tercio más seco de 1991-2020 (CHIRPS del distrito); "
                    "lluvioso: por encima del tercio más lluvioso. En un año cualquiera cada uno ocurre 1 de cada 3 veces.",
        "fuente": "CHIRPS 1991-2025 del distrito agrupado por la fase ENSO de cada temporada (ONI de NDJ, NOAA CPC)",
    }
