"""Ubicación de parcelas: distrito (polígonos INEI de Ayacucho) y altitud del terreno."""
from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

GEOJSON_PATH = Path(__file__).resolve().parent.parent / "data" / "ayacucho_distritos.geojson"
ELEVATION_URL = "https://api.open-meteo.com/v1/elevation"
ELEVATION_SOURCE = "Copernicus DEM GLO-90 (Open-Meteo Elevation API)"

_lock = threading.Lock()
_districts: Optional[List[Tuple[Dict[str, Any], List[List[List[Tuple[float, float]]]], Tuple[float, float, float, float]]]] = None


def _load() -> list:
    global _districts
    with _lock:
        if _districts is None:
            data = json.loads(GEOJSON_PATH.read_text(encoding="utf-8"))
            items = []
            for feature in data["features"]:
                geometry = feature["geometry"]
                polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
                rings = [[[(float(x), float(y)) for x, y, *_ in ring] for ring in polygon] for polygon in polygons]
                xs = [x for polygon in rings for x, _ in polygon[0]]
                ys = [y for polygon in rings for _, y in polygon[0]]
                items.append((feature["properties"], rings, (min(xs), min(ys), max(xs), max(ys))))
            _districts = items
        return _districts


def _inside_ring(lon: float, lat: float, ring: List[Tuple[float, float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def find_district(lat: float, lon: float) -> Optional[Dict[str, str]]:
    """{'ubigeo', 'nombre'} del distrito de Ayacucho que contiene el punto, o None."""
    for props, polygons, (x0, y0, x1, y1) in _load():
        if not (x0 <= lon <= x1 and y0 <= lat <= y1):
            continue
        for polygon in polygons:
            if _inside_ring(lon, lat, polygon[0]) and not any(_inside_ring(lon, lat, hole) for hole in polygon[1:]):
                return {"ubigeo": str(props["ubigeo"]), "nombre": str(props["nombre"])}
    return None


def terrain_elevation(lat: float, lon: float) -> Optional[float]:
    """Altitud del terreno (m) en el punto; None si el servicio no responde."""
    try:
        response = httpx.get(ELEVATION_URL, params={"latitude": lat, "longitude": lon}, timeout=10.0)
        response.raise_for_status()
        value = response.json()["elevation"][0]
        return float(value) if value is not None else None
    except Exception:
        return None
