"""
Pre-cálculo topográfico de Ayacucho con Copernicus DEM GLO-30 (30 m, AWS Open Data) - v2 corregida.

Genera backend/app/data/ayacucho_topography_30m.parquet (y opcionalmente .csv) con TPI
multiescala (500 m y 2500 m), pendiente y el Índice de Drenaje de Aire Frío (CAD) para las
estaciones núcleo y los distritos.

Ejecutar UNA vez desde la raíz del repositorio (rutas relativas):
    python scripts/build_dem_ayacucho_30m.py [--csv]

PRERREQUISITO: backend/app/data/ayacucho_distritos.geojson (polígonos de distritos).
Dependencias (solo offline, no van al contenedor): numpy pandas scipy rasterio geopandas httpx pyarrow
RAM pico aproximada: 5-6 GB para el bbox de Ayacucho (usa un equipo con 8-16 GB).

CAD (versión implementada, sin área de captación D8):
    CAD = [ max(0, -TPI_2500 / S_2500) + 0.5 * max(0, -TPI_500 / S_500) ] * exp(-pendiente / 5°)
con topes 3 y 2 en cada término de concavidad. Es una formulación propia inspirada en
Lundquist et al. (2008); no incluye acumulación de flujo.
TPI: vecindario CUADRADO de lado 2R+1 píxeles (R = 500 m y 2500 m).
"""
from __future__ import annotations

import argparse
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.ndimage import uniform_filter

DATA_DIR = Path("backend/app/data")
CACHE_TILES = Path("tmp_dem_tiles")
GEOJSON_PATH = DATA_DIR / "ayacucho_distritos.geojson"
OUT_PARQUET = DATA_DIR / "ayacucho_topography_30m.parquet"
OUT_CSV = DATA_DIR / "ayacucho_topography_30m.csv"
OUT_META = DATA_DIR / "ayacucho_topography_30m.meta.json"

BASE_URL = "https://copernicus-dem-30m.s3.amazonaws.com"
R_MICRO_M = 500.0
R_MESO_M = 2500.0
TPI2500_SCALE_M = 100.0   # escala fija (no depende del tamaño del mosaico)
TPI500_SCALE_M = 15.0
SLOPE_SCALE_DEG = 5.0
BUFFER_DEG = 0.05          # > R_MESO para evitar efecto de borde
EXPECTED_DISTRITOS: int | None = 124    # Capa distrital INEI 2023 de Ayacucho
TOL_ALT_M = 30.0           # tolerancia DEM vs altitud oficial de estación

# VERIFICAR ids y coordenadas contra el catálogo oficial de SENAMHI.
# Altitudes indicadas por el usuario; pendientes de verificación oficial.
ESTACIONES = [
    {"estacion_id": "000664", "nombre": "Wayllapampa", "lat": -13.069, "lon": -74.221, "alt_oficial_m": 2470.0},
    {"estacion_id": "000665", "nombre": "Los Morochucos", "lat": -13.551, "lon": -74.198, "alt_oficial_m": 3330.0},
    {"estacion_id": "000666", "nombre": "Vilcashuaman", "lat": -13.653, "lon": -73.954, "alt_oficial_m": 3490.0},
    {"estacion_id": "000742", "nombre": "Puquio", "lat": -14.693, "lon": -74.124, "alt_oficial_m": 3215.0},
    {"estacion_id": "000743", "nombre": "Coracora", "lat": -15.016, "lon": -73.784, "alt_oficial_m": 3175.0},
]


# ---------------------------------------------------------------------------
# Descarga
# ---------------------------------------------------------------------------
def tile_name(lat_floor: int, lon_floor: int) -> str:
    ns = "S" if lat_floor < 0 else "N"
    ew = "W" if lon_floor < 0 else "E"
    return f"Copernicus_DSM_COG_10_{ns}{abs(lat_floor):02d}_00_{ew}{abs(lon_floor):03d}_00_DEM"


def required_tiles(bounds: tuple[float, float, float, float]) -> list[str]:
    minx, miny, maxx, maxy = bounds
    return [
        tile_name(la, lo)
        for la in range(math.floor(miny), math.floor(maxy) + 1)
        for lo in range(math.floor(minx), math.floor(maxx) + 1)
    ]


def download_tile(client, name: str) -> Path | None:
    local = CACHE_TILES / f"{name}.tif"
    if local.exists() and local.stat().st_size > 1_000_000:
        return local
    url = f"{BASE_URL}/{name}/{name}.tif"
    for intento in range(3):
        try:
            with client.stream("GET", url) as resp:
                if resp.status_code == 404:
                    print(f"[SKIP] {name} no existe (404)")
                    return None
                resp.raise_for_status()
                tmp = local.with_suffix(".part")
                with open(tmp, "wb") as fh:
                    for chunk in resp.iter_bytes(1 << 20):
                        fh.write(chunk)
                tmp.rename(local)
            print(f"[OK] {name}")
            return local
        except Exception as exc:  # red intermitente
            print(f"[REINTENTO {intento + 1}/3] {name}: {exc}")
            time.sleep(2 * (intento + 1))
    raise RuntimeError(f"No se pudo descargar {name}")


# ---------------------------------------------------------------------------
# Índices topográficos (solo NumPy/SciPy: se puede probar sin rasterio)
# ---------------------------------------------------------------------------
def masked_mean_filter(arr: np.ndarray, valid: np.ndarray, size: int) -> np.ndarray:
    """Media móvil cuadrada que ignora píxeles sin dato."""
    num = uniform_filter(np.where(valid, arr, 0.0).astype(np.float32), size=size, mode="nearest")
    den = uniform_filter(valid.astype(np.float32), size=size, mode="nearest")
    return np.where(den > 0.05, num / np.maximum(den, 1e-6), np.nan).astype(np.float32)


def compute_topographic_indices(dem: np.ndarray, dx_m: float, dy_m: float) -> dict[str, np.ndarray]:
    valid = np.isfinite(dem) & (dem > -100)
    if not valid.any():
        raise ValueError("El DEM no tiene píxeles válidos.")
    ref = float(np.median(dem[valid]))
    dem_c = np.where(valid, dem - ref, 0.0).astype(np.float32)  # centrado: evita pérdida de precisión

    res_m = 0.5 * (dx_m + dy_m)
    s500 = 2 * int(round(R_MICRO_M / res_m)) + 1
    s2500 = 2 * int(round(R_MESO_M / res_m)) + 1

    tpi_500 = np.where(valid, dem_c - masked_mean_filter(dem_c, valid, s500), np.nan).astype(np.float32)
    tpi_2500 = np.where(valid, dem_c - masked_mean_filter(dem_c, valid, s2500), np.nan).astype(np.float32)

    gy, gx = np.gradient(dem_c, dy_m, dx_m)
    slope = np.degrees(np.arctan(np.hypot(gx, gy))).astype(np.float32)
    del gx, gy
    interior = uniform_filter(valid.astype(np.float32), size=3, mode="nearest") > 0.99
    slope = np.where(interior, slope, np.nan).astype(np.float32)

    concav = (
        np.clip(-tpi_2500 / TPI2500_SCALE_M, 0.0, 3.0)
        + 0.5 * np.clip(-tpi_500 / TPI500_SCALE_M, 0.0, 2.0)
    )
    cad = (concav * np.exp(-slope / SLOPE_SCALE_DEG)).astype(np.float32)

    return {
        "elev": np.where(valid, dem, np.nan).astype(np.float32),
        "tpi_500": tpi_500,
        "tpi_2500": tpi_2500,
        "slope_deg": slope,
        "cad_index": cad,
        "_window_px": np.array([s500, s2500]),
    }


# ---------------------------------------------------------------------------
# Muestreo
# ---------------------------------------------------------------------------
def _stat(vals: np.ndarray, fn, nd: int) -> float | None:
    vals = vals[np.isfinite(vals)]
    return round(float(fn(vals)), nd) if vals.size else None


def sample_station(layers, transform, lon, lat, rowcol) -> dict:
    """Media de la ventana 3x3 alrededor de la estación (menos sensible al píxel exacto)."""
    h, w = layers["elev"].shape
    r, c = rowcol(transform, lon, lat)
    r, c = int(np.clip(r, 1, h - 2)), int(np.clip(c, 1, w - 2))
    sl = (slice(r - 1, r + 2), slice(c - 1, c + 2))
    g = lambda k: _stat(layers[k][sl].ravel(), np.mean, 3)  # noqa: E731
    return {
        "altitud_dem_m": g("elev"),
        "tpi_500_m": g("tpi_500"),
        "tpi_2500_m": g("tpi_2500"),
        "pendiente_deg": g("slope_deg"),
        "cad_index": _stat(layers["cad_index"][sl].ravel(), np.mean, 4),
    }


def zonal_district(layers, transform, geom, rowcol, geometry_mask, Window, window_transform):
    """Estadísticas dentro del POLÍGONO del distrito (no del rectángulo envolvente)."""
    h, w = layers["elev"].shape
    minx, miny, maxx, maxy = geom.bounds
    r0, c0 = rowcol(transform, minx, maxy)
    r1, c1 = rowcol(transform, maxx, miny)
    r0, r1 = max(0, min(r0, r1)), min(h - 1, max(r0, r1))
    c0, c1 = max(0, min(c0, c1)), min(w - 1, max(c0, c1))
    hh, ww = r1 - r0 + 1, c1 - c0 + 1
    if hh <= 0 or ww <= 0:
        return None
    mask = geometry_mask(
        [geom], out_shape=(hh, ww),
        transform=window_transform(Window(c0, r0, ww, hh), transform),
        invert=True, all_touched=True,
    )
    if not mask.any():
        return None
    sel = {k: layers[k][r0:r1 + 1, c0:c1 + 1][mask] for k in ("elev", "tpi_500", "tpi_2500", "slope_deg", "cad_index")}
    n_valid = int(np.isfinite(sel["elev"]).sum())
    return {
        "altitud_dem_m": _stat(sel["elev"], np.nanmedian, 1),
        "altitud_valle_p10_m": _stat(sel["elev"], lambda v: np.percentile(v, 10), 1),
        "altitud_ladera_p85_m": _stat(sel["elev"], lambda v: np.percentile(v, 85), 1),
        "tpi_500_m": _stat(sel["tpi_500"], np.nanmedian, 2),
        "tpi_2500_m": _stat(sel["tpi_2500"], np.nanmedian, 2),
        "tpi_valle_p10_m": _stat(sel["tpi_2500"], lambda v: np.percentile(v, 10), 2),
        "pendiente_deg": _stat(sel["slope_deg"], np.nanmedian, 2),
        "cad_index": _stat(sel["cad_index"], np.nanmedian, 4),
        "cad_valle_p90": _stat(sel["cad_index"], lambda v: np.percentile(v, 90), 4),
        "pct_pix_validos": round(100.0 * n_valid / mask.sum(), 1),
    }


# ---------------------------------------------------------------------------
def main() -> None:
    # Importaciones pesadas aquí para poder probar compute_topographic_indices sin ellas.
    import geopandas as gpd
    import httpx
    import rasterio
    from rasterio.features import geometry_mask
    from rasterio.merge import merge
    from rasterio.transform import rowcol
    from rasterio.windows import Window
    from rasterio.windows import transform as window_transform

    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", action="store_true", help="exporta también un CSV liviano")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_TILES.mkdir(parents=True, exist_ok=True)

    if not GEOJSON_PATH.exists():
        raise FileNotFoundError(f"Falta {GEOJSON_PATH}. Es obligatorio para los perfiles distritales.")
    gdf = gpd.read_file(GEOJSON_PATH)
    if gdf.crs is None:
        print("[AVISO] El geojson no declara CRS; se asume EPSG:4326.")
        gdf = gdf.set_crs(4326)
    else:
        gdf = gdf.to_crs(4326)
    print(f"[INFO] Distritos en el geojson: {len(gdf)}")
    if EXPECTED_DISTRITOS and len(gdf) != EXPECTED_DISTRITOS:
        raise ValueError(
            f"Se esperaban {EXPECTED_DISTRITOS} distritos de Ayacucho y hay {len(gdf)}."
        )
    if not {"ubigeo", "nombre"}.issubset(gdf.columns):
        raise ValueError("El GeoJSON debe incluir las propiedades 'ubigeo' y 'nombre'.")
    gdf["ubigeo"] = gdf["ubigeo"].astype("string").str.zfill(6)
    gdf["nombre"] = gdf["nombre"].astype("string").str.strip()
    if gdf["ubigeo"].isna().any() or gdf["ubigeo"].duplicated().any():
        raise ValueError("El GeoJSON contiene códigos UBIGEO nulos o duplicados.")
    if gdf["nombre"].isna().any() or gdf["nombre"].eq("").any():
        raise ValueError("El GeoJSON contiene nombres distritales vacíos.")

    minx, miny, maxx, maxy = gdf.total_bounds
    for e in ESTACIONES:
        minx, maxx = min(minx, e["lon"]), max(maxx, e["lon"])
        miny, maxy = min(miny, e["lat"]), max(maxy, e["lat"])
    bounds = (minx - BUFFER_DEG, miny - BUFFER_DEG, maxx + BUFFER_DEG, maxy + BUFFER_DEG)

    with httpx.Client(timeout=120.0, follow_redirects=True) as client:
        tiles = [p for p in (download_tile(client, n) for n in required_tiles(bounds)) if p]
    if not tiles:
        raise RuntimeError("No se descargó ningún tile.")

    datasets = [rasterio.open(p) for p in tiles]
    try:
        mosaic, transform = merge(datasets, bounds=bounds, nodata=np.nan)
    finally:
        for ds in datasets:
            ds.close()
    dem = mosaic[0].astype(np.float32)
    del mosaic

    lat_c = 0.5 * (bounds[1] + bounds[3])
    dy_m = abs(transform.e) * 111_000.0
    dx_m = transform.a * 111_320.0 * math.cos(math.radians(lat_c))
    print(f"[INFO] Mosaico {dem.shape[1]}x{dem.shape[0]} px; resolución ~{dx_m:.1f} x {dy_m:.1f} m")

    layers = compute_topographic_indices(dem, dx_m, dy_m)
    del dem
    s500, s2500 = (int(v) for v in layers["_window_px"])
    layers.pop("_window_px")

    records = []
    for est in ESTACIONES:
        topo = sample_station(layers, transform, est["lon"], est["lat"], rowcol)
        alt_of = est.get("alt_oficial_m")
        if alt_of is not None and topo["altitud_dem_m"] is not None:
            dif = topo["altitud_dem_m"] - alt_of
            if abs(dif) > TOL_ALT_M:
                print(f"[AVISO] {est['nombre']}: DEM difiere {dif:+.0f} m de la altitud oficial.")
        records.append({
            "estacion_id": est["estacion_id"], "ubigeo": None, "nombre": est["nombre"],
            "tipo_entidad": "ESTACION", "lat": est["lat"], "lon": est["lon"], **topo,
        })

    omitidos = 0
    for _, row in gdf.iterrows():
        geom = row.geometry
        z = zonal_district(layers, transform, geom, rowcol, geometry_mask, Window, window_transform)
        c = geom.centroid
        if z is None:
            omitidos += 1
            z = sample_station(layers, transform, c.x, c.y, rowcol)
        records.append({
            "estacion_id": None,
            "ubigeo": str(row.get("ubigeo", row.get("UBIGEO", row.get("IDDIST", "")))),
            "nombre": str(row.get("nombre", row.get("DISTRITO", row.get("NOMBDIST", "")))),
            "tipo_entidad": "DISTRITO",
            "lat": round(c.y, 5), "lon": round(c.x, 5), **z,
        })
    if omitidos:
        print(f"[AVISO] {omitidos} distritos sin píxeles dentro del polígono: se usó el centroide.")

    df_out = pd.DataFrame(records)
    try:
        df_out.to_parquet(OUT_PARQUET, index=False)
        print(f"[LISTO] {OUT_PARQUET} ({len(df_out)} registros)")
    except ImportError as exc:
        raise SystemExit(f"Falta pyarrow para escribir parquet ({exc}). Instálalo o usa --csv.")
    if args.csv:
        df_out.to_csv(OUT_CSV, index=False)
        print(f"[LISTO] {OUT_CSV}")

    OUT_META.write_text(json.dumps({
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "fuente_dem": "Copernicus DEM GLO-30 (AWS Open Data)",
        "tiles": [p.name for p in tiles],
        "ventana_tpi_500_px": s500, "ventana_tpi_2500_px": s2500,
        "vecindario": "cuadrado",
        "tpi2500_scale_m": TPI2500_SCALE_M, "tpi500_scale_m": TPI500_SCALE_M,
        "slope_scale_deg": SLOPE_SCALE_DEG,
        "cad": "concavidad(TPI2500,TPI500) * exp(-pendiente/5), sin area de captacion D8",
        "distritos": int((df_out["tipo_entidad"] == "DISTRITO").sum()),
        "estaciones": int((df_out["tipo_entidad"] == "ESTACION").sum()),
    }, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
