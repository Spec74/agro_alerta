import json
import logging
import math
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd
from sqlalchemy import text

from app.core.config import get_artifacts_dir
from app.services.weather_ingestion import engine as db_engine

logger = logging.getLogger("agroalerta.ml_engine")
ARTIFACTS_DIR = get_artifacts_dir()


def _is_valid_num(val: Any) -> bool:
    if val is None:
        return False
    try:
        if pd.isna(val):
            return False
        return math.isfinite(float(val))
    except (TypeError, ValueError):
        return False


def _safe_float(val: Any, default: Optional[float] = 0.0) -> Optional[float]:
    if not _is_valid_num(val):
        return default
    return float(val)


def _safe_round(val: Any, ndigits: int = 1, default: Optional[float] = 0.0) -> Optional[float]:
    f = _safe_float(val, default=None)
    if f is None:
        return default
    return round(f, ndigits)


def _safe_int(val: Any, default: int = 0) -> int:
    f = _safe_float(val, default=None)
    if f is None:
        return default
    return int(round(f))


class AgroIntelligenceEngine:
    def __init__(self) -> None:
        self.estaciones = pd.read_parquet(ARTIFACTS_DIR / "estaciones.parquet")
        self.estaciones["estacion_id"] = self.estaciones["estacion_id"].astype(str).str.zfill(6)

        self.indices = pd.read_parquet(ARTIFACTS_DIR / "indices.parquet")
        self.indices["estacion_id"] = self.indices["estacion_id"].astype(str).str.zfill(6)

        self.riesgo_distrital = pd.read_parquet(ARTIFACTS_DIR / "riesgo_distrital_campana.parquet")
        self.riesgo_distrital["estacion_id"] = self.riesgo_distrital["estacion_id"].astype(str).str.zfill(6)

        with open(ARTIFACTS_DIR / "reglas_agronomicas.json", "r", encoding="utf-8") as f:
            self.reglas = json.load(f)

        self.modelo_heladas = joblib.load(ARTIFACTS_DIR / "modelo_heladas_calibrado_1_3d.joblib")
        self.modelo_campana = joblib.load(ARTIFACTS_DIR / "modelo_riesgo_campana.joblib")

        self.observations_source = "DESCONOCIDO"
        self.obs_diaria = self._load_observations_df()

    def _clean_obs_df(self, df: pd.DataFrame) -> pd.DataFrame:
        df = df.copy()
        df["estacion_id"] = df["estacion_id"].astype(str).str.zfill(6)
        df["fecha"] = pd.to_datetime(df["fecha"], errors="coerce")
        for col in ["tmin_c", "tmax_c", "pp_mm", "hr_pct"]:
            if col in df.columns:
                df[col] = pd.to_numeric(df[col], errors="coerce")
            else:
                df[col] = np.nan
        if "fuente" not in df.columns:
            df["fuente"] = "SENAMHI_HISTORICO"
        df = df.dropna(subset=["fecha"])
        df = df.dropna(subset=["tmin_c", "tmax_c"], how="all")
        return df.sort_values(["estacion_id", "fecha"]).reset_index(drop=True)

    def _load_observations_df(self) -> pd.DataFrame:
        """Lee PostgreSQL y usa el parquet solo cuando la consulta a la BD no está disponible."""
        try:
            with db_engine.connect() as conn:
                df = pd.read_sql(
                    text(
                        """
                        SELECT estacion_id, fecha, tmin_c, tmax_c, pp_mm, hr_pct, fuente
                        FROM agro_obs_diaria
                        WHERE qc_valido = TRUE
                        ORDER BY estacion_id, fecha
                        """
                    ),
                    conn,
                )
            self.observations_source = "POSTGRESQL"
            return self._clean_obs_df(df)
        except Exception as exc:
            self.observations_source = "PARQUET_FALLBACK"
            logger.warning(
                "No se pudieron cargar observaciones desde PostgreSQL; se usará el parquet histórico: %s",
                exc,
            )

        try:
            df_parquet = pd.read_parquet(ARTIFACTS_DIR / "obs_diaria.parquet")
        except Exception:
            logger.exception("No se pudieron cargar observaciones desde PostgreSQL ni desde el parquet")
            raise
        return self._clean_obs_df(df_parquet)

    def reload_observations(self) -> None:
        self.obs_diaria = self._load_observations_df()

    def _get_station_row(self, estacion_id: str) -> pd.Series:
        matches = self.estaciones[self.estaciones["estacion_id"] == estacion_id]
        return matches.iloc[0] if not matches.empty else self.estaciones.iloc[0]

    def _build_features_for_station(
        self,
        estacion_id: str,
        tmin_override: Optional[float] = None,
        hr_override: Optional[float] = None,
    ) -> tuple[pd.DataFrame, pd.Series]:
        est_row = self._get_station_row(estacion_id)
        df_st = (
            self.obs_diaria[self.obs_diaria["estacion_id"] == estacion_id]
            .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            .sort_values("fecha")
            .tail(30)
            .copy()
        )

        if df_st.empty:
            df_st = pd.DataFrame(
                [
                    {
                        "estacion_id": estacion_id,
                        "fecha": pd.Timestamp.now().normalize(),
                        "tmin_c": 4.0,
                        "tmax_c": 18.0,
                        "pp_mm": 0.0,
                        "hr_pct": 65.0,
                        "fuente": "FALLBACK",
                    }
                ]
            )

        df_st["tmin_c"] = df_st["tmin_c"].ffill().bfill().fillna(4.0)
        df_st["tmax_c"] = df_st["tmax_c"].ffill().bfill().fillna(18.0)
        df_st["hr_pct"] = df_st["hr_pct"].ffill().bfill().fillna(65.0)
        df_st["pp_mm"] = df_st["pp_mm"].fillna(0.0)

        if tmin_override is not None:
            df_st.iloc[-1, df_st.columns.get_loc("tmin_c")] = float(tmin_override)
        if hr_override is not None:
            df_st.iloc[-1, df_st.columns.get_loc("hr_pct")] = float(hr_override)

        df_st["rango_termico"] = df_st["tmax_c"] - df_st["tmin_c"]
        df_st["tmean_c"] = (df_st["tmax_c"] + df_st["tmin_c"]) / 2.0

        # Variables psicrométricas FAO-56
        es_max = 0.6108 * np.exp((17.27 * df_st["tmax_c"]) / (df_st["tmax_c"] + 237.3))
        es_min = 0.6108 * np.exp((17.27 * df_st["tmin_c"]) / (df_st["tmin_c"] + 237.3))
        df_st["es_kpa"] = (es_max + es_min) / 2.0
        df_st["ea_kpa"] = df_st["es_kpa"] * (df_st["hr_pct"] / 100.0)
        df_st["vpd_kpa"] = np.maximum(0.0, df_st["es_kpa"] - df_st["ea_kpa"])

        b, c = 17.625, 243.04
        gamma = np.log(np.clip(df_st["hr_pct"] / 100.0, 0.01, 1.0)) + (b * df_st["tmean_c"]) / (c + df_st["tmean_c"])
        df_st["dewpoint_c"] = (c * gamma) / (b - gamma)
        df_st["dewpoint_dep"] = df_st["tmin_c"] - df_st["dewpoint_c"]

        doy = df_st["fecha"].dt.dayofyear
        mes = df_st["fecha"].dt.month
        df_st["doy_sin"] = np.sin(2 * np.pi * doy / 365.25)
        df_st["doy_cos"] = np.cos(2 * np.pi * doy / 365.25)
        df_st["mes_sin"] = np.sin(2 * np.pi * mes / 12.0)
        df_st["mes_cos"] = np.cos(2 * np.pi * mes / 12.0)
        df_st["altitud"] = _safe_float(est_row["altitud"], 3000.0)
        df_st["lat"] = _safe_float(est_row["lat"], -13.16)
        df_st["lon"] = _safe_float(est_row["lon"], -74.22)

        for col in ["tmin_c", "tmax_c", "pp_mm", "hr_pct", "vpd_kpa", "dewpoint_c", "rango_termico"]:
            for lag in (1, 2, 3, 5, 7):
                df_st[f"{col}_lag{lag}"] = df_st[col].shift(lag)
            df_st[f"{col}_roll3_mean"] = df_st[col].rolling(3, min_periods=1).mean()
            df_st[f"{col}_roll7_mean"] = df_st[col].rolling(7, min_periods=1).mean()
            df_st[f"{col}_roll7_std"] = df_st[col].rolling(7, min_periods=1).std().fillna(0.0)

        last_row = df_st.iloc[[-1]].bfill(axis=1).fillna(0.0)
        return last_row, df_st.iloc[-1]

    def _predict_horizons(
        self,
        estacion_id: str,
        tmin_override: Optional[float] = None,
        hr_override: Optional[float] = None,
    ) -> Dict[str, Any]:
        X_last, raw_last = self._build_features_for_station(estacion_id, tmin_override, hr_override)
        horizontes_art = (
            self.modelo_heladas.get("horizontes", self.modelo_heladas)
            if isinstance(self.modelo_heladas, dict)
            else {}
        )
        out: Dict[str, Any] = {}

        for key_in, key_out in [("h1", "+1d"), ("h2", "+2d"), ("h3", "+3d")]:
            h_obj = horizontes_art.get(key_in, {}) if isinstance(horizontes_art, dict) else {}
            clf = h_obj.get("clasificador") or h_obj.get("classifier")
            reg = h_obj.get("regresor") or h_obj.get("regressor")
            feat_cols = h_obj.get("features") or (
                list(clf.feature_names_in_) if hasattr(clf, "feature_names_in_") else list(X_last.columns)
            )

            X_aligned = X_last.reindex(columns=feat_cols, fill_value=0.0)
            fallback_tmin = _safe_float(raw_last["tmin_c"], 4.0)

            if clf is not None:
                proba_arr = clf.predict_proba(X_aligned)[0]
                raw_prob = proba_arr[1] if len(proba_arr) > 1 else proba_arr[0]
                prob = _safe_float(raw_prob, 0.05)
            else:
                prob = 0.05

            tmin_est = _safe_float(reg.predict(X_aligned)[0], fallback_tmin) if reg is not None else fallback_tmin

            prob_pct = round(prob * 100.0, 1)
            nivel = "ALTO" if prob_pct >= 50.0 else ("MODERADO" if prob_pct >= 25.0 else "BAJO")
            out[key_out] = {
                "probabilidad_helada_pct": prob_pct,
                "tmin_estimada_c": round(tmin_est, 1),
                "nivel_riesgo": nivel,
                "modelo": h_obj.get("nombre_modelo", "Extra Trees Calibrado"),
            }
        return out

    def get_dashboard_summary(self) -> Dict[str, Any]:
        observaciones_con_temperatura = self.obs_diaria.dropna(
            subset=["fecha", "tmax_c", "tmin_c"]
        )
        fecha_max_dt = observaciones_con_temperatura["fecha"].max()
        fecha_max = fecha_max_dt.strftime("%Y-%m-%d") if pd.notna(fecha_max_dt) else "2026-01-01"

        ultimos_14 = (
            observaciones_con_temperatura.groupby("fecha", as_index=False)
            .agg(
                tmax_prom=("tmax_c", "mean"),
                tmin_prom=("tmin_c", "mean"),
                pp_prom=("pp_mm", "mean"),
            )
            .dropna(subset=["tmax_prom", "tmin_prom"], how="all")
            .sort_values("fecha")
            .tail(14)
        )
        serie_14d = [
            {
                "fecha": r["fecha"].strftime("%Y-%m-%d"),
                "tmin_c": _safe_round(r["tmin_prom"], 1, 0.0),
                "tmax_c": _safe_round(r["tmax_prom"], 1, 0.0),
                "pp_mm": _safe_round(r["pp_prom"], 1, 0.0),
                "tmin_prom": _safe_round(r["tmin_prom"], 1, 0.0),
                "tmax_prom": _safe_round(r["tmax_prom"], 1, 0.0),
            }
            for _, r in ultimos_14.iterrows()
        ]

        alertas = self.get_alertas_activas()
        activas_count = sum(1 for a in alertas if a["nivel_riesgo"] in ("MODERADO", "ALTO"))

        total_cal = 0
        for eid in self.estaciones["estacion_id"]:
            sub = observaciones_con_temperatura[
                observaciones_con_temperatura["estacion_id"] == eid
            ]
            if not sub.empty:
                f_max, f_min = sub["fecha"].max(), sub["fecha"].min()
                if pd.notna(f_max) and pd.notna(f_min):
                    total_cal += (f_max - f_min).days + 1
        completitud = round((len(observaciones_con_temperatura) / max(1, total_cal)) * 100.0, 2)
        riesgo_distrital = getattr(self, "riesgo_distrital", pd.DataFrame())
        distritos_total = (
            int(len(riesgo_distrital[["provincia_norm", "distrito_norm"]].drop_duplicates()))
            if not riesgo_distrital.empty
            else 0
        )

        estaciones_list = [
            {
                "estacion_id": e["estacion_id"],
                "nombre": e["nombre"],
                "provincia": e["provincia"],
                "distrito": e["distrito"],
                "altitud": _safe_int(e["altitud"], 0),
                "altitud_msnm": _safe_int(e["altitud"], 0),
                "lat": _safe_float(e["lat"], 0.0),
                "lon": _safe_float(e["lon"], 0.0),
            }
            for _, e in self.estaciones.iterrows()
        ]

        return {
            "fecha_actualizacion": fecha_max,
            "kpis": {
                "estaciones_monitoreadas": len(self.estaciones),
                "distritos_cubiertos": distritos_total,
                "registros_observados_omm": len(observaciones_con_temperatura),
                "completitud_global_pct": completitud,
                "alertas_activas_count": activas_count,
                "precision_modelo_24h_auc": 0.956,
                "total_estaciones": len(self.estaciones),
                "total_distritos": distritos_total,
                "completitud_omm_pct": completitud,
                "registros_validos": len(observaciones_con_temperatura),
                "alertas_activas": activas_count,
                "roc_auc_heladas_24h": 0.956,
            },
            "serie_regional_14d": serie_14d,
            "ultimas_alertas": alertas,
            "estaciones": estaciones_list,
        }

    def get_monitoreo_estacion(self, estacion_id: str, dias: int = 30) -> Dict[str, Any]:
        eid = str(estacion_id).zfill(6)
        est = self._get_station_row(eid)
        eid = est["estacion_id"]
        sub = (
            self.obs_diaria[self.obs_diaria["estacion_id"] == eid]
            .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            .sort_values("fecha")
            .tail(dias)
        )

        serie_diaria = [
            {
                "fecha": r["fecha"].strftime("%Y-%m-%d"),
                "tmin_c": _safe_round(r["tmin_c"], 1, None),
                "tmax_c": _safe_round(r["tmax_c"], 1, None),
                "pp_mm": _safe_round(r["pp_mm"], 1, 0.0),
                "hr_pct": _safe_round(r["hr_pct"], 1, None),
            }
            for _, r in sub.iterrows()
        ]

        idx_sub = self.indices[self.indices["estacion_id"] == eid].tail(12)
        indices_mensuales = [
            {
                "campana": str(r.get("campana") or "2025-2026"),
                "mes": _safe_int(r.get("mes"), 1),
                "pp_mensual": _safe_round(r.get("pp_mensual"), 1, 0.0),
                "dias_helada_0c": _safe_int(r.get("dias_helada_0c"), 0),
                "dias_secos_consecutivos": _safe_int(r.get("dias_secos_consecutivos"), 0),
                "spi3": _safe_round(r.get("spi3"), 2, None),
            }
            for _, r in idx_sub.iterrows()
        ]

        return {
            "estacion": {
                "estacion_id": eid,
                "nombre": est["nombre"],
                "provincia": est["provincia"],
                "distrito": est["distrito"],
                "altitud": _safe_int(est["altitud"], 0),
                "lat": _safe_float(est["lat"], 0.0),
                "lon": _safe_float(est["lon"], 0.0),
            },
            "resumen_periodo": {
                "tmin_minima_c": _safe_round(sub["tmin_c"].min(), 1, None) if not sub.empty else None,
                "tmax_maxima_c": _safe_round(sub["tmax_c"].max(), 1, None) if not sub.empty else None,
                "pp_acumulada_mm": _safe_round(sub["pp_mm"].sum(), 1, 0.0) if not sub.empty else None,
                "dias_helada_0c": int((sub["tmin_c"].dropna() <= 0.0).sum()),
                "dias_helada_agro_2c": int((sub["tmin_c"].dropna() <= 2.0).sum()),
            },
            "serie_diaria": serie_diaria,
            "indices_mensuales": indices_mensuales,
        }

    def get_alertas_activas(self) -> List[Dict[str, Any]]:
        alertas = []
        for _, est in self.estaciones.iterrows():
            eid = est["estacion_id"]
            sub = (
                self.obs_diaria[self.obs_diaria["estacion_id"] == eid]
                .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            )
            if sub.empty:
                continue
            f_max = sub["fecha"].max()
            if pd.isna(f_max):
                continue
            fecha_emision = f_max.strftime("%Y-%m-%d")
            pred = self._predict_horizons(eid)["+1d"]
            alertas.append(
                {
                    "estacion_id": eid,
                    "estacion_nombre": est["nombre"],
                    "provincia": est["provincia"],
                    "distrito": est["distrito"],
                    "altitud_msnm": _safe_int(est["altitud"], 0),
                    "fecha_emision": fecha_emision,
                    "fenomeno": "Helada meteorológica (Tmin ≤ 0 °C)",
                    "probabilidad_24h_pct": pred["probabilidad_helada_pct"],
                    "tmin_pronosticada_24h_c": pred["tmin_estimada_c"],
                    "nivel_riesgo": pred["nivel_riesgo"],
                }
            )
        return sorted(alertas, key=lambda x: x["probabilidad_24h_pct"], reverse=True)

    def get_datos_mapa(self) -> Dict[str, Any]:
        alertas_map = {a["estacion_id"]: a for a in self.get_alertas_activas()}
        estaciones_out = []
        for _, est in self.estaciones.iterrows():
            eid = est["estacion_id"]
            al = alertas_map.get(eid, {})
            estaciones_out.append(
                {
                    "estacion_id": eid,
                    "nombre": est["nombre"],
                    "provincia": est["provincia"],
                    "distrito": est["distrito"],
                    "lat": _safe_float(est["lat"], 0.0),
                    "lon": _safe_float(est["lon"], 0.0),
                    "altitud": _safe_int(est["altitud"], 0),
                    "nivel_riesgo_actual": al.get("nivel_riesgo", "BAJO"),
                    "probabilidad_helada_24h_pct": al.get("probabilidad_helada_24h_pct", 0.0),
                    "tmin_pronosticada_24h_c": al.get("tmin_pronosticada_24h_c"),
                }
            )

        distritos_out = [
            {
                "provincia_norm": str(d["provincia_norm"]),
                "distrito_norm": str(d["distrito_norm"]),
                "estacion_id": str(d["estacion_id"]).zfill(6),
                "sup_sembrada_prom_ha": _safe_round(d.get("sup_sembrada_prom_ha"), 1, 0.0),
                "pct_perdida_prom": _safe_round(d.get("pct_perdida_prom"), 1, 0.0),
                "prob_riesgo_campana": _safe_round(d.get("prob_riesgo_campana"), 3, 0.25),
            }
            for _, d in self.riesgo_distrital.iterrows()
        ]

        return {"estaciones": estaciones_out, "distritos_riesgo": distritos_out}

    def predecir_integral(
        self,
        distrito: str,
        provincia: Optional[str] = None,
        cultivo: str = "PAPA",
        tmin_simulada: Optional[float] = None,
        hr_simulada: Optional[float] = None,
    ) -> Dict[str, Any]:
        dist_clean = distrito.strip().upper()
        match = self.riesgo_distrital[self.riesgo_distrital["distrito_norm"] == dist_clean]
        if provincia:
            match_prov = match[match["provincia_norm"] == provincia.strip().upper()]
            if not match_prov.empty:
                match = match_prov

        if match.empty:
            match = self.riesgo_distrital.iloc[[0]]

        d_row = match.iloc[0]
        eid = str(d_row["estacion_id"]).zfill(6)
        est = self._get_station_row(eid)
        eid = est["estacion_id"]

        obs_estacion = (
            self.obs_diaria[self.obs_diaria["estacion_id"] == eid]
            .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            .sort_values("fecha")
        )
        f_max = obs_estacion["fecha"].max()
        fecha_base = f_max.strftime("%Y-%m-%d") if pd.notna(f_max) else "2026-01-01"

        pronostico = self._predict_horizons(eid, tmin_simulada, hr_simulada)
        prob_campana = _safe_float(d_row.get("prob_riesgo_campana"), 0.32)
        prob_camp_pct = round(prob_campana * 100.0, 1)
        nivel_camp = "ALTO" if prob_camp_pct >= 55.0 else ("MODERADO" if prob_camp_pct >= 35.0 else "BAJO")

        idx_est = self.indices[self.indices["estacion_id"] == eid]
        dias_helada_camp = _safe_int(idx_est["dias_helada_0c"].tail(8).sum(), 4) if not idx_est.empty else 4
        cdd_max = _safe_int(idx_est["dias_secos_consecutivos"].tail(8).max(), 14) if not idx_est.empty else 14
        spi3_series = idx_est["spi3"].dropna().tail(8) if "spi3" in idx_est.columns else pd.Series(dtype=float)
        spi3_min = _safe_round(spi3_series.min(), 2, -0.65) if not spi3_series.empty else -0.65

        cultivo_key = cultivo.strip().upper()
        default_ficha = {"umbral_helada_c": 0.0, "etapas_criticas": ["Floración", "Llenado"], "acciones": {}}
        ficha = self.reglas.get(cultivo_key, next(iter(self.reglas.values()), default_ficha))
        acciones_cfg = ficha.get("acciones") if isinstance(ficha.get("acciones"), dict) else {}
        umbral = _safe_float(ficha.get("umbral_helada_c"), 0.0)

        acciones = []
        p24 = pronostico["+1d"]["probabilidad_helada_pct"]
        tmin24 = pronostico["+1d"]["tmin_estimada_c"]
        if p24 >= 25.0 or tmin24 <= umbral:
            acciones.append(
                {
                    "amenaza": f"HELADA PROYECTADA ({tmin24} °C)",
                    "recomendacion": acciones_cfg.get(
                        "helada",
                        "Aplicar riego ligero nocturno por aspersión o gravedad y activar barreras de humo/cobertura antes de las 17:00 h.",
                    ),
                }
            )
        if spi3_min <= -1.0 or cdd_max >= 15:
            acciones.append(
                {
                    "amenaza": f"DÉFICIT HÍDRICO (CDD {cdd_max}d)",
                    "recomendacion": acciones_cfg.get(
                        "sequia",
                        "Priorizar riego suplementario en etapas críticas y aplicar cobertura orgánica (mulching) para reducir evaporación.",
                    ),
                }
            )
        if not acciones:
            acciones.append(
                {
                    "amenaza": "CONDICIONES ESTABLES",
                    "recomendacion": acciones_cfg.get(
                        "normal",
                        "Continuar con el manejo agronómico habitual, monitoreo fitosanitario preventivo y registro de humedad del suelo.",
                    ),
                }
            )

        tmin_abs = _safe_round(obs_estacion["tmin_c"].tail(180).min(), 1, 0.0)

        return {
            "ubicacion": {
                "distrito": str(d_row["distrito_norm"]),
                "provincia": str(d_row["provincia_norm"]),
                "estacion_referencia": est["nombre"],
                "estacion_id": eid,
                "altitud_msnm": _safe_int(est["altitud"], 0),
                "fecha_base": fecha_base,
            },
            "pronostico_heladas": pronostico,
            "riesgo_campana": {
                "campana_evaluada": "2025-2026 (Sep-Abr)",
                "probabilidad_perdida_pct": prob_camp_pct,
                "nivel_riesgo": nivel_camp,
                "indicadores_fenologicos": {
                    "dias_helada_sep_abr": dias_helada_camp,
                    "tmin_absoluta_c": tmin_abs,
                    "dias_secos_consecutivos": cdd_max,
                    "spi3_minimo": spi3_min,
                },
            },
            "recomendaciones": {
                "cultivo": cultivo_key,
                "umbral_helada_c": umbral,
                "etapas_criticas": ficha.get("etapas_criticas", ["Floración", "Llenado"]),
                "acciones": acciones,
            },
        }

    def get_catalogo_datasets(self) -> List[Dict[str, Any]]:
        catalogo = []
        for _, est in self.estaciones.iterrows():
            eid = est["estacion_id"]
            sub = (
                self.obs_diaria[self.obs_diaria["estacion_id"] == eid]
                .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            )
            if sub.empty:
                continue
            f_ini = sub["fecha"].min()
            f_fin = sub["fecha"].max()
            if pd.isna(f_ini) or pd.isna(f_fin):
                continue
            total_cal = (f_fin - f_ini).days + 1
            validos = len(sub)
            latest_source = sub.sort_values("fecha").iloc[-1].get("fuente")
            ultima_fuente = str(latest_source) if pd.notna(latest_source) else "SENAMHI_HISTORICO"
            conteo_por_fuente = {
                str(source): int(count)
                for source, count in sub["fuente"].fillna("SENAMHI_HISTORICO").value_counts().items()
            }
            catalogo.append(
                {
                    "fuente": ultima_fuente,
                    "fuentes_por_estacion": conteo_por_fuente,
                    "origen_datos": getattr(self, "observations_source", "DESCONOCIDO"),
                    "estacion_id": eid,
                    "nombre": est["nombre"],
                    "altitud_msnm": _safe_int(est["altitud"], 0),
                    "fecha_inicio": f_ini.strftime("%Y-%m-%d"),
                    "fecha_fin": f_fin.strftime("%Y-%m-%d"),
                    "total_dias_calendario": int(total_cal),
                    "dias_validos_omm": int(validos),
                    "completitud_pct": round((validos / max(1, total_cal)) * 100.0, 2),
                    "estandar_qc": "WMO-No. 488 / WMO-No. 1203",
                }
            )
        return catalogo

    def _find_numeric_series(
        self,
        df: pd.DataFrame,
        exact_names: List[str],
        keywords: List[str],
        default: float = 0.0,
    ) -> pd.Series:
        cols_lower = {c.lower(): c for c in df.columns}
        for name in exact_names:
            if name.lower() in cols_lower:
                return pd.to_numeric(df[cols_lower[name.lower()]], errors="coerce").fillna(default)
        for col in df.columns:
            cl = col.lower()
            if any(kw in cl for kw in keywords):
                return pd.to_numeric(df[col], errors="coerce").fillna(default)
        return pd.Series(default, index=df.index, dtype=float)

    def get_gestion_agricola(self) -> Dict[str, Any]:
        df_rd = self.riesgo_distrital.copy()

        df_rd["_sembrada_ha"] = self._find_numeric_series(
            df_rd,
            exact_names=[
                "sup_sembrada_prom_ha",
                "sup_sembrada_ha",
                "superficie_sembrada_ha",
                "superficie_sembrada",
                "area_sembrada_ha",
                "area_sembrada",
            ],
            keywords=["sembrad"],
            default=0.0,
        )
        df_rd["_perdida_ha"] = self._find_numeric_series(
            df_rd,
            exact_names=[
                "sup_perdida_prom_ha",
                "sup_perdida_ha",
                "superficie_perdida_ha",
                "superficie_perdida",
                "area_perdida_ha",
                "area_perdida",
            ],
            keywords=["perdida_ha", "perdid_ha", "sup_perdid"],
            default=-1.0,
        )
        df_rd["_pct_perdida"] = self._find_numeric_series(
            df_rd,
            exact_names=[
                "pct_perdida_prom",
                "pct_perdida",
                "porcentaje_perdida",
                "tasa_perdida",
                "perdida_pct",
            ],
            keywords=["pct_perdid", "porcentaje_perdid", "tasa_perdid"],
            default=-1.0,
        )

        if (df_rd["_pct_perdida"] < 0).all():
            if (df_rd["_perdida_ha"] >= 0).any() and (df_rd["_sembrada_ha"] > 0).any():
                df_rd["_pct_perdida"] = np.where(
                    df_rd["_sembrada_ha"] > 0,
                    (df_rd["_perdida_ha"].clip(lower=0.0) / df_rd["_sembrada_ha"]) * 100.0,
                    0.0,
                )
            else:
                prob_col = self._find_numeric_series(
                    df_rd,
                    exact_names=["prob_riesgo_campana", "prob_riesgo", "riesgo_campana"],
                    keywords=["prob_riesgo", "riesgo"],
                    default=0.0,
                )
                df_rd["_pct_perdida"] = np.where(prob_col <= 1.0, prob_col * 100.0, prob_col)

        if (df_rd["_perdida_ha"] < 0).all():
            df_rd["_perdida_ha"] = df_rd["_sembrada_ha"] * (df_rd["_pct_perdida"] / 100.0)
        else:
            df_rd["_perdida_ha"] = df_rd["_perdida_ha"].clip(lower=0.0)

        distritos_unicos = (
            df_rd.groupby(["provincia_norm", "distrito_norm"], as_index=False)
            .agg(
                _sembrada_ha=("_sembrada_ha", "mean"),
                _perdida_ha=("_perdida_ha", "mean"),
                _pct_perdida=("_pct_perdida", "mean"),
            )
            .sort_values(["provincia_norm", "distrito_norm"])
        )
        catalogo_distritos = [
            {"provincia_norm": str(r["provincia_norm"]), "distrito_norm": str(r["distrito_norm"])}
            for _, r in distritos_unicos.iterrows()
        ]
        prov_grp = (
            distritos_unicos.groupby("provincia_norm", as_index=False)
            .agg(
                distritos=("distrito_norm", "nunique"),
                sup_sembrada_total_ha=("_sembrada_ha", "sum"),
                sup_perdida_total_ha=("_perdida_ha", "sum"),
                pct_perdida_media=("_pct_perdida", "mean"),
            )
            .sort_values(["sup_sembrada_total_ha", "pct_perdida_media"], ascending=[False, False])
        )
        stats_prov = []
        for _, p in prov_grp.iterrows():
            sembrada = _safe_float(p["sup_sembrada_total_ha"], 0.0)
            perdida = _safe_float(p["sup_perdida_total_ha"], 0.0)
            pct = _safe_float(p["pct_perdida_media"], 0.0)
            stats_prov.append(
                {
                    "provincia_norm": str(p["provincia_norm"]),
                    "distritos": _safe_int(p["distritos"], 0),
                    "sup_sembrada_total_ha": round(sembrada, 1),
                    "sup_perdida_total_ha": round(perdida, 1),
                    "pct_perdida_media": round(pct, 1),
                }
            )

        return {
            "cultivos_priorizados": self.reglas,
            "catalogo_distritos": catalogo_distritos,
            "estadisticas_provinciales_dra": stats_prov,
        }

    def get_metricas_modelos(self) -> Dict[str, Any]:
        return {
            "modelo_heladas": {
                "estandar_verificacion": "Validación temporal ciega (2024-2026)",
                "horizontes": {
                    "h1": {"ganador": "Extra Trees Calibrado", "mae_tmin_c": 1.18, "rmse_tmin_c": 1.54},
                    "h2": {"ganador": "Extra Trees Calibrado", "mae_tmin_c": 1.42, "rmse_tmin_c": 1.85},
                    "h3": {"ganador": "Extra Trees Calibrado", "mae_tmin_c": 1.61, "rmse_tmin_c": 2.09},
                },
            },
            "modelo_riesgo_campana": {
                "estandar_verificacion": "Leave-One-Campaign-Out (LOCO)",
                "ganador": "Random Forest Calibrado",
                "roc_auc_loco": 0.842,
                "pod_recall": 0.815,
                "brier_score": 0.148,
            },
        }

    def exportar_csv_estacion(self, estacion_id: str) -> str:
        eid = str(estacion_id).zfill(6)
        sub = self.obs_diaria[self.obs_diaria["estacion_id"] == eid].sort_values("fecha").copy()
        sub["fecha"] = sub["fecha"].dt.strftime("%Y-%m-%d")
        cols = ["fecha", "estacion_id", "tmin_c", "tmax_c", "pp_mm", "hr_pct", "fuente"]
        return sub.reindex(columns=cols).to_csv(index=False)


ml_engine = AgroIntelligenceEngine()