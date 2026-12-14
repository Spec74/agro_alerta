"""
Perspectiva estacional ECMWF SEAS5 calibrada con sus retropronósticos (Copernicus CDS).

Método estándar de los productos C3S:
1. Pronóstico del mes de inicio actual (51 miembros) y retropronósticos 1993-2016 del mismo mes de
   inicio (25 miembros x 24 años), lluvia mensual media, plazos de 1 a 6 meses, recuadro de Ayacucho.
2. Para cada celda y plazo, los terciles salen del clima DEL MODELO (los 600 valores del
   retropronóstico): así se elimina su sesgo húmedo. Probabilidad de cada tercil = % de los 51
   miembros del pronóstico en él.
3. Verificación local: en cada año 1993-2016 se compara la categoría más probable del
   retropronóstico (validación cruzada dejando ese año fuera) con la categoría observada en CHIRPS
   del distrito. Se publica el % de aciertos (por azar sería 33 %) y el RPSS.

Requisitos (solo para este script): pip install cdsapi xarray netCDF4, archivo ~/.cdsapirc con la
clave del CDS y la licencia del conjunto "seasonal-monthly-single-levels" aceptada en la web.
Salida: backend/app/data/seas5_perspectiva.json.
Uso:  python scripts/build_seas5_outlook.py [--anio 2026 --mes 12]
"""
from __future__ import annotations

import argparse
import json
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(".")
CACHE = ROOT / "tmp_climatology_cache" / "seas5"
CLIMATOLOGY = ROOT / "backend" / "app" / "data" / "climatologia_ayacucho.json"
CHIRPS_CACHE = ROOT / "tmp_climatology_cache" / "climateserv_chirps"
CHIRPS_MONTHLY = ROOT / "backend" / "app" / "data" / "chirps_mensual_ayacucho.json"
OUT = ROOT / "backend" / "app" / "data" / "seas5_perspectiva.json"
AREA = [-12, -76, -16, -72]  # N, O, S, E
HINDCAST_YEARS = list(range(1993, 2017))
LEADS = [1, 2, 3, 4, 5, 6]


def _retrieve(years: list[int], month: int, target: Path) -> Path:
    import cdsapi

    if target.exists():
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    cdsapi.Client(progress=False).retrieve(
        "seasonal-monthly-single-levels",
        {
            "originating_centre": "ecmwf",
            "system": "51",
            "variable": ["total_precipitation"],
            "product_type": ["monthly_mean"],
            "year": [str(y) for y in years],
            "month": [f"{month:02d}"],
            "leadtime_month": [str(lead) for lead in LEADS],
            "data_format": "netcdf",
            "area": AREA,
        },
        str(target),
    )
    return target


def _load(path: Path):
    """(años de inicio, plazos, miembros, lat, lon) -> mm/mes."""
    import xarray as xr

    ds = xr.open_dataset(path)
    var = ds["tprate"] if "tprate" in ds else ds[list(ds.data_vars)[0]]
    dims = {d.lower(): d for d in var.dims}
    member = next(d for k, d in dims.items() if "number" in k or "member" in k)
    lead = next(d for k, d in dims.items() if "forecastmonth" in k or "leadtime" in k or "step" in k)
    time = next(d for k, d in dims.items() if "time" in k and d != lead)
    lat = next(d for k, d in dims.items() if k.startswith("lat"))
    lon = next(d for k, d in dims.items() if k.startswith("lon"))
    arr = var.transpose(time, lead, member, lat, lon).values.astype(float)
    # tprate en m/s -> mm/mes (30.4 días medios)
    arr = arr * 1000.0 * 86400.0 * 30.4
    years = [int(str(t)[:4]) for t in var[time].values]
    return years, arr, var[lat].values.astype(float), var[lon].values.astype(float)


def _category(value: float, lo: float, hi: float) -> int:
    return 0 if value < lo else 2 if value > hi else 1


def _rps(probs: np.ndarray, obs_cat: int) -> float:
    cum_p = np.cumsum(probs)
    cum_o = np.cumsum(np.eye(3)[obs_cat])
    return float(np.sum((cum_p - cum_o) ** 2))


def _refresh_chirps_monthly() -> None:
    """Resume el caché diario de CHIRPS (si existe) en lluvia mensual por ubicación, versionada en git."""
    if not CHIRPS_CACHE.exists():
        return
    out: dict[str, dict[str, float]] = {}
    for path in sorted(CHIRPS_CACHE.glob("*_*.json")):
        loc_id = path.stem.split("_")[0]
        totals = out.setdefault(loc_id, {})
        counts: dict[str, int] = {}
        for day, value in json.loads(path.read_text(encoding="utf-8")):
            if value is None or not np.isfinite(float(value)):
                continue
            key = day[:7]
            totals[key] = totals.get(key, 0.0) + float(value)
            counts[key] = counts.get(key, 0) + 1
        for key in list(totals):
            days_in_month = (date(int(key[:4]) + int(key[5:]) // 12, int(key[5:]) % 12 + 1, 1) - date(int(key[:4]), int(key[5:]), 1)).days
            if counts.get(key, 0) < days_in_month and key in counts:
                totals.pop(key)  # mes incompleto
    compact = {loc: {k: round(v, 1) for k, v in sorted(series.items())} for loc, series in out.items()}
    CHIRPS_MONTHLY.write_text(json.dumps({"fuente": "CHIRPS v2 vía ClimateSERV, promedio del polígono distrital", "mm": compact},
                                         separators=(",", ":")), encoding="utf-8")


_chirps_cache: dict | None = None


def _chirps_monthly(loc_id: str) -> dict[tuple[int, int], float]:
    """Lluvia mensual CHIRPS del distrito."""
    global _chirps_cache
    if _chirps_cache is None:
        _chirps_cache = json.loads(CHIRPS_MONTHLY.read_text(encoding="utf-8"))["mm"] if CHIRPS_MONTHLY.exists() else {}
    return {(int(k[:4]), int(k[5:7])): v for k, v in _chirps_cache.get(loc_id, {}).items()}


def main() -> None:
    parser = argparse.ArgumentParser()
    today = date.today()
    parser.add_argument("--anio", type=int, default=today.year)
    parser.add_argument("--mes", type=int, default=today.month)
    args = parser.parse_args()
    init_y, init_m = args.anio, args.mes
    _refresh_chirps_monthly()

    fc_path = _retrieve([init_y], init_m, CACHE / f"fc_{init_y}{init_m:02d}.nc")
    hc_path = _retrieve(HINDCAST_YEARS, init_m, CACHE / f"hc_{init_m:02d}.nc")
    _, fc, lats, lons = _load(fc_path)
    hc_years, hc, _, _ = _load(hc_path)
    fc = fc[0]  # (plazo, miembro, lat, lon)

    clim = json.loads(CLIMATOLOGY.read_text(encoding="utf-8"))["ubicaciones"]
    result = {}
    for loc_id, loc in clim.items():
        i = int(np.argmin(np.abs(lats - loc["lat"])))
        j = int(np.argmin(np.abs(lons - loc["lon"])))
        obs = _chirps_monthly(loc_id)
        months = []
        for k, lead in enumerate(LEADS):
            target_m = (init_m - 1 + lead - 1) % 12 + 1
            target_y = init_y + (init_m - 1 + lead - 1) // 12
            hind = hc[:, k, :, i, j]  # (años, miembros)
            pool = hind[np.isfinite(hind)]
            lo, hi = np.percentile(pool, [100 / 3, 200 / 3])
            members = fc[k, :, i, j]
            members = members[np.isfinite(members)]
            probs = np.array([(members < lo).mean(), ((members >= lo) & (members <= hi)).mean(), (members > hi).mean()])

            # Verificación cruzada contra CHIRPS del distrito.
            hits, rps_model, rps_clim, n = 0, 0.0, 0.0, 0
            obs_series = []
            for yi, y in enumerate(hc_years):
                ty = y + (init_m - 1 + lead - 1) // 12
                if (ty, target_m) in obs:
                    obs_series.append((yi, obs[(ty, target_m)]))
            if len(obs_series) >= 15:
                obs_vals = np.array([v for _, v in obs_series])
                for yi, value in obs_series:
                    others = np.concatenate([hind[x][np.isfinite(hind[x])] for x in range(len(hc_years)) if x != yi])
                    m_lo, m_hi = np.percentile(others, [100 / 3, 200 / 3])
                    ens = hind[yi][np.isfinite(hind[yi])]
                    p = np.array([(ens < m_lo).mean(), ((ens >= m_lo) & (ens <= m_hi)).mean(), (ens > m_hi).mean()])
                    o_rest = np.delete(obs_vals, [idx for idx, (x, _) in enumerate(obs_series) if x == yi])
                    o_lo, o_hi = np.percentile(o_rest, [100 / 3, 200 / 3])
                    cat = _category(value, o_lo, o_hi)
                    hits += int(np.argmax(p) == cat)
                    rps_model += _rps(p, cat)
                    rps_clim += _rps(np.array([1 / 3, 1 / 3, 1 / 3]), cat)
                    n += 1
            months.append({
                "anio": int(target_y),
                "mes": int(target_m),
                "plazo_meses": lead,
                "prob_seco_pct": round(100 * float(probs[0]), 0),
                "prob_normal_pct": round(100 * float(probs[1]), 0),
                "prob_lluvioso_pct": round(100 * float(probs[2]), 0),
                "aciertos_pct": round(100.0 * hits / n, 0) if n else None,
                "rpss": round(1.0 - rps_model / rps_clim, 2) if n and rps_clim > 0 else None,
                "anios_verificados": n,
            })
        result[loc_id] = {"celda": {"lat": float(lats[i]), "lon": float(lons[j])}, "meses": months}

    OUT.write_text(json.dumps({
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "inicio": f"{init_y}-{init_m:02d}",
        "fuente": "ECMWF SEAS5 (sistema 51) vía Copernicus Climate Data Store; terciles del retropronóstico 1993-2016",
        "verificacion": "Aciertos de la categoría más probable y RPSS frente a CHIRPS del distrito, validación cruzada 1993-2016",
        "ubicaciones": result,
    }, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[LISTO] {OUT} ({len(result)} ubicaciones, inicio {init_y}-{init_m:02d})")


if __name__ == "__main__":
    main()
