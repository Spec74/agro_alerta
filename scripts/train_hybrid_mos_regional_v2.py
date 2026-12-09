"""
Entrenamiento del motor predictivo regional unificado `Hybrid-MOS-Regional-v2`
con Predicción Conformal Dividida (Split Conformal Prediction, P10-P90) para Ayacucho.

Características principales:
- Estimador regional único por horizonte (+1d, +2d, +3d) basado en
  `HistGradientBoostingRegressor` (agnóstico a la estación; transferible a nuevas EMAs).
- Integra:
  1. Descriptores topográficos Copernicus DEM GLO-30 (altitud, TPI 500m, TPI 2500m, CAD).
  2. Estado físico observado (Tmin, Tmax, DTR, HR, VPD, punto de rocío, bulbo húmedo Tw
     ajustado a presión barométrica andina FAO-56, API suelo, rezagos y medias móviles).
  3. Inversión térmica interandina regional (delta Tmin puna - valle Wayllapampa).
  4. Forzamiento sinóptico NWP (Tmin NWP, HR NWP, nubosidad, viento, índice radiativo I_rad)
     obtenido de Open-Meteo ERA5 Archive (cacheado en `nwp_history_cache.parquet`).
- Validación estricta temporal out-of-time (Train <= 2023, Calibración Conformal 2024,
  Evaluación Ciega 2025-2026) con cuantiles conformales asimétricos (q10, q90) y
  probabilidad continua calibrada de helada P(Tmin <= 0 °C).
"""
from __future__ import annotations

import logging
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

import httpx
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import brier_score_loss, mean_absolute_error, root_mean_squared_error, roc_auc_score

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "backend"))

from app.services.agro_physics import compute_i_rad, compute_wet_bulb_temperature  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("train_hybrid_mos_v2")

ARTIFACTS_DIR = REPO_ROOT / "intelligence" / "artifacts"
TOPO_PATH = REPO_ROOT / "backend" / "app" / "data" / "ayacucho_topography_30m.parquet"
NWP_CACHE_PATH = ARTIFACTS_DIR / "nwp_history_cache.parquet"
OUTPUT_MODEL_PATH = ARTIFACTS_DIR / "modelo_hybrid_mos_regional_v2.joblib"

FEATURE_COLUMNS: List[str] = [
    # Topografía 30 m (universales, agnósticas a estación)
    "altitud",
    "lat",
    "lon",
    "tpi_500_m",
    "tpi_2500_m",
    "cad_index",
    # Estado físico observado
    "tmin_c",
    "tmax_c",
    "tmean_c",
    "dtr_c",
    "pp_mm",
    "hr_pct",
    "vpd_kpa",
    "dewpoint_c",
    "dewpoint_dep",
    "tw_c",
    "api_suelo",
    "delta_tmin_1d",
    "delta_rocio_1d",
    # Rezagos y memoria térmica
    "tmin_c_lag1",
    "tmin_c_lag2",
    "tmin_c_lag3",
    "tmin_c_roll3_mean",
    "tmin_c_roll7_mean",
    "tmin_c_roll7_std",
    "tmax_c_roll3_mean",
    "hr_pct_roll3_mean",
    "dtr_c_roll3_mean",
    # Estacionalidad
    "doy_sin",
    "doy_cos",
    "mes_sin",
    "mes_cos",
    # Inversión regional interandina
    "delta_t_puna_valle",
    # Forzamiento sinóptico NWP para el horizonte objetivo t+h
    "nwp_tmin_c",
    "nwp_humidity_pct",
    "nwp_cloud_cover_pct",
    "nwp_wind_speed_ms",
    "nwp_i_rad",
    "nwp_tw_c",
    "nwp_tmin_minus_obs",
]


def _load_or_fetch_nwp_cache(estaciones: pd.DataFrame, obs: pd.DataFrame) -> pd.DataFrame:
    if NWP_CACHE_PATH.exists():
        logger.info("Cargando caché histórico NWP desde %s", NWP_CACHE_PATH)
        df = pd.read_parquet(NWP_CACHE_PATH)
        df["estacion_id"] = df["estacion_id"].astype(str).str.zfill(6)
        df["fecha"] = pd.to_datetime(df["fecha"])
        return df

    logger.info("Descargando covariables sinópticas históricas ERA5 (Open-Meteo Archive)...")
    frames: List[pd.DataFrame] = []
    min_date = max(obs["fecha"].min(), pd.Timestamp("2015-01-01")).strftime("%Y-%m-%d")
    max_date = obs["fecha"].max().strftime("%Y-%m-%d")

    for _, st in estaciones.iterrows():
        eid = str(st["estacion_id"]).zfill(6)
        try:
            resp = httpx.get(
                "https://archive-api.open-meteo.com/v1/archive",
                params={
                    "latitude": float(st["lat"]),
                    "longitude": float(st["lon"]),
                    "elevation": float(st["altitud"]),
                    "start_date": min_date,
                    "end_date": max_date,
                    "daily": "temperature_2m_min,relative_humidity_2m_mean,cloud_cover_mean,wind_speed_10m_mean",
                    "wind_speed_unit": "ms",
                    "timezone": "America/Lima",
                },
                timeout=35.0,
            )
            resp.raise_for_status()
            daily = resp.json().get("daily", {})
            st_df = pd.DataFrame(
                {
                    "estacion_id": eid,
                    "fecha": pd.to_datetime(daily.get("time", [])),
                    "nwp_tmin_c": pd.to_numeric(daily.get("temperature_2m_min", []), errors="coerce"),
                    "nwp_humidity_pct": pd.to_numeric(daily.get("relative_humidity_2m_mean", []), errors="coerce"),
                    "nwp_cloud_cover_pct": pd.to_numeric(daily.get("cloud_cover_mean", []), errors="coerce"),
                    "nwp_wind_speed_ms": pd.to_numeric(daily.get("wind_speed_10m_mean", []), errors="coerce"),
                }
            )
            frames.append(st_df)
            logger.info("ERA5 descargado para estación %s: %d días", eid, len(st_df))
        except Exception as exc:
            logger.warning("No se pudo descargar ERA5 para %s: %s", eid, exc)

    if frames:
        nwp_df = pd.concat(frames, ignore_index=True).dropna(subset=["fecha"])
        nwp_df.to_parquet(NWP_CACHE_PATH, index=False)
        logger.info("Caché NWP guardado en %s (%d filas).", NWP_CACHE_PATH, len(nwp_df))
        return nwp_df

    logger.warning("Sin acceso a ERA5; el entrenamiento continuará con NWP en NaN (manejado por HistGBR).")
    return pd.DataFrame(
        columns=[
            "estacion_id",
            "fecha",
            "nwp_tmin_c",
            "nwp_humidity_pct",
            "nwp_cloud_cover_pct",
            "nwp_wind_speed_ms",
        ]
    )


def _engineer_regional_dataset(
    obs: pd.DataFrame,
    estaciones: pd.DataFrame,
    topo: pd.DataFrame,
    nwp_df: pd.DataFrame,
) -> pd.DataFrame:
    df = obs.copy()
    df["estacion_id"] = df["estacion_id"].astype(str).str.zfill(6)
    df["fecha"] = pd.to_datetime(df["fecha"], errors="coerce")
    df = df.dropna(subset=["fecha", "tmin_c", "tmax_c"]).sort_values(["estacion_id", "fecha"])

    est = estaciones.copy()
    est["estacion_id"] = est["estacion_id"].astype(str).str.zfill(6)
    drop_cols = [c for c in ("altitud", "lat", "lon") if c in df.columns]
    if drop_cols:
        df = df.drop(columns=drop_cols)
    df = df.merge(est[["estacion_id", "altitud", "lat", "lon"]], on="estacion_id", how="left")

    if not topo.empty:
        st_topo = topo[topo["tipo_entidad"] == "ESTACION"][
            ["estacion_id", "tpi_500_m", "tpi_2500_m", "cad_index"]
        ].copy()
        st_topo["estacion_id"] = st_topo["estacion_id"].astype(str).str.zfill(6)
        df = df.merge(st_topo, on="estacion_id", how="left")
    else:
        df["tpi_500_m"] = 0.0
        df["tpi_2500_m"] = 0.0
        df["cad_index"] = 0.0

    # Inversión térmica interandina regional: promedio puna (000665, 000666) - valle (000664)
    puna = df[df["estacion_id"].isin(["000665", "000666"])].groupby("fecha")["tmin_c"].mean()
    valle = df[df["estacion_id"] == "000664"].set_index("fecha")["tmin_c"]
    inv_series = (puna - valle).rename("delta_t_puna_valle")
    df = df.merge(inv_series, on="fecha", how="left")

    parts: List[pd.DataFrame] = []
    for eid, grp in df.groupby("estacion_id", sort=False):
        g = grp.sort_values("fecha").drop_duplicates("fecha").copy()
        g["tmean_c"] = (g["tmax_c"] + g["tmin_c"]) / 2.0
        g["dtr_c"] = g["tmax_c"] - g["tmin_c"]
        g["pp_mm"] = pd.to_numeric(g.get("pp_mm", 0.0), errors="coerce").fillna(0.0)
        g["hr_pct"] = pd.to_numeric(g.get("hr_pct", np.nan), errors="coerce")
        hr_fill = g["hr_pct"].fillna(g["hr_pct"].median() if g["hr_pct"].notna().any() else 62.0)

        es_max = 0.6108 * np.exp((17.27 * g["tmax_c"]) / (g["tmax_c"] + 237.3))
        es_min = 0.6108 * np.exp((17.27 * g["tmin_c"]) / (g["tmin_c"] + 237.3))
        es = (es_max + es_min) / 2.0
        ea = es * (hr_fill / 100.0)
        g["vpd_kpa"] = np.maximum(0.0, es - ea)

        b, c = 17.625, 243.04
        gamma = np.log(np.clip(hr_fill / 100.0, 0.01, 1.0)) + (b * g["tmean_c"]) / (c + g["tmean_c"])
        g["dewpoint_c"] = (c * gamma) / (b - gamma)
        g["dewpoint_dep"] = g["tmin_c"] - g["dewpoint_c"]
        g["tw_c"] = compute_wet_bulb_temperature(
            g["tmin_c"].to_numpy(),
            hr_fill.to_numpy(),
            g["altitud"].fillna(3000.0).to_numpy(),
        )
        g["api_suelo"] = sum(g["pp_mm"].shift(lag).fillna(0.0) * (0.85**lag) for lag in range(7))
        g["delta_tmin_1d"] = g["tmin_c"].diff()
        g["delta_rocio_1d"] = g["dewpoint_c"].diff()

        for lag in (1, 2, 3):
            g[f"tmin_c_lag{lag}"] = g["tmin_c"].shift(lag)
        g["tmin_c_roll3_mean"] = g["tmin_c"].rolling(3, min_periods=1).mean()
        g["tmin_c_roll7_mean"] = g["tmin_c"].rolling(7, min_periods=1).mean()
        g["tmin_c_roll7_std"] = g["tmin_c"].rolling(7, min_periods=1).std().fillna(0.0)
        g["tmax_c_roll3_mean"] = g["tmax_c"].rolling(3, min_periods=1).mean()
        g["hr_pct_roll3_mean"] = hr_fill.rolling(3, min_periods=1).mean()
        g["dtr_c_roll3_mean"] = g["dtr_c"].rolling(3, min_periods=1).mean()

        doy = g["fecha"].dt.day_of_year
        mes = g["fecha"].dt.month
        g["doy_sin"] = np.sin(2.0 * np.pi * doy / 365.25)
        g["doy_cos"] = np.cos(2.0 * np.pi * doy / 365.25)
        g["mes_sin"] = np.sin(2.0 * np.pi * mes / 12.0)
        g["mes_cos"] = np.cos(2.0 * np.pi * mes / 12.0)

        parts.append(g)

    full = pd.concat(parts, ignore_index=True)

    # Preparar targets futuros t+1, t+2, t+3 exactos por fecha calendario (no por índice de fila)
    target_lookup = full[["estacion_id", "fecha", "tmin_c"]].copy()
    for h in (1, 2, 3):
        shifted = target_lookup.copy()
        shifted["fecha"] = shifted["fecha"] - pd.Timedelta(days=h)
        shifted = shifted.rename(columns={"tmin_c": f"target_tmin_h{h}"})
        full = full.merge(shifted, on=["estacion_id", "fecha"], how="left")

        if not nwp_df.empty:
            nwp_h = nwp_df.copy()
            nwp_h["fecha"] = nwp_h["fecha"] - pd.Timedelta(days=h)
            nwp_h = nwp_h.rename(
                columns={
                    "nwp_tmin_c": f"nwp_tmin_c_h{h}",
                    "nwp_humidity_pct": f"nwp_humidity_pct_h{h}",
                    "nwp_cloud_cover_pct": f"nwp_cloud_cover_pct_h{h}",
                    "nwp_wind_speed_ms": f"nwp_wind_speed_ms_h{h}",
                }
            )
            full = full.merge(nwp_h, on=["estacion_id", "fecha"], how="left")
        else:
            full[f"nwp_tmin_c_h{h}"] = np.nan
            full[f"nwp_humidity_pct_h{h}"] = np.nan
            full[f"nwp_cloud_cover_pct_h{h}"] = np.nan
            full[f"nwp_wind_speed_ms_h{h}"] = np.nan

    return full


def _prepare_horizon_frame(full: pd.DataFrame, h: int) -> pd.DataFrame:
    df = full.dropna(subset=[f"target_tmin_h{h}"]).copy()
    df["nwp_tmin_c"] = df[f"nwp_tmin_c_h{h}"]
    df["nwp_humidity_pct"] = df[f"nwp_humidity_pct_h{h}"]
    df["nwp_cloud_cover_pct"] = df[f"nwp_cloud_cover_pct_h{h}"]
    df["nwp_wind_speed_ms"] = df[f"nwp_wind_speed_ms_h{h}"]
    df["nwp_i_rad"] = compute_i_rad(
        df["nwp_cloud_cover_pct"].fillna(50.0).to_numpy(),
        df["nwp_wind_speed_ms"].fillna(2.0).to_numpy(),
    )
    df.loc[df["nwp_cloud_cover_pct"].isna(), "nwp_i_rad"] = np.nan

    valid_nwp_tw = df["nwp_tmin_c"].notna() & df["nwp_humidity_pct"].notna()
    df["nwp_tw_c"] = np.nan
    if valid_nwp_tw.any():
        df.loc[valid_nwp_tw, "nwp_tw_c"] = compute_wet_bulb_temperature(
            df.loc[valid_nwp_tw, "nwp_tmin_c"].to_numpy(),
            df.loc[valid_nwp_tw, "nwp_humidity_pct"].to_numpy(),
            df.loc[valid_nwp_tw, "altitud"].fillna(3000.0).to_numpy(),
        )
    df["nwp_tmin_minus_obs"] = df["nwp_tmin_c"] - df["tmin_c"]
    df["y"] = df[f"target_tmin_h{h}"]
    return df


def _conformal_frost_probability(y_hat: np.ndarray, residuals_cal: np.ndarray, threshold_c: float = 0.0) -> np.ndarray:
    """Probabilidad continua calibrada P(Tmin <= threshold_c) usando la distribución empírica conformal."""
    # Y = y_hat + r  =>  P(Y <= threshold) = P(r <= threshold - y_hat)
    # Con suavizado gaussiano ligero (sigma = 0.25 °C) para continuidad operativa
    sorted_r = np.sort(residuals_cal)
    probs = np.empty(len(y_hat), dtype=np.float64)
    for idx, pred in enumerate(y_hat):
        diff = threshold_c - pred
        # CDF empírica con suavizado kernel normal (ancho de banda 0.35 °C)
        z = (diff - sorted_r) / 0.35
        probs[idx] = float(np.mean(1.0 / (1.0 + np.exp(-1.702 * np.clip(z, -12.0, 12.0)))))
    return np.clip(probs, 0.005, 0.995)


def train() -> Dict[str, Any]:
    estaciones = pd.read_parquet(ARTIFACTS_DIR / "estaciones.parquet")
    obs = pd.read_parquet(ARTIFACTS_DIR / "obs_diaria.parquet")
    topo = pd.read_parquet(TOPO_PATH) if TOPO_PATH.exists() else pd.DataFrame()
    nwp_df = _load_or_fetch_nwp_cache(estaciones, obs)

    full = _engineer_regional_dataset(obs, estaciones, topo, nwp_df)
    logger.info("Dataset regional construido: %d filas, rango %s -> %s", len(full), full["fecha"].min().date(), full["fecha"].max().date())

    max_year = int(full["fecha"].dt.year.max())
    cal_year = max_year - 2
    test_start_year = max_year - 1

    horizontes_out: Dict[str, Any] = {}
    for h in (1, 2, 3):
        hdf = _prepare_horizon_frame(full, h)
        train_mask = hdf["fecha"].dt.year < cal_year
        cal_mask = hdf["fecha"].dt.year == cal_year
        test_mask = hdf["fecha"].dt.year >= test_start_year

        if train_mask.sum() < 500 or cal_mask.sum() < 100 or test_mask.sum() < 100:
            # Fallback proporcional temporal si la serie histórica fuera corta
            hdf = hdf.sort_values("fecha")
            n = len(hdf)
            train_df = hdf.iloc[: int(n * 0.70)]
            cal_df = hdf.iloc[int(n * 0.70) : int(n * 0.85)]
            test_df = hdf.iloc[int(n * 0.85) :]
        else:
            train_df = hdf[train_mask]
            cal_df = hdf[cal_mask]
            test_df = hdf[test_mask]

        X_train, y_train = train_df[FEATURE_COLUMNS], train_df["y"].to_numpy()
        X_cal, y_cal = cal_df[FEATURE_COLUMNS], cal_df["y"].to_numpy()
        X_test, y_test = test_df[FEATURE_COLUMNS], test_df["y"].to_numpy()

        model = HistGradientBoostingRegressor(
            max_iter=350,
            learning_rate=0.045,
            max_depth=6,
            min_samples_leaf=25,
            l2_regularization=1.5,
            random_state=42 + h,
        )
        model.fit(X_train, y_train)

        # Split Conformal Prediction sobre el conjunto de calibración temporal
        cal_preds = model.predict(X_cal)
        residuals_cal = y_cal - cal_preds
        q10 = float(np.quantile(residuals_cal, 0.10))
        q90 = float(np.quantile(residuals_cal, 0.90))

        # Evaluación ciega out-of-time
        test_preds = model.predict(X_test)
        mae = float(mean_absolute_error(y_test, test_preds))
        rmse = float(root_mean_squared_error(y_test, test_preds))
        bias = float(np.mean(test_preds - y_test))
        in_interval = (y_test >= (test_preds + q10)) & (y_test <= (test_preds + q90))
        coverage_80 = float(np.mean(in_interval) * 100.0)

        y_test_frost = (y_test <= 0.0).astype(int)
        frost_probs = _conformal_frost_probability(test_preds, residuals_cal, threshold_c=0.0)
        roc_auc = (
            float(roc_auc_score(y_test_frost, frost_probs))
            if len(np.unique(y_test_frost)) > 1
            else None
        )
        brier = float(brier_score_loss(y_test_frost, frost_probs))

        logger.info(
            "Horizonte +%dd | MAE=%.3f°C RMSE=%.3f°C Bias=%+.3f°C | q10=%+.2f q90=%+.2f | Cob80=%.1f%% | AUC=%s Brier=%.3f",
            h,
            mae,
            rmse,
            bias,
            q10,
            q90,
            coverage_80,
            f"{roc_auc:.3f}" if roc_auc is not None else "N/A",
            brier,
        )

        # Reentrenar modelo final con train + cal preservando cuantiles conformales de validación temporal
        final_train = pd.concat([train_df, cal_df], ignore_index=True)
        model_final = HistGradientBoostingRegressor(
            max_iter=350,
            learning_rate=0.045,
            max_depth=6,
            min_samples_leaf=25,
            l2_regularization=1.5,
            random_state=42 + h,
        )
        model_final.fit(final_train[FEATURE_COLUMNS], final_train["y"].to_numpy())

        horizontes_out[f"h{h}"] = {
            "nombre_modelo": "Hybrid-MOS-Regional-v2 (HistGradientBoosting + Conformal)",
            "regresor_tmin": model_final,
            "features": FEATURE_COLUMNS,
            "q10_residual": round(q10, 3),
            "q90_residual": round(q90, 3),
            "residuals_cal": np.round(residuals_cal, 3),
            "mae_tmin": round(mae, 3),
            "rmse_tmin": round(rmse, 3),
            "bias_tmin": round(bias, 3),
            "roc_auc_helada": round(roc_auc, 3) if roc_auc is not None else None,
            "brier_score": round(brier, 4),
            "cobertura_conformal_80_pct": round(coverage_80, 1),
            "n_train": int(len(train_df)),
            "n_cal": int(len(cal_df)),
            "n_test": int(len(test_df)),
        }

    artifact = {
        "modelo_version": "Hybrid-MOS-Regional-v2",
        "estandar_verificacion": f"Validación Temporal Out-of-Time (Calibración {cal_year}, Test ciego {test_start_year}-{max_year}) + Split Conformal Prediction",
        "generado_utc": datetime.now(timezone.utc).isoformat(),
        "features": FEATURE_COLUMNS,
        "usa_nwp": not nwp_df.empty,
        "usa_topografia_30m": not topo.empty,
        "horizontes": horizontes_out,
    }
    joblib.dump(artifact, OUTPUT_MODEL_PATH, compress=3)
    logger.info("Artefacto guardado en %s", OUTPUT_MODEL_PATH)
    return artifact


if __name__ == "__main__":
    train()
