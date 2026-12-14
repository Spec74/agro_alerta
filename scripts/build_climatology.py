"""
Climatología agroclimática por distrito y calibración local del pronóstico de lluvia.

Fuentes abiertas (todas de referencia internacional):
* CHIRPS v3 por pentadas (UCSB Climate Hazards Center), 0.05°, 1991-2025. El propio CHC
  recomienda usar pentadas o meses (el diario se deriva por desagregación).
* CHIRTS Tmin diaria v1.0 (UCSB CHC), 0.05°, 1991-2016 (último año publicado).
* ERA5 (ECMWF) diario vía Open-Meteo, 2011-2020, como "clima del modelo" para calibrar.
* Observaciones diarias de las 5 estaciones SENAMHI (frecuencia real de días con lluvia).

Salida: backend/app/data/climatologia_ayacucho.json (por ubicación: normales mensuales de
lluvia y heladas, inicio de lluvias, falso inicio, temporada de heladas y parámetros de
calibración mensual para el pronóstico de 15 días).

Ejecutar desde la raíz del repositorio (necesita rasterio, solo offline):
    python scripts/build_climatology.py
Los recortes descargados se guardan en tmp_climatology_cache/ para poder reanudar.
"""
from __future__ import annotations

import json
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import httpx
import numpy as np
import pandas as pd

ROOT = Path(".")
DATA_DIR = ROOT / "backend" / "app" / "data"
ARTIFACTS = ROOT / "intelligence" / "artifacts"
CACHE = ROOT / "tmp_climatology_cache"
OUT = DATA_DIR / "climatologia_ayacucho.json"

BBOX = (-76.0, -15.7, -72.6, -12.0)  # oeste, sur, este, norte (Ayacucho + margen)
CHIRPS_URL = "https://data.chc.ucsb.edu/products/CHIRPS/v3.0/pentads/latam/tifs/chirps-v3.0.{y}.{m:02d}.{k}.tif"
CHIRTS_URL = "https://data.chc.ucsb.edu/products/CHIRTS/daily/v1.0/global_cogs_p05/Tmin/{y}/Tmin.{y}.{m:02d}.{d:02d}.cog"
ERA5_URL = "https://archive-api.open-meteo.com/v1/archive"

RAIN_YEARS = range(1991, 2026)
NORMAL_YEARS = range(1991, 2021)       # normal climatológica OMM 1991-2020
TMIN_YEARS = range(1991, 2017)         # CHIRTS publicado hasta 2016
ERA5_START, ERA5_END = "2011-01-01", "2020-12-31"

# Inicio agronómico de lluvias (por pentadas, adaptado de Sivakumar 1988 / FAO):
ONSET_WET_MM = 25.0      # dos pentadas consecutivas (10 días) con >= 25 mm
ONSET_DRY_MM = 3.0       # ...y ninguna de las 4 pentadas siguientes (20 días) con < 3 mm
ONSET_DRY_PENTADS = 4
FROST_C = 0.0
WORKERS = 4


def _locations() -> list[dict]:
    topo = pd.read_parquet(DATA_DIR / "ayacucho_topography_30m.parquet")
    locs = []
    for _, row in topo[topo["tipo_entidad"] == "DISTRITO"].iterrows():
        locs.append({"id": str(row["ubigeo"]).zfill(6), "lat": float(row["lat"]), "lon": float(row["lon"])})
    stations = pd.read_parquet(ARTIFACTS / "estaciones.parquet")
    for _, row in stations.iterrows():
        locs.append({"id": str(row["estacion_id"]).zfill(6), "lat": float(row["lat"]), "lon": float(row["lon"])})
    return locs


class _Backoff:
    """Pausa global cuando el servidor empieza a rechazar conexiones (límite de uso)."""

    def __init__(self) -> None:
        self.failures = 0
        self.lock = threading.Lock()

    def ok(self) -> None:
        with self.lock:
            self.failures = 0

    def fail(self) -> float:
        with self.lock:
            self.failures += 1
            return min(300.0, 15.0 * self.failures)


_backoff = _Backoff()


def _sample(url: str, locs: list[dict], nodata_below: float) -> np.ndarray | None:
    """Media 3x3 de píxeles (~15 km) alrededor de cada ubicación, leyendo solo el recorte.
    Devuelve None si no se pudo leer (se reintenta en la próxima ejecución)."""
    import rasterio
    from rasterio.windows import from_bounds

    for _ in range(5):
        try:
            with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT="60"):
                with rasterio.open("/vsicurl/" + url) as ds:
                    window = from_bounds(*BBOX, ds.transform)
                    arr = ds.read(1, window=window).astype("float32")
                    transform = ds.window_transform(window)
            _backoff.ok()
            arr[arr <= nodata_below] = np.nan
            out = np.full(len(locs), np.nan, dtype="float32")
            for i, loc in enumerate(locs):
                col = int((loc["lon"] - transform.c) / transform.a)
                row = int((loc["lat"] - transform.f) / transform.e)
                block = arr[max(row - 1, 0):row + 2, max(col - 1, 0):col + 2]
                if block.size and np.isfinite(block).any():
                    out[i] = float(np.nanmean(block))
            return out
        except Exception as exc:  # red intermitente o límite de uso del servidor
            wait = _backoff.fail()
            print(f"[REINTENTO en {wait:.0f} s] {url.rsplit('/', 1)[-1]}: {str(exc)[:80]}")
            time.sleep(wait)
    return None


def _cached_matrix(name: str, items: list, url_of, locs, nodata_below) -> np.ndarray:
    """Matriz (items x ubicaciones). Cada archivo se cachea por separado: se puede reanudar."""
    folder = CACHE / name
    folder.mkdir(parents=True, exist_ok=True)
    keys = [url_of(item).rsplit("/", 1)[-1] for item in items]
    pending = [(i, item) for i, (item, key) in enumerate(zip(items, keys)) if not (folder / f"{key}.npy").exists()]
    print(f"[INFO] {name}: {len(items) - len(pending)}/{len(items)} en caché; descargando {len(pending)}")
    t0, done = time.time(), 0

    def work(entry):
        nonlocal done
        i, item = entry
        values = _sample(url_of(item), locs, nodata_below)
        if values is not None:
            np.save(folder / f"{keys[i]}.npy", values)
        done += 1
        if done % 200 == 0:
            print(f"[{name}] {done}/{len(pending)} ({time.time() - t0:.0f} s)")

    with ThreadPoolExecutor(WORKERS) as pool:
        list(pool.map(work, pending))
    rows, missing = [], 0
    for key in keys:
        path = folder / f"{key}.npy"
        if path.exists():
            rows.append(np.load(path))
        else:
            missing += 1
            rows.append(np.full(len(locs), np.nan, dtype="float32"))
    if missing > 0.01 * len(keys):
        raise SystemExit(f"[PENDIENTE] {name}: faltan {missing} archivos; vuelva a ejecutar el script para reanudar.")
    print(f"[OK] {name}: {len(keys) - missing}/{len(keys)} archivos en {time.time() - t0:.0f} s")
    return np.vstack(rows)


def _pentad_start(y: int, m: int, k: int) -> date:
    return date(y, m, 1 + 5 * (k - 1))


def _era5_daily(locs: list[dict]) -> pd.DataFrame:
    """Precipitación diaria ERA5 2011-2020 (clima del modelo), por lotes y con pausas por cuota."""
    path = CACHE / "era5_precip.parquet"
    if path.exists():
        return pd.read_parquet(path)
    frames = []
    for start in range(0, len(locs), 15):
        batch = locs[start:start + 15]
        params = {
            "latitude": ",".join(f"{l['lat']:.4f}" for l in batch),
            "longitude": ",".join(f"{l['lon']:.4f}" for l in batch),
            "start_date": ERA5_START, "end_date": ERA5_END,
            "daily": "precipitation_sum", "models": "era5", "timezone": "America/Lima",
        }
        for attempt in range(6):
            response = httpx.get(ERA5_URL, params=params, timeout=180.0)
            if response.status_code == 429:
                time.sleep(65)
                continue
            response.raise_for_status()
            break
        payload = response.json()
        payload = payload if isinstance(payload, list) else [payload]
        for loc, item in zip(batch, payload):
            frames.append(pd.DataFrame({"id": loc["id"], "fecha": pd.to_datetime(item["daily"]["time"]),
                                        "pp": item["daily"]["precipitation_sum"]}))
        print(f"[OK] ERA5 lote {start // 15 + 1}/{math.ceil(len(locs) / 15)}")
        time.sleep(45)
    df = pd.concat(frames, ignore_index=True)
    df.to_parquet(path, index=False)
    return df


def _season_candidates(pentads: list[tuple[int, int, int]]) -> dict[int, list[tuple[int, int, int]]]:
    """Pentadas de búsqueda del inicio (1 set - 31 ene) por temporada; solo temporadas completas."""
    index = {p: i for i, p in enumerate(pentads)}
    out = {}
    for y in RAIN_YEARS:
        candidates = [p for p in pentads if (p[0] == y and p[1] >= 9) or (p[0] == y + 1 and p[1] <= 1)]
        if len(candidates) >= 30 and (y + 1, 3, 6) in index:
            out[y] = candidates
    return out


def _onset_stats(pentads, series: np.ndarray, seasons_map, index) -> dict:
    """Fecha de inicio agronómico de lluvias por temporada (ago-jul) y frecuencia de falso inicio."""
    onsets, false_starts, seasons, no_onset = [], 0, 0, 0
    for y, candidates in seasons_map.items():
        seasons += 1
        first_wet_failed = None
        found = None
        for p in candidates:
            i = index[p]
            if i + 1 + ONSET_DRY_PENTADS >= len(series):
                break
            wet = series[i] + series[i + 1]
            if not np.isfinite(wet) or wet < ONSET_WET_MM:
                continue
            after = series[i + 2:i + 2 + ONSET_DRY_PENTADS]
            if np.all(np.isfinite(after)) and np.all(after >= ONSET_DRY_MM):
                found = p
                break
            if first_wet_failed is None:
                first_wet_failed = p
        if found is None:
            no_onset += 1
            continue
        if first_wet_failed is not None:
            false_starts += 1
        start = _pentad_start(*found)
        season_start = date(y, 8, 1)
        onsets.append((start - season_start).days)
    if not onsets:
        return {"temporadas": seasons, "sin_inicio_pct": 100.0 if seasons else None}

    def to_date(offset: float) -> str:
        return (date(2001, 8, 1) + timedelta(days=int(round(offset)))).strftime("%m-%d")

    return {
        "temporadas": seasons,
        "fecha_p20": to_date(np.percentile(onsets, 20)),
        "fecha_p50": to_date(np.percentile(onsets, 50)),
        "fecha_p80": to_date(np.percentile(onsets, 80)),
        "falso_inicio_pct": round(100.0 * false_starts / seasons, 0),
        "sin_inicio_pct": round(100.0 * no_onset / seasons, 0),
        "criterio": (
            f"2 pentadas seguidas (10 días) con >= {ONSET_WET_MM:.0f} mm desde el 1 de setiembre, "
            f"sin pentada con < {ONSET_DRY_MM:.0f} mm en los {ONSET_DRY_PENTADS * 5} días siguientes"
        ),
    }


def _frost_season(days: list[date], tmin: np.ndarray) -> dict:
    """Última helada de la temporada seca (jul-dic) y primera de otoño (feb-jun), por año."""
    last_spring, first_autumn, years_spring, years_autumn = [], [], 0, 0
    frame = pd.DataFrame({"fecha": pd.to_datetime(days), "t": tmin})
    for y in TMIN_YEARS:
        spring = frame[(frame.fecha >= f"{y}-07-01") & (frame.fecha <= f"{y}-12-31") & (frame.t <= FROST_C)]
        if not spring.empty:
            years_spring += 1
            last_spring.append(spring.fecha.max().dayofyear)
        autumn = frame[(frame.fecha >= f"{y}-02-01") & (frame.fecha <= f"{y}-06-30") & (frame.t <= FROST_C)]
        if not autumn.empty:
            years_autumn += 1
            first_autumn.append(autumn.fecha.min().dayofyear)

    def doy(value: float) -> str:
        return (date(2001, 1, 1) + timedelta(days=int(round(value)) - 1)).strftime("%m-%d")

    n = len(TMIN_YEARS)
    return {
        "anios": n,
        "ultima_helada_jul_dic_p50": doy(np.percentile(last_spring, 50)) if last_spring else None,
        "ultima_helada_jul_dic_p80": doy(np.percentile(last_spring, 80)) if last_spring else None,
        "anios_con_helada_jul_dic_pct": round(100.0 * years_spring / n, 0),
        "primera_helada_feb_jun_p20": doy(np.percentile(first_autumn, 20)) if first_autumn else None,
        "primera_helada_feb_jun_p50": doy(np.percentile(first_autumn, 50)) if first_autumn else None,
        "anios_con_helada_feb_jun_pct": round(100.0 * years_autumn / n, 0),
    }


def main() -> None:
    locs = _locations()
    print(f"[INFO] {len(locs)} ubicaciones")

    pentads = [(y, m, k) for y in RAIN_YEARS for m in range(1, 13) for k in range(1, 7)]
    rain = _cached_matrix("chirps_pentads", pentads, lambda p: CHIRPS_URL.format(y=p[0], m=p[1], k=p[2]), locs, -1.0)

    days = [date(y, 1, 1) + timedelta(days=i) for y in TMIN_YEARS for i in range((date(y + 1, 1, 1) - date(y, 1, 1)).days)]
    tmin = _cached_matrix("chirts_tmin", days, lambda d: CHIRTS_URL.format(y=d.year, m=d.month, d=d.day), locs, -100.0)

    era5 = _era5_daily(locs)
    obs = pd.read_parquet(ARTIFACTS / "obs_diaria.parquet")
    obs["estacion_id"] = obs["estacion_id"].astype(str).str.zfill(6)
    obs["fecha"] = pd.to_datetime(obs["fecha"])
    stations = pd.read_parquet(ARTIFACTS / "estaciones.parquet")
    stations["estacion_id"] = stations["estacion_id"].astype(str).str.zfill(6)

    # Frecuencia mensual observada de días con lluvia (>= 1 mm) en cada estación SENAMHI.
    obs_valid = obs.dropna(subset=["pp_mm"])
    wet_freq = (
        obs_valid.assign(mes=obs_valid.fecha.dt.month, humedo=obs_valid.pp_mm >= 1.0)
        .groupby(["estacion_id", "mes"])["humedo"].mean()
    )

    pentad_index = {p: i for i, p in enumerate(pentads)}
    seasons_map = _season_candidates(pentads)
    ym_index = {
        (y, m): [pentad_index[(y, m, k)] for k in range(1, 7)] for y in NORMAL_YEARS for m in range(1, 13)
    }
    tmin_months = np.array([d.month for d in days])

    result = {}
    for j, loc in enumerate(locs):
        nearest = min(
            stations.itertuples(),
            key=lambda s: (s.lat - loc["lat"]) ** 2 + (s.lon - loc["lon"]) ** 2,
        ).estacion_id
        series = rain[:, j]
        loc_era5 = era5[era5.id == loc["id"]].dropna(subset=["pp"])
        mensual = []
        for m in range(1, 13):
            monthly_totals = [float(np.nansum(series[ym_index[(y, m)]])) for y in NORMAL_YEARS]
            frost_sel = tmin_months == m
            frost_values = tmin[frost_sel, j]
            frost_values = frost_values[np.isfinite(frost_values)]
            era5_m = loc_era5[loc_era5.fecha.dt.month == m]["pp"].to_numpy()
            chirps_daily_mean = float(np.nanmean(monthly_totals)) / (pd.Period(f"2001-{m:02d}").days_in_month)
            era5_daily_mean = float(era5_m.mean()) if era5_m.size else float("nan")
            target_freq = float(wet_freq.get((nearest, m), np.nan))
            threshold = (
                float(np.quantile(era5_m, 1.0 - target_freq)) if era5_m.size and np.isfinite(target_freq) else 1.0
            )
            mensual.append(
                {
                    "mes": m,
                    "lluvia_mm_p50": round(float(np.nanmedian(monthly_totals)), 1),
                    "lluvia_mm_p20": round(float(np.nanpercentile(monthly_totals, 20)), 1),
                    "lluvia_mm_p80": round(float(np.nanpercentile(monthly_totals, 80)), 1),
                    "prob_helada_dia_pct": round(100.0 * float((frost_values <= FROST_C).mean()), 1) if frost_values.size else None,
                    "tmin_media_c": round(float(frost_values.mean()), 1) if frost_values.size else None,
                    "calibracion": {
                        "frecuencia_lluvia_obs": round(target_freq, 3) if np.isfinite(target_freq) else None,
                        "umbral_modelo_mm": round(max(threshold, 0.1), 2),
                        "factor_cantidad": round(chirps_daily_mean / era5_daily_mean, 3)
                        if era5_daily_mean and np.isfinite(era5_daily_mean) and era5_daily_mean > 0.05 else 1.0,
                        "estacion_referencia": nearest,
                    },
                }
            )
        result[loc["id"]] = {
            "mensual": mensual,
            "inicio_lluvias": _onset_stats(pentads, series, seasons_map, pentad_index),
            "heladas": _frost_season(days, tmin[:, j]),
        }

    OUT.write_text(json.dumps({
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "fuentes": {
            "lluvia": "CHIRPS v3 pentadas (UCSB CHC), 0.05°, normal 1991-2020; inicio de lluvias 1991-2025",
            "heladas": "CHIRTS Tmin diaria v1.0 (UCSB CHC), 0.05°, 1991-2016",
            "calibracion": "ERA5 (ECMWF) 2011-2020 vía Open-Meteo frente a CHIRPS y estaciones SENAMHI",
        },
        "ubicaciones": result,
    }, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[LISTO] {OUT} ({len(result)} ubicaciones)")


if __name__ == "__main__":
    main()
