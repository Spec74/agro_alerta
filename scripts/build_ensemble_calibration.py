"""
Calibración por modelo de los ensambles a 15 días (corrección de sesgo tipo MOS).

Con la Historical Forecast API de Open-Meteo se descargan los pronósticos a 1 día de cada modelo
global en las 5 estaciones SENAMHI (a la altitud de la estación) y se comparan con lo observado.
Por estación, modelo y trimestre (DEF, MAM, JJA, SON) se calcula:

* sesgo de Tmin (pronóstico - observado), que se resta a cada miembro del ensamble;
* umbral de "día con lluvia" del modelo que reproduce la frecuencia observada de días >= 1 mm;
* factor de cantidad de lluvia (total observado / total pronosticado).

También se guardan las métricas de verificación (error medio absoluto con y sin sesgo,
correlación, CSI de lluvia) que justifican qué modelos entran al ensamble multimodelo.

Salida: backend/app/data/calibracion_ensamble.json
Uso:    python scripts/build_ensemble_calibration.py
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime, timezone
from pathlib import Path

import httpx
import numpy as np
import pandas as pd

ROOT = Path(".")
ARTIFACTS = ROOT / "intelligence" / "artifacts"
CACHE = ROOT / "tmp_climatology_cache" / "historical_forecast"
OUT = ROOT / "backend" / "app" / "data" / "calibracion_ensamble.json"
URL = "https://historical-forecast-api.open-meteo.com/v1/forecast"
START = "2024-03-01"

# Modelo determinista verificable -> clave del ensamble en la Ensemble API.
MODELS = {
    "ecmwf_ifs025": "ecmwf_ifs025_ensemble",
    "gfs_seamless": "ncep_gefs025",
    "ecmwf_aifs025_single": "ecmwf_aifs025_ensemble",
    "gem_seamless": "gem_global_ensemble",
    "ukmo_seamless": "ukmo_global_ensemble_20km",
    # Verificados pero no usados en el ensamble (menor precisión en Ayacucho):
    "icon_seamless": "icon_seamless_eps",
    "jma_seamless": None,
    "meteofrance_seamless": None,
}
SEASONS = {12: "DEF", 1: "DEF", 2: "DEF", 3: "MAM", 4: "MAM", 5: "MAM", 6: "JJA", 7: "JJA", 8: "JJA", 9: "SON", 10: "SON", 11: "SON"}
MIN_DAYS = 30


def _download(station, end: str) -> dict:
    sid = str(station.estacion_id).zfill(6)
    path = CACHE / f"{sid}_{end}.json"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        response = httpx.get(URL, params={
            "latitude": station.lat, "longitude": station.lon, "elevation": station.altitud,
            "start_date": START, "end_date": end,
            "daily": "temperature_2m_min,precipitation_sum",
            "models": ",".join(MODELS), "timezone": "America/Lima",
        }, timeout=180)
        response.raise_for_status()
        path.write_text(response.text, encoding="utf-8")
        time.sleep(2)
    return json.loads(path.read_text(encoding="utf-8"))["daily"]


def _calibrate(m: pd.DataFrame, t: str, p: str) -> dict | None:
    temp = m.dropna(subset=[t, "tmin_c"])
    rain = m.dropna(subset=[p, "pp_mm"])
    if len(temp) < MIN_DAYS or len(rain) < MIN_DAYS:
        return None
    err = temp[t] - temp["tmin_c"]
    wet_freq = float((rain["pp_mm"] >= 1.0).mean())
    threshold = float(np.quantile(rain[p], 1.0 - wet_freq)) if 0 < wet_freq < 1 else 1.0
    model_total = float(rain[p].sum())
    return {
        "dias": int(len(temp)),
        "sesgo_tmin_c": round(float(err.mean()), 2),
        "umbral_lluvia_mm": round(max(threshold, 0.1), 2),
        "factor_lluvia": round(float(rain["pp_mm"].sum()) / model_total, 3) if model_total > 1 else 1.0,
        "frecuencia_lluvia_obs": round(wet_freq, 3),
    }


def main() -> None:
    stations = pd.read_parquet(ARTIFACTS / "estaciones.parquet")
    obs = pd.read_parquet(ARTIFACTS / "obs_diaria.parquet")
    obs = obs[obs["origen"] == "observado"].copy()
    obs["fecha"] = pd.to_datetime(obs["fecha"])
    obs["estacion_id"] = obs["estacion_id"].astype(str).str.zfill(6)
    end = min(obs["fecha"].max().date(), date.today()).isoformat()

    calibration: dict = {}
    metrics: list[dict] = []
    for station in stations.itertuples():
        sid = str(station.estacion_id).zfill(6)
        daily = pd.DataFrame(_download(station, end))
        daily["fecha"] = pd.to_datetime(daily["time"])
        merged = daily.merge(obs[obs["estacion_id"] == sid][["fecha", "tmin_c", "pp_mm"]], on="fecha")
        merged["temporada"] = merged["fecha"].dt.month.map(SEASONS)
        calibration[sid] = {}
        for model, ensemble_key in MODELS.items():
            t, p = f"temperature_2m_min_{model}", f"precipitation_sum_{model}"
            if t not in merged:
                continue
            whole = _calibrate(merged, t, p)
            if whole is None:
                continue
            temp = merged.dropna(subset=[t, "tmin_c"])
            err = temp[t] - temp["tmin_c"]
            rain = merged.dropna(subset=[p, "pp_mm"])
            wet_o, wet_f = rain["pp_mm"] >= 1, rain[p] >= whole["umbral_lluvia_mm"]
            hits, fa, miss = (wet_o & wet_f).sum(), (~wet_o & wet_f).sum(), (wet_o & ~wet_f).sum()
            metrics.append({
                "estacion": sid, "modelo": model, "dias": whole["dias"],
                "mae_c": round(float(err.abs().mean()), 2),
                "mae_corregido_c": round(float((err - err.mean()).abs().mean()), 2),
                "sesgo_c": whole["sesgo_tmin_c"],
                "correlacion": round(float(np.corrcoef(temp[t], temp["tmin_c"])[0, 1]), 2),
                "csi_lluvia_calibrado": round(float(hits / max(1, hits + fa + miss)), 2),
            })
            if ensemble_key is None:
                continue
            seasons = {}
            for season, part in merged.groupby("temporada"):
                seasons[season] = _calibrate(part, t, p) or whole
            calibration[sid][ensemble_key] = {"anual": whole, "temporadas": seasons}

    summary = (
        pd.DataFrame(metrics).groupby("modelo")[["mae_c", "mae_corregido_c", "sesgo_c", "correlacion", "csi_lluvia_calibrado"]]
        .mean().round(2).sort_values("mae_corregido_c")
    )
    print(summary)
    OUT.write_text(json.dumps({
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "periodo": f"{START} a {end}",
        "fuente": "Open-Meteo Historical Forecast API (pronóstico a 1 día) frente a SENAMHI observado",
        "modelos_en_ensamble": [k for k in MODELS.values() if k],
        "verificacion_por_modelo": summary.reset_index().to_dict(orient="records"),
        "estaciones": calibration,
    }, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[LISTO] {OUT}")


if __name__ == "__main__":
    main()
