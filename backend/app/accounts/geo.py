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


# ---------------------------------------------------------------------------
# Contorno de la parcela
# ---------------------------------------------------------------------------
EARTH_RADIUS_M = 6378137.0  # WGS84, como turf.js / Google Maps computeArea
MAX_VERTICES = 200


def polygon_area_ha(ring: List[Tuple[float, float]]) -> float:
    """Área geodésica (ha) de un anillo [(lon, lat), ...] sobre la esfera (Chamberlain y Duquette 2007)."""
    import math

    points = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    n = len(points)
    if n < 3:
        return 0.0
    total = 0.0
    for i in range(n):
        lower_lon = points[i][0]
        middle_lat = points[(i + 1) % n][1]
        upper_lon = points[(i + 2) % n][0]
        total += (math.radians(upper_lon) - math.radians(lower_lon)) * math.sin(math.radians(middle_lat))
    area_m2 = abs(total * EARTH_RADIUS_M ** 2 / 2.0)
    return area_m2 / 10_000.0


def polygon_centroid(ring: List[Tuple[float, float]]) -> Tuple[float, float]:
    """Centroide (lat, lon) del anillo; en parcelas agrícolas el error planar es despreciable."""
    points = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    area = cx = cy = 0.0
    for i in range(len(points)):
        x0, y0 = points[i]
        x1, y1 = points[(i + 1) % len(points)]
        cross = x0 * y1 - x1 * y0
        area += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    if abs(area) < 1e-15:
        xs, ys = zip(*points)
        return sum(ys) / len(ys), sum(xs) / len(xs)
    area *= 0.5
    return cy / (6 * area), cx / (6 * area)


def _segments_cross(p1, p2, p3, p4) -> bool:
    def orient(a, b, c):
        value = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1])
        return 0 if abs(value) < 1e-18 else (1 if value > 0 else 2)

    o1, o2, o3, o4 = orient(p1, p2, p3), orient(p1, p2, p4), orient(p3, p4, p1), orient(p3, p4, p2)
    return o1 != o2 and o3 != o4 and 0 not in (o1, o2, o3, o4)


def polygon_self_intersects(ring: List[Tuple[float, float]]) -> bool:
    points = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    n = len(points)
    edges = [(points[i], points[(i + 1) % n]) for i in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            if abs(i - j) <= 1 or (i == 0 and j == n - 1):
                continue
            if _segments_cross(*edges[i], *edges[j]):
                return True
    return False


# ---------------------------------------------------------------------------
# Búsqueda de lugares
# ---------------------------------------------------------------------------
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
AYACUCHO_VIEWBOX = (-75.30, -12.10, -72.70, -15.70)  # oeste, norte, este, sur
_nominatim_lock = threading.Lock()
_nominatim_last = 0.0
_search_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}


def _fold(text: str) -> str:
    import unicodedata

    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii").lower().strip()


def parse_coordinates(text: str) -> Optional[Tuple[float, float]]:
    """'-13.16, -74.22' o '-13.16 -74.22' -> (lat, lon)."""
    import re

    match = re.fullmatch(r"\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*", text)
    if not match:
        return None
    lat, lon = (float(v.replace(",", ".")) for v in match.groups())
    if lat > 0:
        lat = -lat  # en Perú siempre son negativas; se acepta si el usuario omitió el signo
    if lon > 0:
        lon = -lon
    return (lat, lon) if -90 <= lat <= 90 and -180 <= lon <= 180 else None


def search_districts(query: str, limit: int = 5) -> List[Dict[str, Any]]:
    folded = _fold(query)
    out = []
    for props, polygons, (x0, y0, x1, y1) in _load():
        name = str(props["nombre"])
        if folded and folded in _fold(name):
            lat, lon = polygon_centroid(max((p[0] for p in polygons), key=len))
            out.append({
                "nombre": f"Distrito {name.title()}",
                "detalle": f"Ubigeo {props['ubigeo']}",
                "tipo": "distrito",
                "lat": round(lat, 6), "lon": round(lon, 6),
                "bbox": [round(y0, 5), round(x0, 5), round(y1, 5), round(x1, 5)],  # sur, oeste, norte, este
            })
    out.sort(key=lambda r: (not _fold(r["nombre"]).startswith("distrito " + folded), r["nombre"]))
    return out[:limit]


def search_places(query: str, user_agent: str, limit: int = 6) -> List[Dict[str, Any]]:
    """Centros poblados, anexos y lugares de Ayacucho en OpenStreetMap (Nominatim).

    Respeta la política de uso de Nominatim: identificación de la app, máximo 1 solicitud por
    segundo desde este servidor y caché de 24 h por consulta.
    """
    import time

    global _nominatim_last
    key = _fold(query)
    cached = _search_cache.get(key)
    if cached and cached[0] > time.time():
        return cached[1]
    with _nominatim_lock:
        wait = 1.05 - (time.time() - _nominatim_last)
        if wait > 0:
            time.sleep(wait)
        _nominatim_last = time.time()
        try:
            response = httpx.get(
                NOMINATIM_URL,
                params={
                    "q": query, "format": "jsonv2", "countrycodes": "pe", "limit": limit,
                    "viewbox": ",".join(str(v) for v in AYACUCHO_VIEWBOX), "bounded": 1,
                    "accept-language": "es", "addressdetails": 0,
                },
                headers={"User-Agent": user_agent},
                timeout=10.0,
            )
            response.raise_for_status()
            items = response.json()
        except Exception:
            return []
    results = []
    seen = set()
    for item in items:
        try:
            lat, lon = float(item["lat"]), float(item["lon"])
        except (KeyError, ValueError):
            continue
        if find_district(lat, lon) is None:
            continue
        bbox = item.get("boundingbox")
        parts = [p.strip() for p in str(item.get("display_name", "")).split(",")]
        dedupe_key = (_fold(parts[0] if parts else ""), _fold(", ".join(parts[1:4])))
        if dedupe_key in seen:
            continue  # OSM suele tener el pueblo y su límite administrativo con el mismo nombre
        seen.add(dedupe_key)
        results.append({
            "nombre": parts[0] if parts else query,
            "detalle": ", ".join(parts[1:4]),
            "tipo": str(item.get("type") or item.get("category") or "lugar"),
            "lat": round(lat, 6), "lon": round(lon, 6),
            "bbox": [float(bbox[0]), float(bbox[2]), float(bbox[1]), float(bbox[3])] if bbox and len(bbox) == 4 else None,
        })
    _search_cache[key] = (time.time() + 86_400, results)
    return results
