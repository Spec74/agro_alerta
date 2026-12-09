"""
Calibración estadística mensual por Mapeo de Cuantiles (Empirical Quantile Mapping)
para corregir sesgos térmicos sistemáticos de Open-Meteo en valles interandinos
y zonas altoandinas de Ayacucho (p. ej. sesgo cálido +4 a +6 °C en Wayllapampa).

Carga parámetros precalculados desde `app/data/calibration_params.json` en O(1)
sin dependencias pesadas en producción.
"""
from __future__ import annotations

import json
import logging
import math
from pathlib import Path
from typing import Any, Dict, Optional

import numpy as np

logger = logging.getLogger("agroalerta.calibration")

DEFAULT_PARAMS_PATH = Path(__file__).resolve().parent.parent / "data" / "calibration_params.json"


class QuantileMappingCalibrator:
    """Mapeo de cuantiles empírico mensual por estación y variable."""

    def __init__(self, params_path: Optional[Path] = None) -> None:
        self.params_path = params_path or DEFAULT_PARAMS_PATH
        self._params: Dict[str, Any] = {}
        self.load()

    def load(self) -> None:
        if not self.params_path.exists():
            logger.warning(
                "Archivo de calibración no encontrado en %s; la calibración QM queda inactiva.",
                self.params_path,
            )
            self._params = {}
            return
        try:
            with self.params_path.open("r", encoding="utf-8") as fh:
                self._params = json.load(fh)
        except Exception as exc:
            logger.error("No se pudo cargar %s: %s", self.params_path, exc)
            self._params = {}

    @property
    def is_available(self) -> bool:
        return bool(self._params.get("stations"))

    def has_station(self, estacion_id: str) -> bool:
        eid = str(estacion_id).zfill(6)
        return eid in self._params.get("stations", {})

    def calibrate_value(
        self,
        estacion_id: str,
        month: int,
        variable: str,
        raw_value: Optional[float],
    ) -> Optional[float]:
        """Aplica F_obs^-1(F_model(x)) con preservación lineal de colas (QDM-compatible)."""
        if raw_value is None or not math.isfinite(float(raw_value)):
            return None

        val = float(raw_value)
        eid = str(estacion_id).zfill(6)
        station_cfg = self._params.get("stations", {}).get(eid)
        if not station_cfg:
            return val

        month_cfg = station_cfg.get(str(int(month))) or station_cfg.get("annual")
        if not month_cfg or variable not in month_cfg:
            return val

        var_cfg = month_cfg[variable]
        model_q = var_cfg.get("model_quantiles")
        obs_q = var_cfg.get("obs_quantiles")
        if not model_q or not obs_q or len(model_q) != len(obs_q) or len(model_q) < 2:
            bias = float(var_cfg.get("mean_bias", 0.0))
            return round(val - bias, 2)

        mq = np.asarray(model_q, dtype=np.float64)
        oq = np.asarray(obs_q, dtype=np.float64)

        # Garantizar monotonía no decreciente en cuantiles del modelo
        mq = np.maximum.accumulate(mq)
        oq = np.maximum.accumulate(oq)

        if val < mq[0]:
            # Extrapolación de cola inferior preservando delta extremo
            calibrated = float(oq[0] + (val - mq[0]))
        elif val > mq[-1]:
            # Extrapolación de cola superior preservando delta extremo
            calibrated = float(oq[-1] + (val - mq[-1]))
        else:
            calibrated = float(np.interp(val, mq, oq))

        if variable == "pp_mm":
            calibrated = max(0.0, calibrated)
        elif variable == "hr_pct":
            calibrated = float(np.clip(calibrated, 5.0, 100.0))

        return round(calibrated, 2)

    def calibrate_record(self, record: Dict[str, Any]) -> Dict[str, Any]:
        """Calibra un registro diario de respaldo Open-Meteo y promueve su fuente a OPEN_METEO_CALIBRATED."""
        estacion_id = str(record.get("estacion_id", "")).zfill(6)
        fecha = record.get("fecha")
        if not self.has_station(estacion_id) or fecha is None:
            return record

        month = fecha.month if hasattr(fecha, "month") else int(str(fecha)[5:7])
        tmin_cal = self.calibrate_value(estacion_id, month, "tmin_c", record.get("tmin_c"))
        tmax_cal = self.calibrate_value(estacion_id, month, "tmax_c", record.get("tmax_c"))
        pp_cal = self.calibrate_value(estacion_id, month, "pp_mm", record.get("pp_mm"))
        hr_cal = self.calibrate_value(estacion_id, month, "hr_pct", record.get("hr_pct"))

        # Garantizar consistencia interna WMO-488 (tmin < tmax) tras calibración
        if tmin_cal is not None and tmax_cal is not None and tmin_cal >= tmax_cal:
            midpoint = (tmin_cal + tmax_cal) / 2.0
            tmin_cal = round(midpoint - 0.5, 2)
            tmax_cal = round(midpoint + 0.5, 2)

        return {
            **record,
            "tmin_c": tmin_cal if tmin_cal is not None else record.get("tmin_c"),
            "tmax_c": tmax_cal if tmax_cal is not None else record.get("tmax_c"),
            "pp_mm": pp_cal if pp_cal is not None else record.get("pp_mm"),
            "hr_pct": round(hr_cal, 1) if hr_cal is not None else record.get("hr_pct"),
            "fuente": "OPEN_METEO_CALIBRATED",
        }

    def summary(self) -> Dict[str, Any]:
        return {
            "disponible": self.is_available,
            "metodo": self._params.get("method", "Empirical Monthly Quantile Mapping"),
            "generado_utc": self._params.get("generated_utc"),
            "estaciones_calibradas": sorted(self._params.get("stations", {}).keys()),
        }


calibrator = QuantileMappingCalibrator()
