from copy import deepcopy
import json
import logging
import math
import re
import threading
import unicodedata
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd
from sqlalchemy import text

from app.core.config import get_artifacts_dir
from app.services.agro_physics import (
    CROP_CONFIG,
    crop_threshold_profile,
    classify_frost_type,
    compute_i_rad,
    compute_topographic_thermal_offset,
    compute_wet_bulb_temperature,
    evaluate_phenological_risk,
)
from app.services import climatology
from app.services.open_meteo_forecast import fetch_open_meteo_conditions
from app.services.risk_scale import (
    ESTRES_HIDRICO_A_NIVEL,
    NIVELES,
    campaign_risk_level,
    cap_severity,
    frost_risk_level,
    max_level,
    scale_description,
)
from app.services.weather_ingestion import engine as db_engine

logger = logging.getLogger("agroalerta.ml_engine")
ARTIFACTS_DIR = get_artifacts_dir()
DATA_DIR = Path(__file__).resolve().parent.parent / "data"
_RESPONSE_CACHE_LOCK = threading.RLock()


_MONTHS_ES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
              "setiembre", "octubre", "noviembre", "diciembre")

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


def _normalize_admin_name(value: Any) -> str:
    decomposed = unicodedata.normalize("NFKD", str(value))
    unaccented = "".join(char for char in decomposed if not unicodedata.combining(char))
    normalized = re.sub(r"\s+", " ", unaccented.upper()).strip()
    aliases = {
        "ACOS VINCHOS": "ACOSVINCHOS",
        "ANDRES AVELINO CACERES DORREGARAY": "ANDRES AVELINO CACERES",
        "HUAYA": "HUALLA",
        "ORONCCOY": "ORONQOY",
        "SACSAMARCA": "SACCSAMARCA",
        "SAN FRANCISCO DE RAVACAYCO": "SAN FRANCISCO DE RIVACAYCO",
        "VILCAS HUAMAN": "VILCASHUAMAN",
    }
    return aliases.get(normalized, normalized)


def _vpd_kpa(tmin: Any, tmax: Any, humidity: Any) -> Optional[float]:
    tmin_value = _safe_float(tmin, default=None)
    tmax_value = _safe_float(tmax, default=None)
    humidity_value = _safe_float(humidity, default=None)
    if tmin_value is None or tmax_value is None or humidity_value is None:
        return None

    saturation_pressure = (
        0.6108 * math.exp((17.27 * tmax_value) / (tmax_value + 237.3))
        + 0.6108 * math.exp((17.27 * tmin_value) / (tmin_value + 237.3))
    ) / 2.0
    return max(0.0, saturation_pressure * (1.0 - humidity_value / 100.0))


def _dewpoint_c(tmin: Any, tmax: Any, humidity: Any) -> Optional[float]:
    tmin_value = _safe_float(tmin, default=None)
    tmax_value = _safe_float(tmax, default=None)
    humidity_value = _safe_float(humidity, default=None)
    if tmin_value is None or tmax_value is None or humidity_value is None:
        return None
    if not 0.0 < humidity_value <= 100.0:
        return None

    mean_temperature = (tmin_value + tmax_value) / 2.0
    gamma = math.log(humidity_value / 100.0) + (
        17.625 * mean_temperature / (243.04 + mean_temperature)
    )
    return 243.04 * gamma / (17.625 - gamma)


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius_km = 6371.0088
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)
    hav = (
        math.sin(delta_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2.0) ** 2
    )
    return 2.0 * radius_km * math.asin(min(1.0, math.sqrt(hav)))


def _idw_altitude_forecast(
    stations: List[Dict[str, Any]],
    latitude: Optional[float],
    longitude: Optional[float],
    altitude_m: Optional[float],
    horizon: str,
) -> tuple[Optional[float], int]:
    if latitude is None or longitude is None:
        return None, 0

    weighted_temperatures = []
    total_weight = 0.0
    for station in stations:
        forecast = station.get("pronostico", {}).get(horizon, {})
        tmin = _safe_float(forecast.get("tmin_estimada_c"), None)
        station_lat = _safe_float(station.get("lat"), None)
        station_lon = _safe_float(station.get("lon"), None)
        station_altitude = _safe_float(station.get("altitud_msnm"), None)
        if tmin is None or station_lat is None or station_lon is None:
            continue

        if altitude_m is not None and station_altitude is not None:
            tmin -= 0.0065 * (altitude_m - station_altitude)
        distance_km = _haversine_km(latitude, longitude, station_lat, station_lon)
        if distance_km < 0.01:
            return round(tmin, 1), 1
        weight = 1.0 / (distance_km**2)
        weighted_temperatures.append((tmin, weight))
        total_weight += weight

    if not weighted_temperatures or total_weight <= 0.0:
        return None, 0
    interpolated = sum(value * weight for value, weight in weighted_temperatures) / total_weight
    return round(interpolated, 1), len(weighted_temperatures)


def _topographic_anomaly(
    tpi_2500_m: Any,
    cad_index: Any,
    weather: Dict[str, Any],
    tpi_ref_m: Any,
    cad_ref: Any,
) -> Optional[float]:
    tpi = _safe_float(tpi_2500_m, None)
    cad = _safe_float(cad_index, None)
    tpi_reference = _safe_float(tpi_ref_m, None)
    cad_reference = _safe_float(cad_ref, None)
    cloud_cover = _safe_float(weather.get("cloud_cover_pct"), None)
    wind_speed = _safe_float(weather.get("wind_speed_ms"), None)
    if any(value is None for value in (tpi, cad, tpi_reference, cad_reference, cloud_cover, wind_speed)):
        return None
    return _safe_round(
        compute_topographic_thermal_offset(
            tpi,
            cad,
            cloud_cover,
            wind_speed,
            tpi_ref_m=tpi_reference,
            cad_ref=cad_reference,
        ),
        2,
        None,
    )


def _current_campaign_label(today: Optional[date] = None) -> str:
    """Campaña agrícola vigente (Sep-Abr) calculada desde la fecha, no escrita a mano."""
    today = today or datetime.now().date()
    start = today.year if today.month >= 9 else today.year - 1
    return f"Campaña {start}-{start + 1} · Sep-Abr"


def _radiative_frost_risk(
    amplitude: Optional[float],
    humidity: Optional[float],
    precipitation: Optional[float],
) -> tuple[str, str]:
    signals = (
        amplitude is not None and amplitude >= 15.0,
        humidity is not None and humidity <= 60.0,
        precipitation is not None and precipitation < 1.0,
    )
    if all(signals):
        return (
            "ALTO",
            "La amplitud térmica alta, la humedad baja y la precipitación escasa favorecen "
            "el enfriamiento nocturno y una posible inversión térmica en fondos de valle.",
        )
    if sum(signals) >= 2:
        return (
            "MODERADO",
            "Se observan señales parciales de enfriamiento radiativo; vigilar los fondos de "
            "valle, donde puede formarse una inversión térmica.",
        )
    missing = (
        amplitude is None or humidity is None or precipitation is None
    )
    detail = (
        "Hay datos incompletos; este nivel no descarta heladas locales."
        if missing
        else "No coinciden suficientes condiciones de enfriamiento radiativo."
    )
    return "BAJO", detail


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

        hybrid_path = ARTIFACTS_DIR / "modelo_hybrid_mos_regional_v2.joblib"
        if hybrid_path.exists():
            self.modelo_heladas = joblib.load(hybrid_path)
            self.modelo_version = str(
                self.modelo_heladas.get("modelo_version", "Hybrid-MOS-Regional-v2")
            )
            self.has_conformal_intervals = True
            logger.info("Motor predictivo cargado: %s (%s)", self.modelo_version, hybrid_path.name)
        else:
            self.modelo_heladas = joblib.load(ARTIFACTS_DIR / "modelo_heladas_calibrado_1_3d.joblib")
            self.modelo_version = "Legacy-ExtraTrees-Calibrado-1.3d"
            self.has_conformal_intervals = False
            logger.info("Motor predictivo legado cargado: %s", self.modelo_version)
        self.modelo_campana = joblib.load(ARTIFACTS_DIR / "modelo_riesgo_campana.joblib")
        self._score_campaign_risk()

        self.observations_source = "DESCONOCIDO"
        self.obs_diaria = self._load_observations_df()
        self.topografia = self._load_topography()
        self._nwp_forecast_cache: Dict[str, Any] = {}
        self._nwp_diagnostic: Optional[str] = None
        self._nwp_cache_expires_at = 0.0

    def _dra_period(self) -> Dict[str, Any]:
        """Periodo y cobertura reales del registro DRA (para no presentarlo como dato actual)."""
        risk = getattr(self, "riesgo_distrital", pd.DataFrame())
        if risk.empty or "campana" not in risk.columns:
            return {"disponible": False}
        campaigns = sorted(risk["campana"].astype(str).unique())
        last = campaigns[-1]
        return {
            "disponible": True,
            "primera_campana": campaigns[0],
            "ultima_campana": last,
            "campanas": len(campaigns),
            "distritos_ultima_campana": int(
                risk.loc[risk["campana"].astype(str) == last, "distrito_norm"].nunique()
            ),
            "fuente": "Dirección Regional Agraria de Ayacucho (DRA)",
            "nota": "Superficie total del distrito (sin desglose por cultivo); no corresponde a la campaña vigente.",
        }

    def get_forecast_locations(self) -> List[Dict[str, Any]]:
        """Catálogo de ubicaciones para el pronóstico a 15 días: 116 distritos (DEM) + 5 estaciones."""
        provinces: Dict[str, str] = {}
        centroids_path = ARTIFACTS_DIR / "ayacucho_distrito_centroids.json"
        if centroids_path.exists():
            with centroids_path.open("r", encoding="utf-8") as file:
                for centroid in json.load(file):
                    ubigeo = str(centroid.get("ubigeo") or "")
                    if len(ubigeo) == 6:
                        provinces[ubigeo[:4]] = str(centroid.get("provincia_norm") or "")
        locations: List[Dict[str, Any]] = []
        topography = getattr(self, "topografia", pd.DataFrame())
        if not topography.empty:
            for _, row in topography[topography["tipo_entidad"] == "DISTRITO"].iterrows():
                ubigeo = str(row.get("ubigeo") or "").zfill(6)
                locations.append(
                    {
                        "tipo": "DISTRITO",
                        "id": ubigeo,
                        "nombre": str(row.get("nombre") or ""),
                        "provincia": provinces.get(ubigeo[:4], ""),
                        "lat": _safe_float(row.get("lat"), None),
                        "lon": _safe_float(row.get("lon"), None),
                        "altitudes_m": {
                            "mediana": _safe_round(row.get("altitud_dem_m"), 0, None),
                            "fondo_valle": _safe_round(row.get("altitud_valle_p10_m"), 0, None),
                            "ladera_media": _safe_round(row.get("altitud_ladera_p85_m"), 0, None),
                        },
                        # Descriptores de cada escenario para el diferencial de aire frío (mismos que /mapa).
                        "topografia": {
                            "mediana": {"tpi": _safe_float(row.get("tpi_2500_m"), 0.0), "cad": _safe_float(row.get("cad_index"), 0.0)},
                            "fondo_valle": {"tpi": _safe_float(row.get("tpi_valle_p10_m"), 0.0), "cad": _safe_float(row.get("cad_valle_p90"), 0.0)},
                            "ladera_media": {"tpi": max(_safe_float(row.get("tpi_2500_m"), 0.0) or 0.0, 0.0), "cad": _safe_float(row.get("cad_index"), 0.0)},
                        },
                    }
                )
        for _, station in self.estaciones.iterrows():
            altitude = _safe_float(station.get("altitud"), None)
            locations.append(
                {
                    "tipo": "ESTACION",
                    "id": str(station["estacion_id"]).zfill(6),
                    "nombre": f"Estación {station['nombre']}",
                    "provincia": str(station.get("provincia") or ""),
                    "lat": _safe_float(station.get("lat"), None),
                    "lon": _safe_float(station.get("lon"), None),
                    "altitudes_m": {"mediana": altitude, "fondo_valle": None, "ladera_media": None},
                    "topografia": None,
                }
            )
        return sorted(locations, key=lambda item: (item["tipo"] != "ESTACION", item["provincia"], item["nombre"]))

    def _score_campaign_risk(self) -> None:
        """Aplica el modelo de riesgo de campaña (Random Forest) a cada distrito-campaña DRA.

        Antes la columna `prob_riesgo_campana` no existía y se mostraba un valor por defecto.
        """
        risk = getattr(self, "riesgo_distrital", pd.DataFrame())
        artifact = getattr(self, "modelo_campana", None)
        if risk.empty or not isinstance(artifact, dict) or "modelo" not in artifact:
            return
        features = artifact.get("features", [])
        if not features or not set(features).issubset(risk.columns):
            logger.warning("El modelo de campaña no puede evaluarse: faltan variables en el parquet DRA.")
            return
        try:
            risk["prob_riesgo_campana"] = artifact["modelo"].predict_proba(risk[features])[:, 1]
        except Exception:
            logger.exception("No se pudo aplicar el modelo de riesgo de campaña")

    def _load_topography(self) -> pd.DataFrame:
        path = DATA_DIR / "ayacucho_topography_30m.parquet"
        if not path.exists():
            logger.warning(
                "No está disponible el DEM topográfico %s; los ajustes TPI/CAD quedarán no disponibles.",
                path,
            )
            return pd.DataFrame()

        topography = pd.read_parquet(path)
        required = {"tipo_entidad", "estacion_id", "ubigeo", "tpi_500_m", "tpi_2500_m", "cad_index"}
        missing = sorted(required - set(topography.columns))
        if missing:
            raise ValueError(f"El parquet topográfico no contiene columnas requeridas: {missing}")

        topography = topography.copy()
        topography["estacion_id"] = topography["estacion_id"].astype("string").str.zfill(6)
        topography["ubigeo"] = topography["ubigeo"].astype("string").str.zfill(6)
        return topography

    def _topography_for_station(self, estacion_id: str) -> Dict[str, Any]:
        topography = getattr(self, "topografia", pd.DataFrame())
        if topography.empty:
            return {}
        rows = topography[
            (topography["tipo_entidad"] == "ESTACION")
            & (topography["estacion_id"] == str(estacion_id).zfill(6))
        ]
        return rows.iloc[0].to_dict() if not rows.empty else {}

    def _topography_for_district(self, ubigeo: Any) -> Dict[str, Any]:
        topography = getattr(self, "topografia", pd.DataFrame())
        if topography.empty or ubigeo is None or pd.isna(ubigeo):
            return {}
        rows = topography[
            (topography["tipo_entidad"] == "DISTRITO")
            & (topography["ubigeo"] == str(ubigeo).zfill(6))
        ]
        return rows.iloc[0].to_dict() if not rows.empty else {}

    def _get_nwp_forecasts(self) -> tuple[Dict[str, Any], Optional[str]]:
        now = time.monotonic()
        if now < getattr(self, "_nwp_cache_expires_at", 0.0):
            return (
                getattr(self, "_nwp_forecast_cache", {}),
                getattr(self, "_nwp_diagnostic", None),
            )

        forecasts, diagnostic = fetch_open_meteo_conditions(self.estaciones)
        self._nwp_forecast_cache = forecasts
        self._nwp_diagnostic = diagnostic
        self._nwp_cache_expires_at = now + (3600.0 if diagnostic is None else 300.0)
        return forecasts, diagnostic

    def _forecast_physics(
        self,
        tmin: Any,
        weather: Dict[str, Any],
        altitude_m: Any,
        observations: pd.DataFrame,
        cultivo: Optional[str],
        fecha_siembra: Optional[date],
        tpi_2500_m: Any,
        cad_index: Any,
        tpi_ref_m: Any,
        cad_ref: Any,
    ) -> Dict[str, Any]:
        tmin_value = _safe_float(tmin, None)
        humidity = _safe_float(weather.get("humidity_pct"), None)
        humidity_source = "OPEN_METEO_FORECAST" if humidity is not None else None
        if (
            humidity is None
            and observations is not None
            and not observations.empty
            and "hr_pct" in observations.columns
        ):
            # Respaldo: HR media de las 3 últimas observaciones válidas de la estación.
            recent_hr = pd.to_numeric(observations["hr_pct"], errors="coerce").dropna().tail(3)
            if not recent_hr.empty:
                humidity = float(np.clip(recent_hr.mean(), 1.0, 100.0))
                humidity_source = "OBSERVACION_RECIENTE"
        altitude = _safe_float(altitude_m, None)
        wet_bulb = None
        frost_type = None
        phenology = None
        anomaly = None

        if tmin_value is not None and humidity is not None and altitude is not None:
            wet_bulb = _safe_float(
                compute_wet_bulb_temperature(tmin_value, humidity, altitude),
                None,
            )
        if tmin_value is not None and wet_bulb is not None and humidity is not None:
            frost_type = classify_frost_type(tmin_value, wet_bulb, humidity)
            if cultivo is not None:
                phenology = evaluate_phenological_risk(
                    obs_df=observations,
                    cultivo=cultivo,
                    fecha_siembra=fecha_siembra,
                    tmin_pronosticada=tmin_value,
                    tw_pronosticada=wet_bulb,
                    rh_pronosticada=humidity,
                )
        anomaly = _topographic_anomaly(
            tpi_2500_m,
            cad_index,
            weather,
            tpi_ref_m,
            cad_ref,
        )

        return {
            "temp_bulbo_humedo_c": _safe_round(wet_bulb, 2, None),
            "tipo_helada": frost_type,
            "anomalia_topografica_cad_c": _safe_round(anomaly, 2, None),
            "fenologia": phenology,
            "fuente_humedad_tw": humidity_source if wet_bulb is not None else None,
        }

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
        observations = self._load_observations_df()
        with _RESPONSE_CACHE_LOCK:
            self.obs_diaria = observations
            cache = getattr(self, "_response_cache", None)
            if cache is not None:
                cache.clear()

    def _cached_response(self, key: str, builder: Any) -> Dict[str, Any]:
        with _RESPONSE_CACHE_LOCK:
            cache = getattr(self, "_response_cache", None)
            if cache is None:
                cache = {}
                self._response_cache = cache
            if key not in cache:
                cache[key] = builder()
            return deepcopy(cache[key])

    def _get_station_row(self, estacion_id: str) -> pd.Series:
        matches = self.estaciones[self.estaciones["estacion_id"] == estacion_id]
        return matches.iloc[0] if not matches.empty else self.estaciones.iloc[0]

    def _build_features_for_station(
        self,
        estacion_id: str,
        tmin_override: Optional[float] = None,
        hr_override: Optional[float] = None,
    ) -> tuple[pd.DataFrame, pd.Series]:
        estacion_id = str(estacion_id).zfill(6)
        est_row = self._get_station_row(estacion_id)

        df_st = (
            self.obs_diaria[self.obs_diaria["estacion_id"] == estacion_id]
            .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            .sort_values("fecha")
            .tail(30)
            .copy()
        )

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

        doy = df_st["fecha"].dt.day_of_year
        mes = df_st["fecha"].dt.month
        df_st["doy_sin"] = np.sin(2 * np.pi * doy / 365.25)
        df_st["doy_cos"] = np.cos(2 * np.pi * doy / 365.25)
        df_st["mes_sin"] = np.sin(2 * np.pi * mes / 12.0)
        df_st["mes_cos"] = np.cos(2 * np.pi * mes / 12.0)
        df_st["altitud"] = _safe_float(est_row["altitud"], 3000.0)
        df_st["lat"] = _safe_float(est_row["lat"], -13.16)
        df_st["lon"] = _safe_float(est_row["lon"], -74.22)

        station_topo = self._topography_for_station(estacion_id)
        df_st["tpi_500_m"] = _safe_float(station_topo.get("tpi_500_m"), 0.0)
        df_st["tpi_2500_m"] = _safe_float(station_topo.get("tpi_2500_m"), 0.0)
        df_st["cad_index"] = _safe_float(station_topo.get("cad_index"), 0.0)

        hr_safe = df_st["hr_pct"].fillna(62.0)
        df_st["tw_c"] = compute_wet_bulb_temperature(
            df_st["tmin_c"].to_numpy(),
            hr_safe.to_numpy(),
            df_st["altitud"].to_numpy(),
        )

        # Inversión térmica interandina regional: promedio puna (000665, 000666) - valle (000664)
        all_obs = getattr(self, "obs_diaria", pd.DataFrame())
        if not all_obs.empty and {"estacion_id", "fecha", "tmin_c"}.issubset(all_obs.columns):
            puna = (
                all_obs[all_obs["estacion_id"].isin(["000665", "000666"])]
                .groupby("fecha")["tmin_c"]
                .mean()
            )
            valle = all_obs[all_obs["estacion_id"] == "000664"].set_index("fecha")["tmin_c"]
            inv_map = (puna - valle).dropna().to_dict()
            df_st["delta_t_puna_valle"] = df_st["fecha"].map(inv_map)
        else:
            df_st["delta_t_puna_valle"] = np.nan

        for col in ["tmin_c", "tmax_c", "pp_mm", "hr_pct", "vpd_kpa", "dewpoint_c", "rango_termico"]:
            for lag in (1, 2, 3, 5, 7):
                df_st[f"{col}_lag{lag}"] = df_st[col].shift(lag)
            df_st[f"{col}_roll3_mean"] = df_st[col].rolling(3, min_periods=1).mean()
            df_st[f"{col}_roll7_mean"] = df_st[col].rolling(7, min_periods=1).mean()
            df_st[f"{col}_roll7_std"] = df_st[col].rolling(7, min_periods=1).std().fillna(0.0)

        df_st["dtr_c"] = df_st["rango_termico"]
        df_st["dtr_c_roll3_mean"] = df_st["dtr_c"].rolling(3, min_periods=1).mean()
        df_st["punto_rocio_c"] = df_st["dewpoint_c"]
        df_st["margen_rocio_tmin"] = df_st["tmin_c"] - df_st["punto_rocio_c"]
        df_st["delta_tmin_1d"] = df_st["tmin_c"].diff()
        df_st["delta_rocio_1d"] = df_st["punto_rocio_c"].diff()
        df_st["tmin_min_3d"] = df_st["tmin_c"].rolling(3, min_periods=1).min()
        df_st["pp_acum_5d"] = df_st["pp_mm"].rolling(5, min_periods=1).sum()
        df_st["api_suelo"] = sum(
            df_st["pp_mm"].shift(lag).fillna(0.0) * (0.85**lag)
            for lag in range(7)
        )
        df_st["sin_doy"] = df_st["doy_sin"]
        df_st["cos_doy"] = df_st["doy_cos"]
        df_st["tmin_lag1"] = df_st["tmin_c"].shift(1)
        df_st["tmin_lag2"] = df_st["tmin_c"].shift(2)
        df_st["tmin_lag3"] = df_st["tmin_c"].shift(3)
        df_st["tmax_lag1"] = df_st["tmax_c"].shift(1)
        df_st["tmax_lag2"] = df_st["tmax_c"].shift(2)
        df_st["rocio_lag1"] = df_st["punto_rocio_c"].shift(1)
        df_st["rocio_lag2"] = df_st["punto_rocio_c"].shift(2)
        df_st["hr_lag1"] = df_st["hr_pct"].shift(1)
        df_st["dtr_lag1"] = df_st["dtr_c"].shift(1)
        model_artifact = getattr(self, "modelo_heladas", {})
        model_features = model_artifact.get("features", []) if isinstance(model_artifact, dict) else []
        for column in model_features:
            if column.startswith("est_"):
                df_st[column] = float(column == f"est_{estacion_id}")

        last_row = df_st.ffill().iloc[[-1]].fillna(0.0)
        return last_row, df_st.iloc[-1]

    def _conformal_frost_prob(
        self,
        tmin_est: float,
        residuals_cal: Any,
        q10: Optional[float],
        q90: Optional[float],
        threshold_c: float = 0.0,
    ) -> float:
        if residuals_cal is not None and len(residuals_cal) > 0:
            arr = np.asarray(residuals_cal, dtype=np.float64)
            z = (threshold_c - tmin_est - arr) / 0.35
            prob = float(np.mean(1.0 / (1.0 + np.exp(-1.702 * np.clip(z, -12.0, 12.0)))))
            return float(np.clip(prob, 0.005, 0.995))
        sigma = max(0.8, ((q90 - q10) / 2.563) if (q10 is not None and q90 is not None) else 1.2)
        z_val = (threshold_c - tmin_est) / sigma
        return float(np.clip(1.0 / (1.0 + math.exp(-1.702 * max(-12.0, min(12.0, z_val)))), 0.005, 0.995))

    def _predict_horizons(
        self,
        estacion_id: str,
        tmin_override: Optional[float] = None,
        hr_override: Optional[float] = None,
        station_nwp: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        X_last, raw_last = self._build_features_for_station(estacion_id, tmin_override, hr_override)
        horizontes_art = (
            self.modelo_heladas.get("horizontes", self.modelo_heladas)
            if isinstance(self.modelo_heladas, dict)
            else {}
        )
        model_features = (
            self.modelo_heladas.get("features", [])
            if isinstance(self.modelo_heladas, dict)
            else []
        )
        is_hybrid = getattr(self, "has_conformal_intervals", False)
        if station_nwp is None and is_hybrid:
            nwp_all, _ = self._get_nwp_forecasts()
            station_nwp = nwp_all.get(str(estacion_id).zfill(6), {})

        out: Dict[str, Any] = {}
        obs_tmin = _safe_float(raw_last["tmin_c"], None)
        altitud = _safe_float(X_last["altitud"].iloc[0], 3000.0) if "altitud" in X_last.columns else 3000.0

        for key_in, key_out in [("h1", "+1d"), ("h2", "+2d"), ("h3", "+3d")]:
            h_obj = horizontes_art.get(key_in, {}) if isinstance(horizontes_art, dict) else {}
            clf = next(
                (
                    h_obj.get(name)
                    for name in ("clasificador_calibrado", "clasificador", "classifier")
                    if h_obj.get(name) is not None
                ),
                None,
            )
            reg = next(
                (
                    h_obj.get(name)
                    for name in ("regresor_tmin", "regresor", "regressor")
                    if h_obj.get(name) is not None
                ),
                None,
            )
            feat_cols = h_obj.get("features") or model_features
            if not feat_cols:
                feat_cols = (
                    list(clf.feature_names_in_)
                    if clf is not None and hasattr(clf, "feature_names_in_")
                    else list(X_last.columns)
                )

            X_h = X_last.copy()
            if is_hybrid:
                weather = (station_nwp or {}).get(key_out, {}) if tmin_override is None else {}
                nwp_tmin = _safe_float(weather.get("nwp_tmin_c"), None)
                nwp_hr = _safe_float(weather.get("humidity_pct"), None)
                nwp_cloud = _safe_float(weather.get("cloud_cover_pct"), None)
                nwp_wind = _safe_float(weather.get("wind_speed_ms"), None)
                X_h["nwp_tmin_c"] = nwp_tmin if nwp_tmin is not None else np.nan
                X_h["nwp_humidity_pct"] = nwp_hr if nwp_hr is not None else np.nan
                X_h["nwp_cloud_cover_pct"] = nwp_cloud if nwp_cloud is not None else np.nan
                X_h["nwp_wind_speed_ms"] = nwp_wind if nwp_wind is not None else np.nan
                X_h["nwp_i_rad"] = (
                    float(compute_i_rad(nwp_cloud, nwp_wind))
                    if nwp_cloud is not None and nwp_wind is not None
                    else np.nan
                )
                X_h["nwp_tw_c"] = (
                    float(compute_wet_bulb_temperature(nwp_tmin, nwp_hr, altitud))
                    if nwp_tmin is not None and nwp_hr is not None
                    else np.nan
                )
                X_h["nwp_tmin_minus_obs"] = (
                    (nwp_tmin - obs_tmin) if (nwp_tmin is not None and obs_tmin is not None) else np.nan
                )

            X_aligned = X_h.reindex(columns=feat_cols, fill_value=np.nan if is_hybrid else 0.0)
            # Sin regresor o sin predicción válida solo se acepta la última observación real.
            tmin_est = _safe_float(reg.predict(X_aligned)[0], obs_tmin) if reg is not None else obs_tmin
            if tmin_est is None:
                raise RuntimeError(f"El modelo de heladas no produjo una Tmin válida para {estacion_id}")

            q10 = _safe_float(h_obj.get("q10_residual"), None)
            q90 = _safe_float(h_obj.get("q90_residual"), None)
            tmin_p10 = round(tmin_est + q10, 1) if q10 is not None else None
            tmin_p90 = round(tmin_est + q90, 1) if q90 is not None else None

            if clf is not None:
                proba_arr = clf.predict_proba(X_aligned)[0]
                raw_prob = proba_arr[1] if len(proba_arr) > 1 else proba_arr[0]
                prob = _safe_float(raw_prob, None)
                if prob is None and is_hybrid:
                    prob = self._conformal_frost_prob(tmin_est, h_obj.get("residuals_cal"), q10, q90, threshold_c=0.0)
            elif is_hybrid:
                prob = self._conformal_frost_prob(
                    tmin_est,
                    h_obj.get("residuals_cal"),
                    q10,
                    q90,
                    threshold_c=0.0,
                )
            else:
                prob = None
            if prob is None:
                raise RuntimeError(f"El modelo de heladas no produjo una probabilidad para {estacion_id}")

            prob_pct = round(prob * 100.0, 1)
            nivel = frost_risk_level(prob_pct, tmin_est)
            out[key_out] = {
                "probabilidad_helada_pct": prob_pct,
                "tmin_estimada_c": round(tmin_est, 1),
                "tmin_p10_c": tmin_p10,
                "tmin_p90_c": tmin_p90,
                "nivel_riesgo": nivel,
                "modelo": h_obj.get("nombre_modelo", getattr(self, "modelo_version", "Hybrid-MOS-Regional-v2")),
            }
        return out

    def get_dashboard_summary(self) -> Dict[str, Any]:
        return self._cached_response("dashboard", self._build_dashboard_summary)

    def _build_dashboard_summary(self) -> Dict[str, Any]:
        observaciones_con_temperatura = self.obs_diaria.dropna(
            subset=["fecha", "tmax_c", "tmin_c"]
        ).copy()
        observaciones_con_temperatura["fecha"] = pd.to_datetime(
            observaciones_con_temperatura["fecha"], errors="coerce"
        )
        observaciones_con_temperatura = observaciones_con_temperatura.dropna(subset=["fecha"])
        fecha_max_dt = observaciones_con_temperatura["fecha"].max()
        fecha_max = fecha_max_dt.strftime("%Y-%m-%d") if pd.notna(fecha_max_dt) else None

        ultimos_14 = (
            observaciones_con_temperatura.groupby("fecha", as_index=False)
            .agg(
                tmax_prom=("tmax_c", "mean"),
                tmin_prom=("tmin_c", "mean"),
                pp_prom=("pp_mm", "mean"),
            )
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
        activas_count = sum(1 for a in alertas if a["nivel_riesgo"] != "BAJO")

        total_cal = 0
        for eid in self.estaciones["estacion_id"]:
            sub = observaciones_con_temperatura[
                observaciones_con_temperatura["estacion_id"] == eid
            ]
            if not sub.empty:
                f_max, f_min = sub["fecha"].max(), sub["fecha"].min()
                if pd.notna(f_max) and pd.notna(f_min):
                    total_cal += (f_max - f_min).days + 1
        completitud = round(
            (len(observaciones_con_temperatura) / max(1, total_cal)) * 100.0, 2
        )
        riesgo_distrital = getattr(self, "riesgo_distrital", pd.DataFrame())
        if not riesgo_distrital.empty and {
            "provincia_norm",
            "distrito_norm",
        }.issubset(riesgo_distrital.columns):
            distritos_total = int(
                riesgo_distrital[["provincia_norm", "distrito_norm"]]
                .drop_duplicates()
                .shape[0]
            )
        else:
            topography = getattr(self, "topografia", pd.DataFrame())
            distritos_total = (
                int((topography["tipo_entidad"] == "DISTRITO").sum()) if not topography.empty else 0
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
                "precision_modelo_24h_auc": self._frost_model_auc_24h(),
                "total_estaciones": len(self.estaciones),
                "total_distritos": distritos_total,
                "completitud_omm_pct": completitud,
                "registros_validos": len(observaciones_con_temperatura),
                "alertas_activas": activas_count,
                "roc_auc_heladas_24h": self._frost_model_auc_24h(),
            },
            "serie_regional_14d": serie_14d,
            "ultimas_alertas": alertas,
            "estaciones": estaciones_list,
        }

    def _frost_model_auc_24h(self) -> Optional[float]:
        """ROC-AUC +24 h registrado en el artefacto del modelo de heladas (no un valor fijo)."""
        artifact = getattr(self, "modelo_heladas", {})
        horizons = artifact.get("horizontes", {}) if isinstance(artifact, dict) else {}
        return _safe_round((horizons.get("h1") or {}).get("roc_auc_helada"), 3, None)

    def _campaign_model_metrics(self) -> Dict[str, Any]:
        """Métricas LOCO reales generadas por scripts/evaluate_campaign_model.py."""
        path = ARTIFACTS_DIR / "metricas_modelo_campana.json"
        if not path.exists():
            return {
                "estandar_verificacion": "Leave-One-Campaign-Out (LOCO)",
                "ganador": "Random Forest",
                "roc_auc_loco": None,
                "pod_recall": None,
                "brier_score": None,
                "disponible": False,
            }
        with path.open("r", encoding="utf-8") as file:
            metrics = json.load(file)
        return {
            "estandar_verificacion": metrics.get("estandar_verificacion", "Leave-One-Campaign-Out (LOCO)"),
            "ganador": metrics.get("modelo", "Random Forest"),
            "roc_auc_loco": metrics.get("roc_auc_loco"),
            "pod_recall": metrics.get("pod_recall"),
            "brier_score": metrics.get("brier_score"),
            "tasa_base_siniestro": metrics.get("tasa_base_siniestro"),
            "campanas_evaluadas": metrics.get("campanas_evaluadas", []),
            "generado_utc": metrics.get("generado_utc"),
            "disponible": True,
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
        nwp_by_station: Dict[str, Any] = {}
        try:
            nwp_by_station, _ = self._get_nwp_forecasts()
        except Exception:
            nwp_by_station = {}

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
            prob = _safe_float(pred.get("probabilidad_helada_pct"), 0.0) or 0.0
            tmin_est = _safe_float(pred.get("tmin_estimada_c"), None)
            weather = nwp_by_station.get(eid, {}).get("+1d", {})
            hr_nwp = _safe_float(weather.get("humidity_pct"), None)
            alt = _safe_float(est.get("altitud"), 3000.0)
            tw_c = (
                _safe_float(compute_wet_bulb_temperature(tmin_est, hr_nwp, alt), None)
                if tmin_est is not None and hr_nwp is not None and alt is not None
                else None
            )
            tipo_helada = (
                classify_frost_type(tmin_est, tw_c, hr_nwp)
                if tmin_est is not None and tw_c is not None and hr_nwp is not None
                else None
            )
            nivel_alerta = frost_risk_level(prob, tmin_est)
            cap_sev = cap_severity(nivel_alerta)
            cap_urg = "Immediate" if prob >= 25.0 or (tmin_est is not None and tmin_est <= 0.0) else "Expected"
            cap_cert = "Likely" if prob >= 50.0 else ("Possible" if prob >= 25.0 else "Unlikely")

            alertas.append(
                {
                    "estacion_id": eid,
                    "estacion_nombre": est["nombre"],
                    "provincia": est["provincia"],
                    "distrito": est["distrito"],
                    "altitud_msnm": _safe_int(est["altitud"], 0),
                    "fecha_emision": fecha_emision,
                    "fenomeno": (
                        "Helada negra radiativa (alta letalidad foliar)"
                        if tipo_helada == "HELADA_NEGRA"
                        else "Helada meteorológica (Tmin ≤ 0 °C)"
                    ),
                    "probabilidad_24h_pct": pred["probabilidad_helada_pct"],
                    "tmin_pronosticada_24h_c": pred["tmin_estimada_c"],
                    "tmin_p10_c": _safe_round(pred.get("tmin_p10_c"), 1, None),
                    "tmin_p90_c": _safe_round(pred.get("tmin_p90_c"), 1, None),
                    "temp_bulbo_humedo_c": _safe_round(tw_c, 2, None),
                    "tipo_helada": tipo_helada,
                    "nivel_riesgo": nivel_alerta,
                    "cap_severidad": cap_sev,
                    "cap_urgencia": cap_urg,
                    "cap_certeza": cap_cert,
                }
            )
        return sorted(alertas, key=lambda x: x["probabilidad_24h_pct"], reverse=True)

    def get_alertas_cap(self) -> Dict[str, Any]:
        """Genera un paquete interoperable OASIS CAP v1.2 (JSON) para las alertas activas."""
        alertas = self.get_alertas_activas()
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        return {
            "xmlns": "urn:oasis:names:tc:emergency:cap:1.2",
            "identifier": f"AGROALERTA-AYACUCHO-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}",
            "sender": "agroalerta@ayacucho.gob.pe",
            "sent": now_iso,
            "status": "Actual",
            "msgType": "Alert",
            "scope": "Public",
            "info": [
                {
                    "language": "es-PE",
                    "category": "Met",
                    "event": al["fenomeno"],
                    "responseType": "Prepare" if al["nivel_riesgo"] != "BAJO" else "Monitor",
                    "urgency": al["cap_urgencia"],
                    "severity": al["cap_severidad"],
                    "certainty": al["cap_certeza"],
                    "effective": now_iso,
                    "headline": (
                        f"{al['nivel_riesgo']}: {al['fenomeno']} en {al['estacion_nombre']} "
                        f"(Tmin {al['tmin_pronosticada_24h_c']} °C, Prob {al['probabilidad_24h_pct']}%)"
                    ),
                    "description": (
                        f"Estación {al['estacion_nombre']} ({al['estacion_id']}, {al['altitud_msnm']} m s. n. m.). "
                        f"Pronóstico +24h: Tmin estimada {al['tmin_pronosticada_24h_c']} °C "
                        f"(banda conformal P10-P90: {al.get('tmin_p10_c')} a {al.get('tmin_p90_c')} °C). "
                        f"Bulbo húmedo Tw: {al.get('temp_bulbo_humedo_c')} °C ({al.get('tipo_helada') or 'N/D'})."
                    ),
                    "area": {
                        "areaDesc": f"{al['distrito']}, {al['provincia']}, Ayacucho, Perú",
                        "altitude": al["altitud_msnm"],
                    },
                }
                for al in alertas
            ],
        }

    def exportar_cap_v12_xml(self) -> str:
        """Serializa las alertas activas en formato XML conforme al estándar OASIS CAP v1.2."""
        from xml.sax.saxutils import escape

        cap = self.get_alertas_cap()
        lines = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            f'<alert xmlns="{cap["xmlns"]}">',
            f'  <identifier>{escape(cap["identifier"])}</identifier>',
            f'  <sender>{escape(cap["sender"])}</sender>',
            f'  <sent>{escape(cap["sent"])}</sent>',
            f'  <status>{escape(cap["status"])}</status>',
            f'  <msgType>{escape(cap["msgType"])}</msgType>',
            f'  <scope>{escape(cap["scope"])}</scope>',
        ]
        for info in cap["info"]:
            lines.extend(
                [
                    "  <info>",
                    f'    <language>{escape(info["language"])}</language>',
                    f'    <category>{escape(info["category"])}</category>',
                    f'    <event>{escape(info["event"])}</event>',
                    f'    <responseType>{escape(info["responseType"])}</responseType>',
                    f'    <urgency>{escape(info["urgency"])}</urgency>',
                    f'    <severity>{escape(info["severity"])}</severity>',
                    f'    <certainty>{escape(info["certainty"])}</certainty>',
                    f'    <effective>{escape(info["effective"])}</effective>',
                    f'    <headline>{escape(info["headline"])}</headline>',
                    f'    <description>{escape(info["description"])}</description>',
                    "    <area>",
                    f'      <areaDesc>{escape(info["area"]["areaDesc"])}</areaDesc>',
                    f'      <altitude>{info["area"]["altitude"]}</altitude>',
                    "    </area>",
                    "  </info>",
                ]
            )
        lines.append("</alert>")
        return "\n".join(lines)

    def get_datos_mapa(
        self,
        cultivo: Optional[str] = None,
        fecha_siembra: Optional[date] = None,
    ) -> Dict[str, Any]:
        cultivo_key = str(cultivo).strip().lower() if cultivo is not None else None
        if cultivo_key is not None and cultivo_key not in CROP_CONFIG:
            raise ValueError(f"Cultivo no soportado: {cultivo!r}. Opciones: {sorted(CROP_CONFIG)}")
        cache_key = f"mapa:{cultivo_key or 'default'}:{fecha_siembra.isoformat() if fecha_siembra else 'default'}"
        return self._cached_response(cache_key, lambda: self._build_datos_mapa(cultivo_key, fecha_siembra))

    def _build_datos_mapa(
        self,
        cultivo: Optional[str] = None,
        fecha_siembra: Optional[date] = None,
    ) -> Dict[str, Any]:
        nwp_by_station, nwp_diagnostic = self._get_nwp_forecasts()
        observations = getattr(self, "obs_diaria", pd.DataFrame()).copy()
        if not observations.empty:
            observations["fecha"] = pd.to_datetime(observations["fecha"], errors="coerce")
            observations["estacion_id"] = observations["estacion_id"].astype(str).str.zfill(6)
            valid_observations = observations.dropna(subset=["fecha", "tmin_c", "tmax_c"])
            valid_observations = valid_observations.dropna(subset=["fecha"])
            latest_observations = {
                str(station_id): rows.sort_values("fecha").iloc[-1]
                for station_id, rows in valid_observations.groupby("estacion_id")
            }
            # Último dato OFICIAL de SENAMHI (real o histórico) por estación, para que el
            # usuario sepa qué tan reciente es la fuente oficial frente al respaldo calibrado.
            official = valid_observations[
                valid_observations.get("fuente", pd.Series(dtype=str)).astype(str).str.startswith("SENAMHI")
            ] if "fuente" in valid_observations.columns else pd.DataFrame()
            latest_official_dates = (
                {
                    str(station_id): rows["fecha"].max().strftime("%Y-%m-%d")
                    for station_id, rows in official.groupby("estacion_id")
                }
                if not official.empty
                else {}
            )
        else:
            valid_observations = pd.DataFrame()
            latest_observations = {}
            latest_official_dates = {}

        latest_date = (
            valid_observations["fecha"].max().date()
            if not valid_observations.empty
            else datetime.now().date()
        )
        observed_dates = [latest_date - timedelta(days=6 - index) for index in range(7)]
        model_artifact = getattr(self, "modelo_heladas", {})
        model_horizons = (
            model_artifact.get("horizontes", {})
            if isinstance(model_artifact, dict)
            else {}
        )
        mae_by_horizon = {
            7: _safe_round(model_horizons.get("h1", {}).get("mae_tmin"), 2, None),
            8: _safe_round(model_horizons.get("h2", {}).get("mae_tmin"), 2, None),
            9: _safe_round(model_horizons.get("h3", {}).get("mae_tmin"), 2, None),
        }
        timeline_steps = [
            {
                "index": index,
                "fecha": day.isoformat(),
                "etiqueta": f"-{6 - index}d" if index < 6 else "Hoy",
                "es_pronostico": False,
                "mae_c": None,
            }
            for index, day in enumerate(observed_dates)
        ]
        timeline_steps.extend(
            {
                "index": index,
                "fecha": (latest_date + timedelta(days=index - 6)).isoformat(),
                "etiqueta": f"+{(index - 6) * 24}h",
                "es_pronostico": True,
                "mae_c": mae_by_horizon[index],
            }
            for index in range(7, 10)
        )

        observations_by_station: Dict[str, Dict[Any, pd.Series]] = {}
        station_histories: Dict[str, pd.DataFrame] = {}
        if not valid_observations.empty:
            for station_id, rows in valid_observations.groupby("estacion_id"):
                station_histories[str(station_id)] = rows.copy()
                observations_by_station[str(station_id)] = {
                    row["fecha"].date(): row for _, row in rows.iterrows()
                }

        indices = getattr(self, "indices", pd.DataFrame()).copy()
        latest_indices: Dict[str, pd.Series] = {}
        if not indices.empty and {"estacion_id", "campana", "mes"}.issubset(indices.columns):
            indices["estacion_id"] = indices["estacion_id"].astype(str).str.zfill(6)
            indices["_period_start"] = pd.to_numeric(
                indices["campana"].astype(str).str.slice(0, 4),
                errors="coerce",
            )
            indices["_month"] = pd.to_numeric(indices["mes"], errors="coerce")
            indices = indices.sort_values(["_period_start", "_month"])
            latest_indices = {
                str(station_id): rows.iloc[-1]
                for station_id, rows in indices.groupby("estacion_id")
            }

        station_by_id: Dict[str, Dict[str, Any]] = {}
        estaciones_out = []
        for _, station in self.estaciones.iterrows():
            station_id = str(station["estacion_id"]).zfill(6)
            observation = latest_observations.get(station_id)
            index = latest_indices.get(station_id)
            horizons = self._predict_horizons(station_id)
            station_topography = self._topography_for_station(station_id)
            station_nwp = nwp_by_station.get(station_id, {})
            normalized_horizons = {}
            for horizon in ("+1d", "+2d", "+3d"):
                prediction = horizons.get(horizon, {})
                weather = station_nwp.get(horizon, {})
                physics = self._forecast_physics(
                    tmin=prediction.get("tmin_estimada_c"),
                    weather=weather,
                    altitude_m=station.get("altitud"),
                    observations=station_histories.get(station_id, pd.DataFrame()),
                    cultivo=cultivo,
                    fecha_siembra=fecha_siembra,
                    tpi_2500_m=station_topography.get("tpi_2500_m"),
                    cad_index=station_topography.get("cad_index"),
                    tpi_ref_m=station_topography.get("tpi_2500_m"),
                    cad_ref=station_topography.get("cad_index"),
                )
                normalized_horizons[horizon] = {
                    "probabilidad_helada_pct": _safe_round(
                        prediction.get("probabilidad_helada_pct"), 1, 0.0
                    ),
                    "tmin_estimada_c": _safe_round(prediction.get("tmin_estimada_c"), 1, None),
                    "nivel_riesgo": prediction.get("nivel_riesgo", "BAJO"),
                    "tmin_p10_c": _safe_round(prediction.get("tmin_p10_c"), 1, None),
                    "tmin_p90_c": _safe_round(prediction.get("tmin_p90_c"), 1, None),
                    **physics,
                    "humedad_relativa_pronosticada_pct": _safe_round(
                        weather.get("humidity_pct"), 1, None
                    ),
                    "nubosidad_pronosticada_pct": _safe_round(
                        weather.get("cloud_cover_pct"), 1, None
                    ),
                    "viento_pronosticado_ms": _safe_round(
                        weather.get("wind_speed_ms"), 2, None
                    ),
                    "fuente_variables_fisicas": (
                        "OPEN_METEO_FORECAST"
                        if any(
                            _safe_float(weather.get(name), None) is not None
                            for name in ("humidity_pct", "cloud_cover_pct", "wind_speed_ms")
                        )
                        else None
                    ),
                }

            station_observations = observations_by_station.get(station_id, {})
            serie_10d = []
            for day in observed_dates:
                observation_for_day = station_observations.get(day)
                tmin_for_day = (
                    _safe_round(observation_for_day.get("tmin_c"), 1, None)
                    if observation_for_day is not None
                    else None
                )
                serie_10d.append(
                    {
                        "tmin_c": tmin_for_day,
                        "tmax_c": _safe_round(observation_for_day.get("tmax_c"), 1, None)
                        if observation_for_day is not None
                        else None,
                        "pp_mm": _safe_round(observation_for_day.get("pp_mm"), 1, None)
                        if observation_for_day is not None
                        else None,
                        "hr_pct": _safe_round(observation_for_day.get("hr_pct"), 1, None)
                        if observation_for_day is not None
                        else None,
                        "prob_helada_pct": (
                            100.0 if tmin_for_day is not None and tmin_for_day <= 0.0 else 0.0
                        )
                        if observation_for_day is not None
                        else None,
                    }
                )
            for horizon in ("+1d", "+2d", "+3d"):
                prediction = normalized_horizons[horizon]
                serie_10d.append(
                    {
                        "tmin_c": prediction["tmin_estimada_c"],
                        "tmax_c": None,
                        "pp_mm": None,
                        "hr_pct": None,
                        "prob_helada_pct": prediction["probabilidad_helada_pct"],
                    }
                )

            tmin = _safe_round(observation.get("tmin_c"), 1, None) if observation is not None else None
            tmax = _safe_round(observation.get("tmax_c"), 1, None) if observation is not None else None
            amplitude = (
                _safe_round(tmax - tmin, 1, None)
                if tmin is not None and tmax is not None
                else None
            )
            humidity = _safe_round(observation.get("hr_pct"), 1, None) if observation is not None else None
            spi3 = _safe_round(index.get("spi3"), 2, None) if index is not None else None
            dry_days = _safe_int(index.get("dias_secos_consecutivos"), 0) if index is not None else 0
            frost_days = _safe_int(index.get("dias_helada_0c"), 0) if index is not None else 0
            station_record = {
                "estacion_id": station_id,
                "nombre": str(station["nombre"]),
                "provincia": str(station["provincia"]),
                "distrito": str(station["distrito"]),
                "lat": _safe_round(station.get("lat"), 6, None),
                "lon": _safe_round(station.get("lon"), 6, None),
                "altitud_msnm": _safe_int(station.get("altitud"), 0),
                "fecha_obs": observation["fecha"].strftime("%Y-%m-%d") if observation is not None else None,
                "fuente_obs": (
                    str(observation.get("fuente")) if observation is not None and observation.get("fuente") else None
                ),
                "fecha_ultimo_dato_senamhi": latest_official_dates.get(station_id),
                "tmin_actual_c": tmin,
                "tmax_actual_c": tmax,
                "amplitud_termica_c": amplitude,
                "pp_24h_mm": _safe_round(observation.get("pp_mm"), 1, None) if observation is not None else None,
                "hr_actual_pct": humidity,
                "vpd_actual_kpa": _safe_round(
                    _vpd_kpa(
                        observation.get("tmin_c"),
                        observation.get("tmax_c"),
                        observation.get("hr_pct"),
                    ),
                    2,
                    None,
                )
                if observation is not None
                else None,
                "punto_rocio_c": _safe_round(
                    _dewpoint_c(
                        observation.get("tmin_c"),
                        observation.get("tmax_c"),
                        observation.get("hr_pct"),
                    ),
                    1,
                    None,
                )
                if observation is not None
                else None,
                "tpi_500_m": _safe_round(station_topography.get("tpi_500_m"), 2, None),
                "tpi_2500_m": _safe_round(station_topography.get("tpi_2500_m"), 2, None),
                "cad_index": _safe_round(station_topography.get("cad_index"), 4, None),
                "indice_radiativo": _radiative_frost_risk(amplitude, humidity, _safe_round(
                    observation.get("pp_mm"), 1, None
                ) if observation is not None else None)[0],
                "modelo_version": getattr(self, "modelo_version", "Legacy-ExtraTrees-Calibrado-1.3d"),
                "pronostico": normalized_horizons,
                "spi3": spi3,
                "dias_secos_consecutivos": dry_days,
                "dias_helada_mes": frost_days,
                "serie_10d": serie_10d,
            }
            station_by_id[station_id] = station_record
            estaciones_out.append(
                {
                    **station_record,
                    "altitud": station_record["altitud_msnm"],
                    "nivel_riesgo_actual": normalized_horizons["+1d"]["nivel_riesgo"],
                    "probabilidad_helada_24h_pct": normalized_horizons["+1d"][
                        "probabilidad_helada_pct"
                    ],
                    "tmin_pronosticada_24h_c": normalized_horizons["+1d"]["tmin_estimada_c"],
                }
            )

        risk = getattr(self, "riesgo_distrital", pd.DataFrame()).copy()
        risk_by_key: Dict[tuple[str, str], Dict[str, Any]] = {}
        risk_keys: set[tuple[str, str]] = set()
        if not risk.empty:
            risk["_provincia_key"] = risk["provincia_norm"].map(_normalize_admin_name)
            risk["_distrito_key"] = risk["distrito_norm"].map(_normalize_admin_name)
            risk["_sup_sembrada"] = self._find_numeric_series(
                risk,
                exact_names=[
                    "sup_sembrada_prom_ha",
                    "sup_sembrada_ha",
                    "sup_sembrada",
                    "superficie_sembrada_ha",
                ],
                keywords=["sup_sembrada", "superficie_sembrada"],
                default=np.nan,
            )
            risk["_pct_perdida"] = self._find_numeric_series(
                risk,
                exact_names=["pct_perdida_prom", "pct_perdida", "pct_perdida_hist"],
                keywords=["pct_perdida"],
                default=np.nan,
            )
            risk["_prob_riesgo"] = self._find_numeric_series(
                risk,
                exact_names=[
                    "prob_riesgo_campana",
                    "prob_perdida_estimada",
                    "prob_riesgo",
                ],
                keywords=["prob_riesgo"],
                default=np.nan,
            )
            for key, rows in risk.groupby(["_provincia_key", "_distrito_key"]):
                province, district = str(key[0]), str(key[1])
                station_values = rows["estacion_id"].dropna().astype(str).str.zfill(6)
                station_id = station_values.mode().iloc[0] if not station_values.empty else ""
                probability = _safe_float(rows["_prob_riesgo"].mean(), 0.0) or 0.0
                if probability > 1.0:
                    probability /= 100.0
                risk_by_key[(province, district)] = {
                    "ultima_campana_dra": (
                        str(rows["campana"].astype(str).max()) if "campana" in rows.columns else None
                    ),
                    "estacion_id": station_id,
                    "sup_sembrada_prom_ha": max(0.0, _safe_float(rows["_sup_sembrada"].mean(), 0.0) or 0.0),
                    "pct_perdida_prom": min(
                        100.0,
                        max(0.0, _safe_float(rows["_pct_perdida"].mean(), 0.0) or 0.0),
                    ),
                    "prob_riesgo_campana": min(1.0, max(0.0, probability)),
                }
                risk_keys.add((province, district))

        centroids_path = ARTIFACTS_DIR / "ayacucho_distrito_centroids.json"
        centroids: Dict[tuple[str, str], Dict[str, Any]] = {}
        if centroids_path.exists():
            with centroids_path.open("r", encoding="utf-8") as file:
                for centroid in json.load(file):
                    key = (
                        _normalize_admin_name(centroid["provincia_norm"]),
                        _normalize_admin_name(centroid["distrito_norm"]),
                    )
                    centroids[key] = centroid
        else:
            logger.warning("No está disponible el índice de centroides distritales: %s", centroids_path)

        topography = getattr(self, "topografia", pd.DataFrame())
        if not topography.empty:
            province_by_code = {}
            for centroid in centroids.values():
                ubigeo = str(centroid.get("ubigeo") or "")
                province = str(centroid.get("provincia_norm") or "")
                if len(ubigeo) == 6 and province:
                    province_by_code[ubigeo[:4]] = province

            district_topography = topography[topography["tipo_entidad"] == "DISTRITO"]
            for _, row in district_topography.iterrows():
                ubigeo = str(row.get("ubigeo") or "").zfill(6)
                name = row.get("nombre")
                if len(ubigeo) != 6 or not isinstance(name, str) or not name.strip():
                    continue
                province = province_by_code.get(ubigeo[:4])
                if province is None:
                    logger.warning(
                        "No se puede asociar el distrito %s (%s) a una provincia conocida.",
                        name,
                        ubigeo,
                    )
                    continue

                district = _normalize_admin_name(name)
                key = (province, district)
                existing = centroids.get(key, {})
                if not existing.get("ubigeo"):
                    centroids[key] = {
                        **existing,
                        "ubigeo": ubigeo,
                        "provincia_norm": province,
                        "distrito_norm": district,
                        "centroide_lat": _safe_float(row.get("lat"), None),
                        "centroide_lon": _safe_float(row.get("lon"), None),
                        "altitud_distrito_msnm": _safe_float(row.get("altitud_dem_m"), None),
                    }

        district_keys = set(centroids) | risk_keys
        distritos_out = []
        for province, district in sorted(district_keys):
            centroid = centroids.get((province, district), {})
            dra = risk_by_key.get((province, district), {})
            district_lat = _safe_float(centroid.get("centroide_lat"), None)
            district_lon = _safe_float(centroid.get("centroide_lon"), None)
            station_id = dra.get("estacion_id")

            if station_id not in station_by_id and district_lat is not None and district_lon is not None:
                nearest = []
                for station in estaciones_out:
                    station_lat = _safe_float(station.get("lat"), None)
                    station_lon = _safe_float(station.get("lon"), None)
                    if station_lat is not None and station_lon is not None:
                        nearest.append(
                            (
                                _haversine_km(district_lat, district_lon, station_lat, station_lon),
                                station["estacion_id"],
                            )
                        )
                station_id = min(nearest)[1] if nearest else None

            station_data = station_by_id.get(station_id, {})
            station_altitude = _safe_float(station_data.get("altitud_msnm"), None)
            district_altitude = _safe_float(centroid.get("altitud_distrito_msnm"), None)
            district_topography = self._topography_for_district(centroid.get("ubigeo"))
            if district_altitude is None:
                district_altitude = _safe_float(district_topography.get("altitud_dem_m"), None)
            station_topography = self._topography_for_station(station_id) if station_id else {}
            altitude_delta = (
                district_altitude - station_altitude
                if district_altitude is not None and station_altitude is not None
                else None
            )
            delta_termico = -0.0065 * altitude_delta if altitude_delta is not None else 0.0

            def at_district_elevation(value: Any) -> Optional[float]:
                base = _safe_float(value, None)
                if base is None:
                    return base
                return base + delta_termico

            distance = (
                _haversine_km(
                    district_lat,
                    district_lon,
                    station_data["lat"],
                    station_data["lon"],
                )
                if district_lat is not None
                and district_lon is not None
                and station_data.get("lat") is not None
                and station_data.get("lon") is not None
                else None
            )
            forecast = station_data.get("pronostico", {})
            probabilities = [
                _safe_float(forecast.get(horizon, {}).get("probabilidad_helada_pct"), 0.0) or 0.0
                for horizon in ("+1d", "+2d", "+3d")
            ]
            district_forecasts = {}
            for horizon in ("+1d", "+2d", "+3d"):
                base_tmin, stations_used = _idw_altitude_forecast(
                    estaciones_out,
                    district_lat,
                    district_lon,
                    district_altitude,
                    horizon,
                )
                weather = nwp_by_station.get(station_id, {}).get(horizon, {})
                anomaly = _topographic_anomaly(
                    district_topography.get("tpi_2500_m"),
                    district_topography.get("cad_index"),
                    weather,
                    station_topography.get("tpi_2500_m"),
                    station_topography.get("cad_index"),
                )
                adjusted_tmin = (
                    _safe_round(base_tmin + anomaly, 1, None)
                    if base_tmin is not None and anomaly is not None
                    else base_tmin
                )
                district_forecasts[horizon] = {
                    "tmin_estimada_c": adjusted_tmin,
                    "tmin_idw_altitudinal_c": base_tmin,
                    "anomalia_topografica_cad_c": anomaly,
                    "estaciones_idw_utilizadas": stations_used,
                    **self._forecast_physics(
                        tmin=adjusted_tmin,
                        weather=weather,
                        altitude_m=district_altitude,
                        observations=station_histories.get(station_id, pd.DataFrame()),
                        cultivo=cultivo,
                        fecha_siembra=fecha_siembra or climatology.typical_sowing_date(centroid.get("ubigeo")),
                        tpi_2500_m=district_topography.get("tpi_2500_m"),
                        cad_index=district_topography.get("cad_index"),
                        tpi_ref_m=station_topography.get("tpi_2500_m"),
                        cad_ref=station_topography.get("cad_index"),
                    ),
                    "humedad_relativa_pronosticada_pct": _safe_round(
                        weather.get("humidity_pct"), 1, None
                    ),
                    "nubosidad_pronosticada_pct": _safe_round(
                        weather.get("cloud_cover_pct"), 1, None
                    ),
                    "viento_pronosticado_ms": _safe_round(
                        weather.get("wind_speed_ms"), 2, None
                    ),
                    "fuente_variables_fisicas": (
                        "OPEN_METEO_FORECAST"
                        if any(
                            _safe_float(weather.get(name), None) is not None
                            for name in ("humidity_pct", "cloud_cover_pct", "wind_speed_ms")
                        )
                        else None
                    ),
                }
            minimum_forecasts = [
                district_forecasts[horizon]["tmin_estimada_c"]
                for horizon in ("+1d", "+2d", "+3d")
            ]
            valley_tpi = district_topography.get("tpi_valle_p10_m")
            valley_cad = district_topography.get("cad_valle_p90")
            slope_tpi_raw = _safe_float(district_topography.get("tpi_2500_m"), None)
            slope_tpi = max(slope_tpi_raw, 0.0) if slope_tpi_raw is not None else None
            profile_specs = {
                "fondo_valle": {
                    "altitude": district_topography.get("altitud_valle_p10_m"),
                    "tpi": valley_tpi,
                    "cad": valley_cad,
                },
                "ladera_media": {
                    "altitude": district_topography.get("altitud_ladera_p85_m"),
                    "tpi": slope_tpi,
                    "cad": district_topography.get("cad_index"),
                },
            }
            topographic_profiles = {}
            for profile_name, profile in profile_specs.items():
                profile_altitude = _safe_float(profile["altitude"], None)
                profile_forecasts = {}
                for horizon in ("+1d", "+2d", "+3d"):
                    base_tmin, stations_used = _idw_altitude_forecast(
                        estaciones_out,
                        district_lat,
                        district_lon,
                        profile_altitude,
                        horizon,
                    )
                    weather = nwp_by_station.get(station_id, {}).get(horizon, {})
                    anomaly = _topographic_anomaly(
                        profile["tpi"],
                        profile["cad"],
                        weather,
                        station_topography.get("tpi_2500_m"),
                        station_topography.get("cad_index"),
                    )
                    adjusted_tmin = (
                        _safe_round(base_tmin + anomaly, 1, None)
                        if base_tmin is not None and anomaly is not None
                        else base_tmin
                    )
                    profile_forecasts[horizon] = {
                        "tmin_estimada_c": adjusted_tmin,
                        "tmin_idw_altitudinal_c": base_tmin,
                        "anomalia_topografica_cad_c": anomaly,
                        "estaciones_idw_utilizadas": stations_used,
                        **self._forecast_physics(
                            tmin=adjusted_tmin,
                            weather=weather,
                            altitude_m=profile_altitude,
                            observations=station_histories.get(station_id, pd.DataFrame()),
                            cultivo=cultivo,
                            fecha_siembra=fecha_siembra or climatology.typical_sowing_date(centroid.get("ubigeo")),
                            tpi_2500_m=profile["tpi"],
                            cad_index=profile["cad"],
                            tpi_ref_m=station_topography.get("tpi_2500_m"),
                            cad_ref=station_topography.get("cad_index"),
                        ),
                        "humedad_relativa_pronosticada_pct": _safe_round(
                            weather.get("humidity_pct"), 1, None
                        ),
                        "nubosidad_pronosticada_pct": _safe_round(
                            weather.get("cloud_cover_pct"), 1, None
                        ),
                        "viento_pronosticado_ms": _safe_round(
                            weather.get("wind_speed_ms"), 2, None
                        ),
                        "fuente_variables_fisicas": (
                            "OPEN_METEO_FORECAST"
                            if any(
                                _safe_float(weather.get(name), None) is not None
                                for name in ("humidity_pct", "cloud_cover_pct", "wind_speed_ms")
                            )
                            else None
                        ),
                    }
                topographic_profiles[profile_name] = {
                    (
                        "altitud_valle_p10_m"
                        if profile_name == "fondo_valle"
                        else "altitud_ladera_p85_m"
                    ): _safe_round(profile_altitude, 1, None),
                    (
                        "tpi_valle_p10_m"
                        if profile_name == "fondo_valle"
                        else "tpi_2500_m"
                    ): _safe_round(profile["tpi"], 2, None),
                    (
                        "cad_valle_p90"
                        if profile_name == "fondo_valle"
                        else "cad_index"
                    ): _safe_round(profile["cad"], 4, None),
                    "pronostico": profile_forecasts,
                }
            cold_probabilities = [probability for probability in probabilities if probability is not None]
            max_probability = max(cold_probabilities, default=0.0)
            minimum_temperature = min(
                (temperature for temperature in minimum_forecasts if temperature is not None),
                default=None,
            )

            spi3 = _safe_float(station_data.get("spi3"), None)
            dry_days = _safe_int(station_data.get("dias_secos_consecutivos"), 0)
            if (spi3 is not None and spi3 <= -2.0) or dry_days >= 25:
                water_stress = "SEVERO"
            elif (spi3 is not None and spi3 <= -1.5) or dry_days >= 20:
                water_stress = "MODERADO"
            elif (spi3 is not None and spi3 <= -1.0) or dry_days >= 15:
                water_stress = "LEVE"
            else:
                water_stress = "NORMAL"

            frost_expected = any(
                probability >= 25.0 or (temperature is not None and temperature <= 0.0)
                for probability, temperature in zip(probabilities, minimum_forecasts)
            )
            district_risk = frost_risk_level(max_probability, minimum_temperature)
            campaign_probability = dra.get("prob_riesgo_campana", 0.0)
            if frost_expected:
                event = "Helada meteorológica / agrometeorológica"
            elif water_stress != "NORMAL":
                event = "Déficit hídrico agrícola"
            else:
                event = "Vigilancia agrometeorológica normal"

            # Severidad CAP = el nivel más grave entre helada y estrés hídrico (misma escala).
            severity = cap_severity(
                max_level(district_risk, ESTRES_HIDRICO_A_NIVEL.get(water_stress, "BAJO"))
            )

            immediate = probabilities[0] >= 25.0 or (
                minimum_forecasts[0] is not None and minimum_forecasts[0] <= 0.0
            )
            expected = any(
                probability >= 25.0 or (temperature is not None and temperature <= 0.0)
                for probability, temperature in zip(probabilities[1:], minimum_forecasts[1:])
            )
            urgency = "Immediate" if immediate else "Expected" if expected else "Future"
            observed_frost = (
                station_data.get("tmin_actual_c") is not None
                and station_data["tmin_actual_c"] <= 0.0
            )
            certainty = (
                "Observed"
                if observed_frost or (spi3 is not None and spi3 <= -1.0)
                else "Likely"
                if max_probability >= 50.0
                else "Possible"
            )

            if district_altitude is None:
                reference_altitude = station_altitude
            else:
                reference_altitude = district_altitude

            if reference_altitude is not None and reference_altitude < 2800:
                vulnerable_crops = ["MAIZ AMILACEO", "PAPA", "HABA"]
            elif reference_altitude is not None and reference_altitude >= 3500:
                vulnerable_crops = ["PAPA", "QUINUA", "CEBADA", "TRIGO", "HABA"]
            else:
                vulnerable_crops = ["PAPA", "QUINUA", "HABA", "CEBADA", "TRIGO"]

            actual_tmin = at_district_elevation(station_data.get("tmin_actual_c"))
            actual_tmax = at_district_elevation(station_data.get("tmax_actual_c"))
            actual_humidity = _safe_float(station_data.get("hr_actual_pct"), None)
            actual_precipitation = _safe_float(station_data.get("pp_24h_mm"), None)
            amplitude = (
                _safe_round(actual_tmax - actual_tmin, 1, None)
                if actual_tmin is not None and actual_tmax is not None
                else None
            )
            vpd = _vpd_kpa(actual_tmin, actual_tmax, actual_humidity)
            radiative_risk, radiative_explanation = _radiative_frost_risk(
                amplitude,
                actual_humidity,
                actual_precipitation,
            )

            crop_rules = getattr(self, "reglas", {})
            vulnerable_crop_details = [
                {"cultivo": crop, "umbral_critico_c": self._crop_threshold(crop)}
                for crop in vulnerable_crops
            ]
            action_group = "HELADA_ALTO" if frost_expected else "SEQUIA_ALTO" if water_stress != "NORMAL" else None
            action = None
            for crop in vulnerable_crops:
                crop_rule = crop_rules.get(crop, {})
                action = crop_rule.get("acciones", {}).get(action_group) if action_group else None
                if action:
                    break
            if not action:
                action = (
                    "Mantener el manejo habitual y revisar el próximo boletín agrometeorológico."
                    if action_group is None
                    else "Aplicar riego preventivo al atardecer y cobertura térmica en parcelas sensibles; evitar fuego no controlado."
                    if action_group == "HELADA_ALTO"
                    else "Priorizar riego suplementario y cobertura orgánica del suelo; monitorear la evolución del SPI-3."
                )

            planted_area = dra.get("sup_sembrada_prom_ha", 0.0)
            loss_percent = dra.get("pct_perdida_prom", 0.0)
            risk_area = planted_area * campaign_probability
            station_name = station_data.get("nombre")
            protocol_finca = [
                {
                    "ventana": "24-48h antes",
                    "accion": (
                        "Revisar el pronóstico local y preparar agua para un riego ligero; "
                        "usar bioestimulante foliar solo si está indicado para el cultivo y según su etiqueta."
                    ),
                },
                {
                    "ventana": "6-12h antes (noche)",
                    "accion": (
                        "Si se confirma la helada y hay agua y drenaje adecuados, aplicar riego "
                        "ligero por gravedad antes de la madrugada para que el suelo húmedo libere "
                        "calor latente; evitar encharcamientos."
                        if frost_expected
                        else "Monitorear temperatura y humedad del suelo; priorizar riego eficiente "
                        "si persiste el déficit hídrico."
                    ),
                },
                {
                    "ventana": "Post-evento / Manejo de humedad",
                    "accion": (
                        "Al amanecer, evaluar y registrar daños; mantener humedad sin saturar el "
                        "suelo y, ante veranillos, conservar cobertura orgánica y limpiar canales."
                    ),
                },
            ]

            distritos_out.append(
                {
                    "ubigeo": centroid.get("ubigeo"),
                    "provincia_norm": province,
                    "distrito_norm": district,
                    "centroide_lat": _safe_round(district_lat, 6, None),
                    "centroide_lon": _safe_round(district_lon, 6, None),
                    "estacion_id": station_id,
                    "delta_termico_c": _safe_round(delta_termico, 3, 0.0),
                    "estacion_nombre": station_name,
                    "estacion_altitud_msnm": station_altitude,
                    "altitud_referencia_msnm": _safe_round(reference_altitude, 0, None),
                    "distancia_estacion_km": _safe_round(distance, 1, None),
                    "temperatura_ajustada_por_altitud": altitude_delta is not None,
                    "temperatura_ajustada_por_topografia": any(
                        forecast_row["anomalia_topografica_cad_c"] is not None
                        for forecast_row in district_forecasts.values()
                    ),
                    "metodo_interpolacion_temperatura": "IDW_p2_con_gradiente_0.0065_C_m",
                    "tpi_2500_m": _safe_round(district_topography.get("tpi_2500_m"), 2, None),
                    "cad_index": _safe_round(district_topography.get("cad_index"), 4, None),
                    "pronostico_topografico": district_forecasts,
                    "fondo_valle": topographic_profiles["fondo_valle"],
                    "ladera_media": topographic_profiles["ladera_media"],
                    "fecha_obs": station_data.get("fecha_obs"),
                    "tmin_actual_c": _safe_round(actual_tmin, 1, None),
                    "tmax_actual_c": _safe_round(actual_tmax, 1, None),
                    "amplitud_termica_c": amplitude,
                    "pp_24h_mm": station_data.get("pp_24h_mm"),
                    "hr_actual_pct": _safe_round(actual_humidity, 1, None),
                    "vpd_actual_kpa": _safe_round(vpd, 2, None),
                    "spi3": _safe_round(spi3, 2, None),
                    "dias_secos_consecutivos": dry_days,
                    "nivel_estres_hidrico": water_stress,
                    "riesgo_radiativo": radiative_risk,
                    "riesgo_radiativo_explicacion": radiative_explanation,
                    "probabilidad_helada_24h_pct": _safe_round(probabilities[0], 1, 0.0),
                    "tmin_pronosticada_24h_c": _safe_round(minimum_forecasts[0], 1, None),
                    "probabilidad_helada_48h_pct": _safe_round(probabilities[1], 1, 0.0),
                    "tmin_pronosticada_48h_c": _safe_round(minimum_forecasts[1], 1, None),
                    "probabilidad_helada_72h_pct": _safe_round(probabilities[2], 1, 0.0),
                    "tmin_pronosticada_72h_c": _safe_round(minimum_forecasts[2], 1, None),
                    "nivel_riesgo_actual": district_risk,
                    "sup_sembrada_prom_ha": _safe_round(planted_area, 1, 0.0),
                    "pct_perdida_prom": _safe_round(loss_percent, 1, 0.0),
                    "prob_riesgo_campana": _safe_round(campaign_probability, 3, 0.0),
                    "sup_en_riesgo_ha": _safe_round(risk_area, 1, 0.0),
                    "datos_dra_disponibles": (province, district) in risk_keys,
                    "ultima_campana_dra": dra.get("ultima_campana_dra"),
                    "cap_evento": event,
                    "cap_severidad": severity,
                    "cap_urgencia": urgency,
                    "cap_certeza": certainty,
                    "alerta_fogasa_sac": loss_percent >= 15.0
                    or severity in ("Severe", "Extreme"),
                    "cultivos_vulnerables": vulnerable_crops,
                    "cultivos_vulnerables_detalle": vulnerable_crop_details,
                    "accion_recomendada": action,
                    "protocolo_finca": protocol_finca,
                }
            )

        risk_counts = {
            level: sum(1 for district in distritos_out if district["nivel_riesgo_actual"] == level)
            for level in NIVELES
        }
        return {
            "modelo_version": getattr(self, "modelo_version", "Legacy-ExtraTrees-Calibrado-1.3d"),
            "intervalos_conformales_disponibles": bool(
                getattr(self, "has_conformal_intervals", False)
            ),
            "topografia_disponible": not getattr(self, "topografia", pd.DataFrame()).empty,
            "nwp_diagnostico": nwp_diagnostic,
            "estaciones": estaciones_out,
            "distritos_riesgo": distritos_out,
            "escala_riesgo": scale_description(),
            "timeline_steps": timeline_steps,
            "resumen_regional": {
                "distritos_critico": risk_counts["CRITICO"],
                "distritos_alto": risk_counts["ALTO"],
                "distritos_moderado": risk_counts["MODERADO"],
                "distritos_bajo": risk_counts["BAJO"],
                "total_distritos": len(distritos_out),
                "periodo_dra": self._dra_period(),
                "distritos_con_datos_dra": sum(
                    1 for district in distritos_out if district["datos_dra_disponibles"]
                ),
                "distritos_sin_datos_dra": sum(
                    1 for district in distritos_out if not district["datos_dra_disponibles"]
                ),
                "sup_sembrada_total_ha": _safe_round(
                    sum(district["sup_sembrada_prom_ha"] for district in distritos_out),
                    1,
                    0.0,
                ),
                "sup_en_riesgo_total_ha": _safe_round(
                    sum(district["sup_en_riesgo_ha"] for district in distritos_out),
                    1,
                    0.0,
                ),
                "sup_sembrada_expuesta_ha": _safe_round(
                    sum(district["sup_en_riesgo_ha"] for district in distritos_out),
                    1,
                    0.0,
                ),
                "emitido_en": datetime.now(timezone.utc).isoformat(),
            },
        }

    def _district_without_dra(self, distrito: str, provincia: Optional[str]) -> Optional[Dict[str, Any]]:
        """Distrito oficial sin registros DRA: centroide del catálogo y estación más cercana."""
        target = _normalize_admin_name(distrito)
        target_prov = _normalize_admin_name(provincia) if provincia else None
        candidates: list[Dict[str, Any]] = []
        centroids_path = ARTIFACTS_DIR / "ayacucho_distrito_centroids.json"
        if centroids_path.exists():
            with centroids_path.open("r", encoding="utf-8") as file:
                candidates.extend(json.load(file))
        topography = getattr(self, "topografia", pd.DataFrame())
        if not topography.empty:
            for _, row in topography[topography["tipo_entidad"] == "DISTRITO"].iterrows():
                candidates.append(
                    {
                        "distrito_norm": row.get("nombre"),
                        "provincia_norm": None,
                        "centroide_lat": row.get("lat"),
                        "centroide_lon": row.get("lon"),
                    }
                )
        for candidate in candidates:
            if _normalize_admin_name(candidate.get("distrito_norm")) != target:
                continue
            if target_prov and candidate.get("provincia_norm") and (
                _normalize_admin_name(candidate["provincia_norm"]) != target_prov
            ):
                continue
            lat = _safe_float(candidate.get("centroide_lat"), None)
            lon = _safe_float(candidate.get("centroide_lon"), None)
            if lat is None or lon is None:
                continue
            nearest = min(
                (
                    (_haversine_km(lat, lon, float(st["lat"]), float(st["lon"])), st["estacion_id"])
                    for _, st in self.estaciones.iterrows()
                ),
                default=None,
            )
            if nearest is None:
                return None
            return {
                "estacion_id": nearest[1],
                "distrito_norm": target,
                "provincia_norm": candidate.get("provincia_norm") or (target_prov or ""),
                "prob_riesgo_campana": None,
            }
        return None

    def _crop_threshold(self, cultivo: str) -> float:
        """Umbral de alerta (etapa más sensible) desde la Tabla 4; reglas solo para cultivos sin GDD."""
        profile = crop_threshold_profile(cultivo)
        if profile is not None:
            return float(profile["umbral_helada_c"])
        rule = getattr(self, "reglas", {}).get(str(cultivo).strip().upper(), {})
        return float(_safe_float(rule.get("umbral_helada_c"), 0.0) or 0.0)

    def _crop_catalog(self) -> Dict[str, Any]:
        """Catálogo de cultivos priorizados con umbrales unificados (Tabla 4) y acciones DRA."""
        catalog: Dict[str, Any] = {}
        for name, rule in getattr(self, "reglas", {}).items():
            profile = crop_threshold_profile(name)
            entry = dict(rule)
            if profile is not None:
                entry.update(
                    {
                        "umbral_helada_c": profile["umbral_helada_c"],
                        "umbral_dano_c": profile["umbral_dano_c"],
                        "etapas_criticas": profile["etapas_criticas"],
                        "etapa_mas_sensible": profile["etapa_mas_sensible"],
                        "etapas": profile["etapas"],
                        "fuente_umbral": profile["fuente"],
                        "fenologia_gdd": True,
                    }
                )
            else:
                entry.update(
                    {
                        "fuente_umbral": "Referencial (reglas agronómicas DRA); sin parámetros GDD por etapa",
                        "fenologia_gdd": False,
                    }
                )
            catalog[name] = entry
        return catalog

    def _district_ubigeo(self, distrito: str, provincia: Optional[str]) -> Optional[str]:
        """UBIGEO INEI del distrito (catálogo de centroides; tolera espacios y tildes)."""
        from app.services.district_catalog import ubigeo_for

        return ubigeo_for(distrito, provincia)

    def predecir_integral(
        self,
        distrito: str,
        provincia: Optional[str] = None,
        cultivo: str = "PAPA",
        fecha_siembra: Optional[date] = None,
    ) -> Dict[str, Any]:
        dist_clean = distrito.strip().upper()
        match = self.riesgo_distrital[self.riesgo_distrital["distrito_norm"] == dist_clean]
        if provincia:
            match_prov = match[match["provincia_norm"] == provincia.strip().upper()]
            if not match_prov.empty:
                match = match_prov

        if not match.empty and "campana" in match.columns:
            # Campaña DRA más reciente del distrito (no la primera fila histórica).
            match = match.sort_values("campana")
        if match.empty:
            # Sin registros DRA: NO se sustituye por otro distrito. Se usa la estación más
            # cercana al distrito real (catálogo de centroides / DEM) y el riesgo de campaña
            # queda explícitamente sin dato.
            d_row = self._district_without_dra(dist_clean, provincia)
            if d_row is None:
                raise ValueError(f"Distrito no encontrado en Ayacucho: {distrito!r}")
        else:
            d_row = match.iloc[-1]
        eid = str(d_row["estacion_id"]).zfill(6)
        est = self._get_station_row(eid)
        eid = est["estacion_id"]
        obs_estacion = (
            self.obs_diaria[self.obs_diaria["estacion_id"] == eid]
            .dropna(subset=["fecha", "tmin_c", "tmax_c"])
            .sort_values("fecha")
        )
        fecha_max = obs_estacion["fecha"].max()
        fecha_base = fecha_max.strftime("%Y-%m-%d") if pd.notna(fecha_max) else None

        pronostico = self._predict_horizons(eid)
        prob_campana = _safe_float(d_row.get("prob_riesgo_campana"), None)
        prob_camp_pct = round(prob_campana * 100.0, 1) if prob_campana is not None else None
        nivel_camp = campaign_risk_level(prob_camp_pct) if prob_camp_pct is not None else None

        idx_est = self.indices[self.indices["estacion_id"] == eid]
        dias_helada_camp = _safe_int(idx_est["dias_helada_0c"].tail(8).sum(), 0) if not idx_est.empty else None
        cdd_max = _safe_int(idx_est["dias_secos_consecutivos"].tail(8).max(), 0) if not idx_est.empty else None
        spi3_series = idx_est["spi3"].dropna().tail(8) if "spi3" in idx_est.columns else pd.Series(dtype=float)
        spi3_min = _safe_round(spi3_series.min(), 2, None) if not spi3_series.empty else None
        # Falta de lluvia: solo el último mes con datos y solo en la campaña (oct-abr). En la temporada
        # seca (may-set) las rachas de 30 días sin lluvia son lo normal y no ameritan aviso.
        last_idx = idx_est.iloc[-1] if not idx_est.empty else None
        last_month = _safe_int(last_idx.get("mes"), None) if last_idx is not None else None
        cdd_last = _safe_int(last_idx.get("dias_secos_consecutivos"), None) if last_idx is not None else None
        spi3_last = _safe_float(last_idx.get("spi3"), None) if last_idx is not None and "spi3" in idx_est.columns else None
        in_campaign = last_month is not None and (last_month >= 10 or last_month <= 4)

        cultivo_key = cultivo.strip().upper()
        default_ficha = {"umbral_helada_c": 0.0, "etapas_criticas": ["Floración", "Llenado"], "acciones": {}}
        ficha = self.reglas.get(cultivo_key, default_ficha)
        acciones_cfg = ficha.get("acciones") if isinstance(ficha.get("acciones"), dict) else {}
        p24 = pronostico["+1d"]["probabilidad_helada_pct"]
        tmin24 = pronostico["+1d"]["tmin_estimada_c"]
        tmin_abs = _safe_round(obs_estacion["tmin_c"].tail(180).min(), 1, 0.0)
        # Humedad: última observación válida de la estación (sin valores por defecto).
        hr_ref = (
            _safe_float(obs_estacion["hr_pct"].dropna().iloc[-1], None)
            if "hr_pct" in obs_estacion.columns and obs_estacion["hr_pct"].notna().any()
            else None
        )
        alt_ref = _safe_float(est.get("altitud"), None)
        tw_24 = (
            float(compute_wet_bulb_temperature(tmin24, hr_ref, alt_ref))
            if hr_ref is not None and alt_ref is not None and tmin24 is not None
            else None
        )
        tipo_helada_24 = classify_frost_type(tmin24, tw_24, hr_ref) if tw_24 is not None else None

        crop_map = {
            "PAPA": "papa",
            "MAIZ AMILACEO": "maiz",
            "MAIZ": "maiz",
            "QUINUA": "quinua",
            "CEBADA": "cebada",
            "HABA": "haba",
        }
        gdd_key = crop_map.get(cultivo_key)
        district_id = self._district_ubigeo(dist_clean, provincia)
        if fecha_siembra is not None:
            sowing_date, sowing_origin = fecha_siembra, "declarada"
        else:
            sowing_date = climatology.typical_sowing_date(district_id)
            sowing_origin = "inicio_lluvias_tipico" if sowing_date else None
        fenologia_gdd = None
        if gdd_key is not None and not obs_estacion.empty and tw_24 is not None:
            try:
                fenologia_gdd = evaluate_phenological_risk(
                    obs_df=obs_estacion,
                    cultivo=gdd_key,
                    fecha_siembra=sowing_date,
                    tmin_pronosticada=tmin24,
                    tw_pronosticada=tw_24,
                    rh_pronosticada=hr_ref,
                )
            except Exception:
                fenologia_gdd = None

        threshold_profile = crop_threshold_profile(
            cultivo_key,
            _safe_float((fenologia_gdd or {}).get("gdd_acumulado"), None),
        )
        # Umbral unificado: etapa fenológica actual (Tabla 4); sin GDD, la etapa más sensible.
        umbral = (
            float(threshold_profile["umbral_helada_c"]) if threshold_profile else self._crop_threshold(cultivo_key)
        )

        acciones = []
        if p24 >= 25.0 or tmin24 <= umbral:
            etapa_txt = (
                f"; en {str(threshold_profile['etapa_referencia']).lower()} el cultivo se daña desde {umbral} °C"
                if threshold_profile
                else f"; umbral de referencia del cultivo: {umbral} °C"
            )
            acciones.append(
                {
                    "amenaza": f"Helada prevista: mínima de {tmin24} °C{etapa_txt}",
                    "recomendacion": acciones_cfg.get("HELADA_ALTO") or acciones_cfg.get(
                        "helada",
                        "Aplicar riego ligero nocturno por aspersión o gravedad y activar barreras de humo/cobertura antes de las 17:00 h.",
                    ),
                }
            )
        dry_spell = cdd_last is not None and cdd_last >= 15
        dry_quarter = spi3_last is not None and spi3_last <= -1.0
        if in_campaign and (dry_spell or dry_quarter):
            reason = (
                f"{cdd_last} días seguidos sin lluvia en {_MONTHS_ES[last_month - 1]}"
                if dry_spell
                else "lluvia de los últimos 3 meses muy por debajo de lo normal"
            )
            acciones.append(
                {
                    "amenaza": f"Falta de lluvia: {reason}",
                    "recomendacion": acciones_cfg.get("SEQUIA_ALTO") or acciones_cfg.get(
                        "sequia",
                        "Riega en las etapas críticas y cubre el suelo con rastrojo o paja para que no pierda humedad.",
                    ),
                }
            )
        if not acciones:
            acciones.append(
                {
                    "amenaza": "Sin helada ni falta de lluvia",
                    "recomendacion": acciones_cfg.get(
                        "normal",
                        "Continuar con el manejo agronómico habitual, monitoreo fitosanitario preventivo y registro de humedad del suelo.",
                    ),
                }
            )

        return {
            "modelo_version": getattr(self, "modelo_version", "Legacy-ExtraTrees-Calibrado-1.3d"),
            "intervalos_conformales_disponibles": bool(
                getattr(self, "has_conformal_intervals", False)
            ),
            "ubicacion": {
                "distrito": str(d_row["distrito_norm"]),
                "provincia": str(d_row["provincia_norm"]),
                "estacion_referencia": est["nombre"],
                "estacion_id": eid,
                "altitud_msnm": _safe_int(est["altitud"], 0),
                "fecha_base": fecha_base,
                "ubigeo": district_id,
                "fecha_siembra": sowing_date.isoformat() if sowing_date else None,
                "origen_fecha_siembra": sowing_origin,
            },
            "pronostico_heladas": pronostico,
            "fisica_andina": {
                "temp_bulbo_humedo_24h_c": round(tw_24, 2) if tw_24 is not None else None,
                "hr_referencia_pct": round(hr_ref, 1) if hr_ref is not None else None,
                "tipo_helada_24h": tipo_helada_24,
                "fenologia_gdd": fenologia_gdd,
            },
            "riesgo_campana": {
                "campana_evaluada": _current_campaign_label(),
                "probabilidad_perdida_pct": prob_camp_pct,
                "nivel_riesgo": nivel_camp,
                "datos_dra_disponibles": prob_camp_pct is not None,
                "indicadores_fenologicos": {
                    "dias_helada_sep_abr": dias_helada_camp,
                    "tmin_absoluta_c": tmin_abs,
                    "dias_secos_consecutivos": cdd_max,
                    "spi3_minimo": spi3_min,
                },
            },
            "recomendaciones": {
                "cultivo": cultivo_key,
                "umbral_helada_c": threshold_profile["umbral_helada_c"] if threshold_profile else umbral,
                "umbral_dano_c": threshold_profile["umbral_dano_c"] if threshold_profile else None,
                "criterio_umbral": threshold_profile["criterio_umbral"] if threshold_profile else "referencial",
                "etapa_referencia": threshold_profile["etapa_referencia"] if threshold_profile else None,
                "etapas_criticas": (
                    threshold_profile["etapas_criticas"]
                    if threshold_profile
                    else ficha.get("etapas_criticas", ["Floración", "Llenado"])
                ),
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
        return self._cached_response("agricultura", self._build_gestion_agricola)

    def _build_gestion_agricola(self) -> Dict[str, Any]:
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
            "cultivos_priorizados": self._crop_catalog(),
            "catalogo_distritos": catalogo_distritos,
            "estadisticas_provinciales_dra": stats_prov,
            "periodo_dra": self._dra_period(),
        }

    def get_metricas_modelos(self) -> Dict[str, Any]:
        model_artifact = getattr(self, "modelo_heladas", {})
        horizontes = (
            model_artifact.get("horizontes", {})
            if isinstance(model_artifact, dict)
            else {}
        )
        version = getattr(self, "modelo_version", "Legacy-ExtraTrees-Calibrado-1.3d")
        estandar = (
            model_artifact.get("estandar_verificacion")
            if isinstance(model_artifact, dict)
            else None
        ) or "Validación temporal out-of-time"
        return {
            "modelo_heladas": {
                "modelo_version": version,
                "intervalos_conformales_disponibles": bool(
                    getattr(self, "has_conformal_intervals", False)
                ),
                "estandar_verificacion": estandar,
                "horizontes": {
                    f"h{horizon}": {
                        "ganador": horizontes.get(f"h{horizon}", {}).get(
                            "nombre_modelo", "Desconocido"
                        ),
                        "mae_tmin_c": _safe_round(
                            horizontes.get(f"h{horizon}", {}).get("mae_tmin"), 3, None
                        ),
                        "rmse_tmin_c": _safe_round(
                            horizontes.get(f"h{horizon}", {}).get("rmse_tmin"), 3, None
                        ),
                        "bias_tmin_c": _safe_round(
                            horizontes.get(f"h{horizon}", {}).get("bias_tmin"), 3, None
                        ),
                        "roc_auc_helada": _safe_round(
                            horizontes.get(f"h{horizon}", {}).get("roc_auc_helada"), 3, None
                        ),
                        "cobertura_conformal_80_pct": _safe_round(
                            horizontes.get(f"h{horizon}", {}).get("cobertura_conformal_80_pct"),
                            1,
                            None,
                        ),
                    }
                    for horizon in range(1, 4)
                },
            },
            "modelo_riesgo_campana": self._campaign_model_metrics(),
        }

    def exportar_csv_estacion(self, estacion_id: str) -> str:
        eid = str(estacion_id).zfill(6)
        sub = self.obs_diaria[self.obs_diaria["estacion_id"] == eid].sort_values("fecha").copy()
        sub["fecha"] = sub["fecha"].dt.strftime("%Y-%m-%d")
        cols = ["fecha", "estacion_id", "tmin_c", "tmax_c", "pp_mm", "hr_pct", "fuente"]
        return sub.reindex(columns=cols).to_csv(index=False)


ml_engine = AgroIntelligenceEngine()