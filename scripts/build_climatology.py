"""
Climatología agroclimática por distrito y calibración local del pronóstico de lluvia.

Fuentes abiertas de referencia internacional:
* Lluvia: CHIRPS v2 diario (UCSB Climate Hazards Center) promediado sobre el polígono de cada
  distrito, servido por ClimateSERV (NASA SERVIR). Se agrega a pentadas, como recomienda el CHC.
  Periodo 1991-2025 (normal OMM 1991-2020).
* Temperatura mínima: NASA POWER (MERRA-2, 0.5°) diaria 1991-2020, ajustada a la altitud del
  distrito (DEM 30 m) con el gradiente térmico de -0.65 °C/100 m.
* Calibración del pronóstico: ERA5 (ECMWF) 2011-2020 vía Open-Meteo en las 5 estaciones SENAMHI,
  frente a la frecuencia de días con lluvia observada y a CHIRPS; cada distrito usa la zona de
  su estación más cercana.
* ENSO: índice ONI (NOAA CPC). Cada temporada (set-ago) se clasifica por el ONI de NDJ y se
  calcula, por distrito, cómo fue la lluvia mensual y la siembra en años Niño, Niña y neutros.
* Siembra: para cada pentada de siembra (1 set - 31 ene) y cada año, si las lluvias ya estaban
  establecidas y si hubo 10 días secos en los 30 siguientes.
* Temperatura media diaria típica de cada estación SENAMHI (Tmax y Tmin observadas) para estimar
  la fenología por grados-día en el asesor de siembra.

Salida: backend/app/data/climatologia_ayacucho.json.
Ejecutar desde la raíz del repositorio (necesita geopandas, solo offline):
    python scripts/build_climatology.py
Las descargas se guardan en tmp_climatology_cache/ y el script se puede reanudar.
"""
from __future__ import annotations

import json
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

CLIMATESERV = "https://climateserv.servirglobal.net/api"
POWER_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"
ONI_URL = "https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt"
ERA5_URL = "https://archive-api.open-meteo.com/v1/archive"

RAIN_YEARS = range(1991, 2026)
RAIN_CHUNKS = [("01/01/1991", "12/31/2010"), ("01/01/2011", "12/31/2025")]  # máx. 20 años por solicitud
NORMAL_YEARS = range(1991, 2021)
TMIN_YEARS = range(1991, 2021)
ERA5_START, ERA5_END = "2011-01-01", "2020-12-31"
LAPSE_C_PER_M = -0.0065

ONSET_WET_MM = 25.0
ONSET_DRY_MM = 3.0          # pentada "seca": < 3 mm
ONSET_WINDOW_PENTADS = 6    # se revisan los 30 días siguientes al disparo
ONSET_DRY_SPELL = 2         # falso inicio = 2 pentadas secas seguidas (10 días) en esa ventana
QM_LEVELS = np.linspace(1, 99, 99)
FROST_C = 0.0
ENSO_THRESHOLD = 0.5
MIN_ENSO_YEARS = 4
WORKERS = 3


def _locations() -> list[dict]:
    """116 distritos (polígono simplificado + altitud mediana DEM) y 5 estaciones (recuadro ~10 km)."""
    import geopandas as gpd

    topo = pd.read_parquet(DATA_DIR / "ayacucho_topography_30m.parquet")
    gdf = gpd.read_file(DATA_DIR / "ayacucho_distritos.geojson").to_crs(4326)
    gdf["ubigeo"] = gdf["ubigeo"].astype(str).str.zfill(6)
    geoms = dict(zip(gdf["ubigeo"], gdf.geometry))
    locs = []
    for _, row in topo[topo["tipo_entidad"] == "DISTRITO"].iterrows():
        ubigeo = str(row["ubigeo"]).zfill(6)
        geom = geoms.get(ubigeo)
        if geom is not None and geom.geom_type == "MultiPolygon":
            geom = max(geom.geoms, key=lambda g: g.area)
        polygon = None
        if geom is not None:
            for tol in (0.005, 0.01, 0.02, 0.04):
                simple = geom.simplify(tol, preserve_topology=True)
                if len(simple.exterior.coords) <= 60:
                    polygon = [[round(x, 4), round(y, 4)] for x, y in simple.exterior.coords]
                    break
        locs.append({
            "id": ubigeo, "lat": float(row["lat"]), "lon": float(row["lon"]),
            "alt": float(row["altitud_dem_m"]), "polygon": polygon,
        })
    stations = pd.read_parquet(ARTIFACTS / "estaciones.parquet")
    for _, row in stations.iterrows():
        locs.append({
            "id": str(row["estacion_id"]).zfill(6), "lat": float(row["lat"]), "lon": float(row["lon"]),
            "alt": float(row["altitud"]), "polygon": None,
        })
    for loc in locs:
        if loc["polygon"] is None:  # recuadro de ~0.1° alrededor del punto
            x, y, d = loc["lon"], loc["lat"], 0.05
            loc["polygon"] = [[x - d, y - d], [x + d, y - d], [x + d, y + d], [x - d, y + d], [x - d, y - d]]
    return locs


def _get(url: str, **kwargs) -> httpx.Response:
    for attempt in range(6):
        try:
            response = httpx.get(url, timeout=180.0, **kwargs)
            if response.status_code in (429, 500, 502, 503, 504):
                raise httpx.HTTPStatusError("reintentar", request=response.request, response=response)
            response.raise_for_status()
            return response
        except Exception as exc:
            wait = 10 * (attempt + 1)
            print(f"[REINTENTO en {wait} s] {url.split('?')[0]}: {str(exc)[:80]}")
            time.sleep(wait)
    raise RuntimeError(f"No se pudo consultar {url}")


def _climateserv_chunk(loc: dict, begin: str, end: str) -> list[tuple[str, float]]:
    geometry = json.dumps({"type": "Polygon", "coordinates": [loc["polygon"]]})
    params = {"datatype": 0, "begintime": begin, "endtime": end, "intervaltype": 0,
              "operationtype": 5, "geometry": geometry}
    job = _get(f"{CLIMATESERV}/submitDataRequest/", params=params).json()
    job_id = job[0] if isinstance(job, list) else job
    for _ in range(240):
        progress = _get(f"{CLIMATESERV}/getDataRequestProgress/", params={"id": job_id}).json()
        value = progress[0] if isinstance(progress, list) else progress
        if float(value) >= 100:
            break
        if float(value) < 0:
            raise RuntimeError(f"ClimateSERV rechazó el trabajo {job_id}")
        time.sleep(5)
    data = _get(f"{CLIMATESERV}/getDataFromRequest/", params={"id": job_id}).json()["data"]
    out = []
    for item in data:
        value = float(item["value"]["avg"])
        out.append((datetime.strptime(item["date"], "%m/%d/%Y").date().isoformat(), value if value >= 0 else np.nan))
    return out


def _rain_daily(locs: list[dict]) -> pd.DataFrame:
    folder = CACHE / "climateserv_chirps"
    folder.mkdir(parents=True, exist_ok=True)
    done = {"n": 0}
    lock = threading.Lock()

    def work(loc):
        for begin, end in RAIN_CHUNKS:
            path = folder / f"{loc['id']}_{begin[-4:]}.json"
            if path.exists():
                continue
            try:
                path.write_text(json.dumps(_climateserv_chunk(loc, begin, end)), encoding="utf-8")
            except Exception as exc:
                print(f"[FALLA] {loc['id']} {begin}: {exc}")
        with lock:
            done["n"] += 1
            if done["n"] % 10 == 0:
                print(f"[CHIRPS] {done['n']}/{len(locs)} ubicaciones")

    with ThreadPoolExecutor(WORKERS) as pool:
        list(pool.map(work, locs))
    frames = []
    for loc in locs:
        for begin, _ in RAIN_CHUNKS:
            path = folder / f"{loc['id']}_{begin[-4:]}.json"
            if not path.exists():
                raise SystemExit(f"[PENDIENTE] Falta CHIRPS {loc['id']} {begin}; vuelva a ejecutar para reanudar.")
            rows = json.loads(path.read_text(encoding="utf-8"))
            frames.append(pd.DataFrame(rows, columns=["fecha", "pp"]).assign(id=loc["id"]))
    df = pd.concat(frames, ignore_index=True)
    df["fecha"] = pd.to_datetime(df["fecha"])
    return df


def _tmin_daily(locs: list[dict]) -> pd.DataFrame:
    folder = CACHE / "nasa_power_tmin"
    folder.mkdir(parents=True, exist_ok=True)

    def work(loc):
        path = folder / f"{loc['id']}.json"
        if path.exists():
            return
        params = {"parameters": "T2M_MIN", "community": "AG", "longitude": round(loc["lon"], 4),
                  "latitude": round(loc["lat"], 4), "start": "19910101", "end": "20201231", "format": "JSON"}
        payload = _get(POWER_URL, params=params).json()
        path.write_text(json.dumps({
            "elev": payload["geometry"]["coordinates"][2],
            "t": payload["properties"]["parameter"]["T2M_MIN"],
        }), encoding="utf-8")

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(work, locs))
    frames = []
    for loc in locs:
        data = json.loads((folder / f"{loc['id']}.json").read_text(encoding="utf-8"))
        shift = LAPSE_C_PER_M * (loc["alt"] - float(data["elev"]))  # de la celda 0.5° a la altitud real
        series = pd.Series(data["t"], dtype=float)
        series[series < -900] = np.nan
        frames.append(pd.DataFrame({"id": loc["id"], "fecha": pd.to_datetime(series.index), "t": series.values + shift}))
    return pd.concat(frames, ignore_index=True)


def _era5_stations(stations: pd.DataFrame) -> pd.DataFrame:
    path = CACHE / "era5_stations.parquet"
    if path.exists():
        return pd.read_parquet(path)
    params = {
        "latitude": ",".join(f"{v:.4f}" for v in stations["lat"]),
        "longitude": ",".join(f"{v:.4f}" for v in stations["lon"]),
        "start_date": ERA5_START, "end_date": ERA5_END,
        "daily": "precipitation_sum", "models": "era5", "timezone": "America/Lima",
    }
    payload = _get(ERA5_URL, params=params).json()
    payload = payload if isinstance(payload, list) else [payload]
    frames = [
        pd.DataFrame({"id": sid, "fecha": pd.to_datetime(item["daily"]["time"]), "pp": item["daily"]["precipitation_sum"]})
        for sid, item in zip(stations["estacion_id"], payload)
    ]
    CACHE.mkdir(exist_ok=True)
    df = pd.concat(frames, ignore_index=True)
    df.to_parquet(path, index=False)
    return df


def _pentad_start(y: int, m: int, k: int) -> date:
    return date(y, m, 1 + 5 * (k - 1))


def _to_pentads(daily: pd.DataFrame, ids: list[str], pentads: list[tuple[int, int, int]]) -> np.ndarray:
    """Suma diaria -> pentadas (6 por mes; la 6.ª cierra el mes). Pentada incompleta -> NaN."""
    d = daily.copy()
    d["y"], d["m"] = d.fecha.dt.year, d.fecha.dt.month
    d["k"] = np.minimum((d.fecha.dt.day - 1) // 5 + 1, 6)
    grouped = d.groupby(["id", "y", "m", "k"])["pp"].agg(["sum", "count", "size"])
    grouped.loc[grouped["count"] < grouped["size"], "sum"] = np.nan
    lookup = grouped["sum"].to_dict()
    matrix = np.full((len(pentads), len(ids)), np.nan, dtype="float32")
    for j, loc_id in enumerate(ids):
        for i, (y, m, k) in enumerate(pentads):
            matrix[i, j] = lookup.get((loc_id, y, m, k), np.nan)
    return matrix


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
            if i + 1 + ONSET_WINDOW_PENTADS >= len(series):
                break
            wet = series[i] + series[i + 1]
            if not np.isfinite(wet) or wet < ONSET_WET_MM:
                continue
            after = series[i + 2:i + 2 + ONSET_WINDOW_PENTADS]
            dry = after < ONSET_DRY_MM
            spell = any(dry[k:k + ONSET_DRY_SPELL].all() for k in range(len(dry) - ONSET_DRY_SPELL + 1))
            if np.all(np.isfinite(after)) and not spell:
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
            f"sin {ONSET_DRY_SPELL * 5} días seguidos con < {ONSET_DRY_MM:.0f} mm por pentada "
            f"en los {ONSET_WINDOW_PENTADS * 5} días siguientes"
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
            last_spring.append(spring.fecha.max().day_of_year)
        autumn = frame[(frame.fecha >= f"{y}-02-01") & (frame.fecha <= f"{y}-06-30") & (frame.t <= FROST_C)]
        if not autumn.empty:
            years_autumn += 1
            first_autumn.append(autumn.fecha.min().day_of_year)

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



def _oni() -> pd.DataFrame:
    """ONI (NOAA CPC): temporada de 3 meses, año y anomalía. Caché local."""
    path = CACHE / "oni.ascii.txt"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(_get(ONI_URL).text, encoding="utf-8")
    rows = [line.split() for line in path.read_text(encoding="utf-8").splitlines()[1:] if line.strip()]
    return pd.DataFrame([(r[0], int(r[1]), float(r[3])) for r in rows], columns=["seas", "yr", "anom"])


def _enso_by_season(oni: pd.DataFrame) -> dict[int, dict]:
    """Temporada y (set y - ago y+1) -> fase ENSO según el ONI de NDJ (nov y - ene y+1)."""
    out = {}
    for y in RAIN_YEARS:
        row = oni[(oni.seas == "NDJ") & (oni.yr == y)]
        if row.empty:
            continue
        anom = float(row.anom.iloc[0])
        fase = "nino" if anom >= ENSO_THRESHOLD else "nina" if anom <= -ENSO_THRESHOLD else "neutro"
        out[y] = {"oni_ndj": anom, "fase": fase}
    return out


def _onset_index_by_season(series: np.ndarray, seasons_map, index) -> dict[int, int | None]:
    """Índice de pentada del inicio agronómico por temporada (None si no hubo inicio)."""
    out = {}
    for y, candidates in seasons_map.items():
        out[y] = None
        for p in candidates:
            i = index[p]
            if i + 1 + ONSET_WINDOW_PENTADS >= len(series):
                break
            wet = series[i] + series[i + 1]
            if not np.isfinite(wet) or wet < ONSET_WET_MM:
                continue
            after = series[i + 2:i + 2 + ONSET_WINDOW_PENTADS]
            dry = after < ONSET_DRY_MM
            if np.all(np.isfinite(after)) and not any(
                dry[k:k + ONSET_DRY_SPELL].all() for k in range(len(dry) - ONSET_DRY_SPELL + 1)
            ):
                out[y] = i
                break
    return out


def _sowing_stats(series: np.ndarray, seasons_map, index, onset_idx, enso) -> list[dict]:
    """Por pentada de siembra: % de años con lluvias ya establecidas y con 10 días secos después."""
    first = next(iter(seasons_map.values()))
    rows = []
    for pos, (_, m, k) in enumerate(first):
        per_year = {}
        for y, candidates in seasons_map.items():
            i = index[candidates[pos]]
            window = series[i:i + ONSET_WINDOW_PENTADS]
            if window.size < ONSET_WINDOW_PENTADS or not np.all(np.isfinite(window)):
                continue
            dry = window < ONSET_DRY_MM
            spell = any(dry[j:j + ONSET_DRY_SPELL].all() for j in range(len(dry) - ONSET_DRY_SPELL + 1))
            established = onset_idx.get(y) is not None and onset_idx[y] <= i
            per_year[y] = (established, spell, float(np.sum(window)))

        def summary(years: list[int]) -> dict | None:
            vals = [per_year[y] for y in years if y in per_year]
            if len(vals) < MIN_ENSO_YEARS:
                return None
            return {
                "anios": len(vals),
                "lluvias_establecidas_pct": round(100.0 * np.mean([v[0] for v in vals]), 0),
                "seco_10d_pct": round(100.0 * np.mean([v[1] for v in vals]), 0),
                "lluvia_30d_mm_p50": round(float(np.median([v[2] for v in vals])), 0),
            }

        rows.append({
            "fecha": f"{m:02d}-{1 + 5 * (k - 1):02d}",
            "todos": summary(list(per_year)),
            **{fase: summary([y for y, e in enso.items() if e["fase"] == fase]) for fase in ("nino", "nina", "neutro")},
        })
    return rows


def _enso_monthly(series: np.ndarray, ym_all: dict, enso: dict, terciles: dict[int, tuple[float, float]]) -> dict:
    """% de años con mes seco (< p33) / lluvioso (> p67) por fase ENSO, meses de la temporada."""
    out = {}
    for fase in ("nino", "nina", "neutro"):
        months = []
        for m in (9, 10, 11, 12, 1, 2, 3, 4):
            totals = []
            for y, e in enso.items():
                if e["fase"] != fase:
                    continue
                yy = y if m >= 9 else y + 1
                idx = ym_all.get((yy, m))
                if idx is None:
                    continue
                vals = series[idx]
                if np.all(np.isfinite(vals)):
                    totals.append(float(np.sum(vals)))
            if len(totals) < MIN_ENSO_YEARS:
                continue
            lo, hi = terciles[m]
            totals = np.array(totals)
            months.append({
                "mes": m,
                "anios": int(totals.size),
                "seco_pct": round(100.0 * float((totals < lo).mean()), 0),
                "normal_pct": round(100.0 * float(((totals >= lo) & (totals <= hi)).mean()), 0),
                "lluvioso_pct": round(100.0 * float((totals > hi).mean()), 0),
            })
        out[fase] = {"anios": sum(1 for e in enso.values() if e["fase"] == fase), "mensual": months}
    return out


def _station_tmean_doy(obs: pd.DataFrame) -> dict[str, list[float]]:
    """Temperatura media diaria típica (día del año 1-365, media móvil de 31 días) por estación."""
    out = {}
    valid = obs[(obs["origen"] == "observado")].dropna(subset=["tmin_c", "tmax_c"])
    for sid, g in valid.groupby("estacion_id"):
        doy = g.fecha.dt.day_of_year.clip(upper=365)
        mean = ((g.tmin_c + g.tmax_c) / 2.0).groupby(doy).mean().reindex(range(1, 366)).interpolate(limit_direction="both")
        smooth = pd.concat([mean.iloc[-15:], mean, mean.iloc[:15]]).rolling(31, center=True).mean().iloc[15:-15]
        out[sid] = [round(float(v), 1) for v in smooth.to_numpy()]
    return out


def main() -> None:
    locs = _locations()
    ids = [loc["id"] for loc in locs]
    print(f"[INFO] {len(locs)} ubicaciones")

    rain_daily = _rain_daily(locs)
    pentads = [(y, m, k) for y in RAIN_YEARS for m in range(1, 13) for k in range(1, 7)]
    rain = _to_pentads(rain_daily, ids, pentads)
    print(f"[OK] CHIRPS pentadas {rain.shape}; faltantes {np.isnan(rain).mean():.1%}")

    tmin_daily = _tmin_daily(locs)
    print(f"[OK] NASA POWER Tmin {len(tmin_daily)} registros")

    stations = pd.read_parquet(ARTIFACTS / "estaciones.parquet")
    stations["estacion_id"] = stations["estacion_id"].astype(str).str.zfill(6)
    era5 = _era5_stations(stations)
    obs = pd.read_parquet(ARTIFACTS / "obs_diaria.parquet")
    obs["estacion_id"] = obs["estacion_id"].astype(str).str.zfill(6)
    obs["fecha"] = pd.to_datetime(obs["fecha"])
    obs_valid = obs.dropna(subset=["pp_mm"])
    wet_freq = (
        obs_valid.assign(mes=obs_valid.fecha.dt.month, humedo=obs_valid.pp_mm >= 1.0)
        .groupby(["estacion_id", "mes"])["humedo"].mean()
    )

    pentad_index = {p: i for i, p in enumerate(pentads)}
    seasons_map = _season_candidates(pentads)
    ym_index = {(y, m): [pentad_index[(y, m, k)] for k in range(1, 7)] for y in NORMAL_YEARS for m in range(1, 13)}
    col = {loc_id: j for j, loc_id in enumerate(ids)}
    ym_all = {(y, m): [pentad_index[(y, m, k)] for k in range(1, 7)] for y in RAIN_YEARS for m in range(1, 13)}
    enso = _enso_by_season(_oni())
    print(f"[OK] ONI: {sum(e['fase'] == 'nino' for e in enso.values())} temporadas Niño, "
          f"{sum(e['fase'] == 'nina' for e in enso.values())} Niña")
    tmean_doy = _station_tmean_doy(obs)

    # Calibración por zona (estación SENAMHI): umbral de día con lluvia y factor de cantidad.
    zone_calibration: dict[tuple[str, int], dict] = {}
    for sid in stations["estacion_id"]:
        st_era5 = era5[era5.id == sid].dropna(subset=["pp"])
        st_rain = rain[:, col[sid]]
        for m in range(1, 13):
            era5_m = st_era5[st_era5.fecha.dt.month == m]["pp"].to_numpy()
            chirps_mean = np.nanmean([np.nansum(st_rain[ym_index[(y, m)]]) for y in NORMAL_YEARS]) / pd.Period(f"2001-{m:02d}").days_in_month
            target = float(wet_freq.get((sid, m), np.nan))
            zone_calibration[(sid, m)] = {
                "frecuencia_lluvia_obs": round(target, 3) if np.isfinite(target) else None,
                "umbral_modelo_mm": round(max(float(np.quantile(era5_m, 1.0 - target)), 0.1), 2)
                if era5_m.size and np.isfinite(target) else 1.0,
                "factor_cantidad": round(float(chirps_mean / era5_m.mean()), 3)
                if era5_m.size and era5_m.mean() > 0.05 else 1.0,
                "estacion_referencia": sid,
            }

    result = {}
    tmin_days_all = sorted(tmin_daily["fecha"].unique())
    days = [pd.Timestamp(d).date() for d in tmin_days_all]
    tmin_by_id = {k: g.set_index("fecha")["t"] for k, g in tmin_daily.groupby("id")}
    # Corrección de Tmin (NASA POWER es más cálido que las estaciones en valles andinos):
    # mapeo de cuantiles mensual con la Tmin observada de la estación SENAMHI de la zona.
    obs_t = obs[(obs["origen"] == "observado")].dropna(subset=["tmin_c"])
    qm_delta: dict[tuple[str, int], np.ndarray] = {}
    qm_info: dict[str, dict] = {}
    for sid in stations["estacion_id"]:
        st_nasa = tmin_by_id[sid]
        st_obs = obs_t[obs_t.estacion_id == sid]
        for m in range(1, 13):
            o = st_obs[st_obs.fecha.dt.month == m]["tmin_c"].to_numpy()
            n = st_nasa[st_nasa.index.month == m].dropna().to_numpy()
            qm_delta[(sid, m)] = (np.percentile(o, QM_LEVELS) - np.percentile(n, QM_LEVELS)) if o.size >= 60 and n.size else np.zeros(QM_LEVELS.size)
        qm_info[sid] = {
            "dias_observados": int(len(st_obs)),
            "periodo_obs": f"{st_obs.fecha.min():%Y}-{st_obs.fecha.max():%Y}" if len(st_obs) else None,
        }

    def corrected_tmin(raw: np.ndarray, months: np.ndarray, sid: str) -> np.ndarray:
        out = raw.copy()
        for m in range(1, 13):
            sel = (months == m) & np.isfinite(raw)
            if not sel.any():
                continue
            vals = raw[sel]
            ranks = (np.argsort(np.argsort(vals)) + 0.5) / vals.size * 100.0
            out[sel] = vals + np.interp(ranks, QM_LEVELS, qm_delta[(sid, m)])
        return out

    # Heladas: la validación dejando una estación fuera mostró errores de 1.5 a 6.7 °C al transferir la
    # corrección de una estación a otra (la helada depende del microrelieve, no de la celda de 0.5°).
    # Por eso la climatología de heladas se publica SOLO en las 5 estaciones (NASA POWER 1991-2020
    # corregido con su propia Tmin observada) y cada distrito la muestra como referencia rotulada.
    months_of_days = np.array([d.month for d in days])
    station_frost: dict[str, dict] = {}
    for st in stations.itertuples():
        sid = st.estacion_id
        raw = tmin_by_id[sid].reindex(pd.to_datetime(days)).to_numpy(dtype=float)
        t_corr = corrected_tmin(raw, months_of_days, sid)
        monthly = {}
        for m in range(1, 13):
            values = t_corr[(months_of_days == m) & np.isfinite(t_corr)]
            monthly[m] = {
                "prob_helada_dia_pct": round(100.0 * float((values <= FROST_C).mean()), 1) if values.size else None,
                "tmin_media_c": round(float(values.mean()), 1) if values.size else None,
            }
        station_frost[sid] = {
            "mensual": monthly,
            "temporada": _frost_season(days, t_corr),
            "estacion": {"id": sid, "nombre": st.nombre, "altitud_m": int(st.altitud)},
        }

    for loc in locs:
        nearest = min(stations.itertuples(), key=lambda s: (s.lat - loc["lat"]) ** 2 + (s.lon - loc["lon"]) ** 2).estacion_id
        series = rain[:, col[loc["id"]]]
        ref = station_frost[nearest]
        mensual = []
        for m in range(1, 13):
            totals = [float(np.nansum(series[ym_index[(y, m)]])) for y in NORMAL_YEARS]
            mensual.append({
                "mes": m,
                "lluvia_mm_p50": round(float(np.nanmedian(totals)), 1),
                "lluvia_mm_p20": round(float(np.nanpercentile(totals, 20)), 1),
                "lluvia_mm_p80": round(float(np.nanpercentile(totals, 80)), 1),
                "prob_helada_dia_pct": ref["mensual"][m]["prob_helada_dia_pct"],
                "tmin_media_c": ref["mensual"][m]["tmin_media_c"],
                "calibracion": zone_calibration[(nearest, m)],
            })
        terciles = {}
        for m in range(1, 13):
            totals = [float(np.nansum(series[ym_index[(y, m)]])) for y in NORMAL_YEARS]
            terciles[m] = (float(np.percentile(totals, 100 / 3)), float(np.percentile(totals, 200 / 3)))
            mensual[m - 1]["lluvia_mm_p33"] = round(terciles[m][0], 1)
            mensual[m - 1]["lluvia_mm_p67"] = round(terciles[m][1], 1)
        onset_idx = _onset_index_by_season(series, seasons_map, pentad_index)
        result[loc["id"]] = {
            "lat": round(loc["lat"], 4),
            "lon": round(loc["lon"], 4),
            "altitud_m": int(round(loc["alt"])),
            "estacion_referencia": nearest,
            "mensual": mensual,
            "inicio_lluvias": _onset_stats(pentads, series, seasons_map, pentad_index),
            "enso_lluvia": _enso_monthly(series, ym_all, enso, terciles),
            "siembra": _sowing_stats(series, seasons_map, pentad_index, onset_idx, enso),
            "heladas": {
                **ref["temporada"],
                "referencia": {
                    **ref["estacion"],
                    "es_propia": loc["id"] == nearest,
                    "altitud_ubicacion_m": int(round(loc["alt"])),
                },
            },
        }

    OUT.write_text(json.dumps({
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "fuentes": {
            "lluvia": "CHIRPS v2 diario (UCSB CHC) vía ClimateSERV (NASA SERVIR), promedio del polígono distrital; normal 1991-2020",
            "heladas": "Estación SENAMHI de referencia: NASA POWER (MERRA-2) Tmin diaria 1991-2020 corregida por mapeo de cuantiles mensual con la Tmin observada en la propia estación. No se extrapola a cada distrito: la corrección no se transfiere entre estaciones (error de 1.5 a 6.7 °C en validación dejando una fuera)",
            "calibracion": "ERA5 (ECMWF) 2011-2020 en las 5 estaciones SENAMHI frente a la frecuencia observada y a CHIRPS",
            "enso": "Índice ONI (NOAA CPC); temporada set-ago clasificada por el ONI de nov-ene (±0.5 °C)",
            "fenologia": "Temperatura media diaria típica observada en la estación SENAMHI de referencia",
        },
        "correccion_tmin": qm_info,
        "enso_temporadas": {str(y): e for y, e in enso.items()},
        "estaciones": {
            sid: {**station_frost[sid]["estacion"], "tmedia_dia_c": tmean_doy.get(sid)} for sid in station_frost
        },
        "ubicaciones": result,
    }, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[LISTO] {OUT} ({len(result)} ubicaciones)")


if __name__ == "__main__":
    main()
