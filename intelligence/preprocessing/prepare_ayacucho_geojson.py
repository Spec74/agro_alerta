import argparse
import io
import json
import re
import unicodedata
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

import pandas as pd


SOURCE_URL = (
    "https://data.humdata.org/dataset/54fc7f4d-f4c0-4892-91f6-2fe7c1ecf363/"
    "resource/63647792-0951-40d2-a30e-4a0e60f7a176/download/per_admin_boundaries.geojson.zip"
)
SOURCE_NAME = "Peru - Subnational Administrative Boundaries (IGN / OCHA ROLAC)"
SOURCE_LICENSE = "Creative Commons Attribution for Intergovernmental Organisations (CC BY-IGO)"
SIMPLIFICATION_TOLERANCE = 0.002
EXPECTED_SOURCE_DISTRICTS = 119
EXPECTED_DISTRICTS = 116

ALIASES = {
    "ACOS VINCHOS": "ACOSVINCHOS",
    "ANDRES AVELINO CACERES DORREGARAY": "ANDRES AVELINO CACERES",
    "HUAYA": "HUALLA",
    "ORONCCOY": "ORONQOY",
    "SACSAMARCA": "SACCSAMARCA",
    "SAN FRANCISCO DE RAVACAYCO": "SAN FRANCISCO DE RIVACAYCO",
    "VILCAS HUAMAN": "VILCASHUAMAN",
}
FALLBACK_POINTS = {
    ("LA MAR", "NINABAMBA"): {
        "lat": -13.0895924,
        "lon": -73.9161840,
        "name": "Ninabamba",
        "osm_url": "https://www.openstreetmap.org/relation/16182352",
    },
    ("LA MAR", "PATIBAMBA"): {
        "lat": -13.0623293,
        "lon": -73.9418751,
        "name": "San Francisco Patibamba",
        "osm_url": "https://www.openstreetmap.org/node/3625606655",
    },
}


def normalize_name(value: Any) -> str:
    decomposed = unicodedata.normalize("NFKD", str(value))
    unaccented = "".join(char for char in decomposed if not unicodedata.combining(char))
    return re.sub(r"\s+", " ", unaccented.upper()).strip()


def canonical_name(value: Any) -> str:
    normalized = normalize_name(value)
    return ALIASES.get(normalized, normalized)


def point_segment_distance(
    point: tuple[float, float],
    start: tuple[float, float],
    end: tuple[float, float],
) -> float:
    dx = end[0] - start[0]
    dy = end[1] - start[1]
    if dx == 0 and dy == 0:
        return ((point[0] - start[0]) ** 2 + (point[1] - start[1]) ** 2) ** 0.5
    ratio = max(
        0.0,
        min(
            1.0,
            ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy)
            / (dx * dx + dy * dy),
        ),
    )
    projection = (start[0] + ratio * dx, start[1] + ratio * dy)
    return ((point[0] - projection[0]) ** 2 + (point[1] - projection[1]) ** 2) ** 0.5


def simplify_open_line(
    points: list[tuple[float, float]],
    tolerance: float,
) -> list[tuple[float, float]]:
    if len(points) <= 2:
        return points

    max_distance = 0.0
    max_index = 0
    for index in range(1, len(points) - 1):
        distance = point_segment_distance(points[index], points[0], points[-1])
        if distance > max_distance:
            max_distance = distance
            max_index = index

    if max_distance <= tolerance:
        return [points[0], points[-1]]
    left = simplify_open_line(points[: max_index + 1], tolerance)
    right = simplify_open_line(points[max_index:], tolerance)
    return left[:-1] + right


def simplify_ring(
    coordinates: list[list[float]],
    tolerance: float,
) -> list[list[float]]:
    points = [(float(point[0]), float(point[1])) for point in coordinates]
    if len(points) < 5:
        return [[round(lon, 5), round(lat, 5)] for lon, lat in points]
    if points[0] == points[-1]:
        points = points[:-1]

    farthest_index = max(
        range(1, len(points)),
        key=lambda index: (points[index][0] - points[0][0]) ** 2
        + (points[index][1] - points[0][1]) ** 2,
    )
    first_arc = simplify_open_line(points[: farthest_index + 1], tolerance)
    second_arc = simplify_open_line(points[farthest_index:] + [points[0]], tolerance)
    simplified = first_arc[:-1] + second_arc[:-1]
    if len(simplified) < 3:
        simplified = points
    simplified.append(simplified[0])
    return [[round(lon, 5), round(lat, 5)] for lon, lat in simplified]


def simplify_geometry(geometry: dict[str, Any]) -> dict[str, Any]:
    geometry = json.loads(json.dumps(geometry))
    geometry_type = geometry["type"]
    coordinates = geometry["coordinates"]
    if geometry_type == "Polygon":
        geometry["coordinates"] = [
            simplify_ring(ring, SIMPLIFICATION_TOLERANCE) for ring in coordinates
        ]
    elif geometry_type == "MultiPolygon":
        geometry["coordinates"] = [
            [simplify_ring(ring, SIMPLIFICATION_TOLERANCE) for ring in polygon]
            for polygon in coordinates
        ]
    else:
        raise ValueError(f"Geometría administrativa no soportada: {geometry_type}")
    return geometry


def ubigeo_from_pcode(pcode: str) -> str:
    digits = re.sub(r"\D", "", pcode)
    if len(digits) < 6:
        raise ValueError(f"P-code no contiene un ubigeo de seis dígitos: {pcode}")
    return digits[-6:]


def load_admin3(source_zip: Path | None) -> list[dict[str, Any]]:
    if source_zip:
        archive_bytes = source_zip.read_bytes()
    else:
        request = urllib.request.Request(
            SOURCE_URL,
            headers={"User-Agent": "AgroAlerta district boundary preparation"},
        )
        with urllib.request.urlopen(request, timeout=180) as response:
            archive_bytes = response.read()

    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        return json.loads(archive.read("per_admin3.geojson"))["features"]


def read_risk_keys(path: Path) -> set[tuple[str, str]]:
    risk = pd.read_parquet(path)
    return {
        (canonical_name(province), canonical_name(district))
        for province, district in risk[["provincia_norm", "distrito_norm"]]
        .drop_duplicates()
        .itertuples(index=False, name=None)
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Genera y verifica los distritos oficiales de Ayacucho.")
    parser.add_argument("--source-zip", type=Path, help="ZIP oficial local; si se omite, se descarga desde HDX.")
    parser.add_argument(
        "--risk-parquet",
        type=Path,
        default=Path("intelligence/artifacts/riesgo_distrital_campana.parquet"),
    )
    parser.add_argument(
        "--geojson-output",
        type=Path,
        default=Path("frontend/public/geo/ayacucho_distritos.geojson"),
    )
    parser.add_argument(
        "--centroids-output",
        type=Path,
        default=Path("intelligence/artifacts/ayacucho_distrito_centroids.json"),
    )
    args = parser.parse_args()

    source_features = load_admin3(args.source_zip)
    ayacucho_features = [
        feature
        for feature in source_features
        if canonical_name(feature["properties"].get("adm1_name")) == "AYACUCHO"
    ]
    if len(ayacucho_features) != EXPECTED_SOURCE_DISTRICTS:
        raise ValueError(
            f"El límite ADM3 de la fuente cambió: se esperaban {EXPECTED_SOURCE_DISTRICTS}, "
            f"se encontraron {len(ayacucho_features)}."
        )

    risk_keys = read_risk_keys(args.risk_parquet)
    source_by_key = {}
    for source_feature in ayacucho_features:
        properties = source_feature["properties"]
        province = canonical_name(properties["adm2_name"])
        district = canonical_name(properties["adm3_name"])
        key = (province, district)
        if key in source_by_key:
            raise ValueError(f"Ubicación administrativa duplicada en la fuente: {key}")
        source_by_key[key] = source_feature

    features = []
    centroids = []
    seen_keys = set()
    for province, district in sorted(risk_keys):
        key = (province, district)
        source_feature = source_by_key.get(key)
        if source_feature is None:
            fallback = FALLBACK_POINTS.get(key)
            if fallback is None:
                raise ValueError(f"No hay polígono ni punto de respaldo para {province} / {district}.")
            center_lat = fallback["lat"]
            center_lon = fallback["lon"]
            ubigeo = None
            properties = {
                "adm2_name": province.title(),
                "adm3_name": fallback["name"],
            }
            geometry = {
                "type": "Point",
                "coordinates": [round(center_lon, 5), round(center_lat, 5)],
            }
            geometry_fallback = {
                "geometria_fallback": True,
                "geometria_referencia": "Punto poblado de referencia; no es límite distrital",
                "geometria_fuente": "OpenStreetMap",
                "geometria_fuente_url": fallback["osm_url"],
            }
        else:
            properties = source_feature["properties"]
            center_lat = float(properties["center_lat"])
            center_lon = float(properties["center_lon"])
            ubigeo = ubigeo_from_pcode(properties["adm3_pcode"])
            geometry = simplify_geometry(source_feature["geometry"])
            geometry_fallback = {}

        feature_properties = {
            "ubigeo": ubigeo,
            "provincia_norm": province,
            "distrito_norm": district,
            "nombre_fuente": properties["adm3_name"],
            "provincia_fuente": properties["adm2_name"],
            "centroide_lat": center_lat,
            "centroide_lon": center_lon,
            "altitud_distrito_msnm": None,
            "datos_dra_disponibles": True,
            **geometry_fallback,
        }
        features.append(
            {
                "type": "Feature",
                "id": ubigeo or f"{province}-{district}",
                "properties": feature_properties,
                "geometry": geometry,
            }
        )
        centroids.append(feature_properties)
        seen_keys.add(key)

    if seen_keys != risk_keys or len(features) != EXPECTED_DISTRICTS:
        raise ValueError(
            f"La capa debe cubrir exactamente {EXPECTED_DISTRICTS} pares DRA; "
            f"se generaron {len(features)} y faltan {sorted(risk_keys - seen_keys)}."
        )

    geojson = {
        "type": "FeatureCollection",
        "name": "Ayacucho - cobertura distrital agrícola",
        "metadata": {
            "fuente": SOURCE_NAME,
            "fuente_url": SOURCE_URL,
            "licencia": SOURCE_LICENSE,
            "fallback_puntos": {
                "fuente": "OpenStreetMap contributors",
                "licencia": "Open Database License (ODbL) 1.0",
                "nota": "Los puntos de respaldo representan centros poblados, no límites distritales.",
            },
            "anio_limites": 2020,
            "simplificacion_tolerancia_grados": SIMPLIFICATION_TOLERANCE,
            "coordenadas": "WGS 84",
        },
        "features": features,
    }
    geojson_bytes = json.dumps(geojson, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    args.geojson_output.parent.mkdir(parents=True, exist_ok=True)
    args.geojson_output.write_bytes(geojson_bytes)
    args.centroids_output.parent.mkdir(parents=True, exist_ok=True)
    args.centroids_output.write_text(
        json.dumps(centroids, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(f"Fuente: {SOURCE_NAME}; licencia: {SOURCE_LICENSE}")
    print(f"Distritos agrícolas con representación: {len(features)}; pares DRA: {len(risk_keys)}")
    print(f"Puntos de referencia sin polígono distrital: {len(FALLBACK_POINTS)}")
    print(f"GeoJSON: {args.geojson_output} ({len(geojson_bytes)} bytes)")
    if len(geojson_bytes) >= 350_000:
        raise ValueError(f"El GeoJSON supera 350 KB: {len(geojson_bytes)} bytes")
    print(f"Centroides backend: {args.centroids_output}")


if __name__ == "__main__":
    main()
