"""Escala única de riesgo de AgroAlerta (4 niveles, ISO 22324:2022 + OASIS CAP v1.2).

Es la única fuente de verdad para los niveles de riesgo de helada que ven los usuarios,
los resúmenes regionales y las alertas CAP. Cada nivel tiene un color de estado del
espectro verde → amarillo → naranja → rojo (ISO 22324) y una severidad CAP equivalente,
de modo que el color del mapa, la etiqueta del panel y el `severity` del XML CAP
nunca se contradigan. `nivel_aviso` (1-4) sigue la numeración de los avisos de SENAMHI
(blanco/amarillo/naranja/rojo); SENAMHI usa blanco donde ISO 22324 y Meteoalarm usan verde.

Umbrales de helada (probabilidad conformal de Tmin ≤ 0 °C y Tmin pronosticada):
    CRITICO  : prob ≥ 75 %  o  Tmin ≤ -4 °C   -> rojo     -> CAP Extreme
    ALTO     : prob ≥ 50 %  o  Tmin ≤ -2 °C   -> naranja  -> CAP Severe
    MODERADO : prob ≥ 25 %  o  Tmin ≤  0 °C   -> amarillo -> CAP Moderate
    BAJO     : resto                           -> verde    -> CAP Minor
"""
from __future__ import annotations

import math
from typing import Any, Optional

NIVELES: tuple[str, ...] = ("BAJO", "MODERADO", "ALTO", "CRITICO")

RISK_SCALE: dict[str, dict[str, Any]] = {
    "BAJO": {
        "nivel_aviso": 1,
        "equivalente_senamhi": "Nivel 1 · sin aviso (blanco SENAMHI)",
        "orden": 0,
        "etiqueta": "Bajo",
        "color_iso22324": "verde",
        "color_hex": "#15803d",
        "cap_severity": "Minor",
        "accion": "Vigilancia normal.",
    },
    "MODERADO": {
        "nivel_aviso": 2,
        "equivalente_senamhi": "Nivel 2 · aviso amarillo SENAMHI",
        "orden": 1,
        "etiqueta": "Moderado",
        "color_iso22324": "amarillo",
        "color_hex": "#ca8a04",
        "cap_severity": "Moderate",
        "accion": "Mantente atento y prepara las medidas de protección.",
    },
    "ALTO": {
        "nivel_aviso": 3,
        "equivalente_senamhi": "Nivel 3 · aviso naranja SENAMHI",
        "orden": 2,
        "etiqueta": "Alto",
        "color_iso22324": "naranja",
        "color_hex": "#ea580c",
        "cap_severity": "Severe",
        "accion": "Prepárate: aplica la protección antes del anochecer.",
    },
    "CRITICO": {
        "nivel_aviso": 4,
        "equivalente_senamhi": "Nivel 4 · aviso rojo SENAMHI",
        "orden": 3,
        "etiqueta": "Crítico",
        "color_iso22324": "rojo",
        "color_hex": "#dc2626",
        "cap_severity": "Extreme",
        "accion": "Actúa ya: helada severa probable; protege cultivos y animales.",
    },
}

# Equivalencia del estrés hídrico (otra variable, misma escala de color).
ESTRES_HIDRICO_A_NIVEL: dict[str, str] = {
    "NORMAL": "BAJO",
    "LEVE": "MODERADO",
    "MODERADO": "ALTO",
    "SEVERO": "CRITICO",
}


def _finite(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def frost_risk_level(probability_pct: Any, tmin_c: Any = None) -> str:
    """Nivel de riesgo de helada a partir de la probabilidad (%) y la Tmin pronosticada (°C)."""
    prob = _finite(probability_pct) or 0.0
    tmin = _finite(tmin_c)
    if prob >= 75.0 or (tmin is not None and tmin <= -4.0):
        return "CRITICO"
    if prob >= 50.0 or (tmin is not None and tmin <= -2.0):
        return "ALTO"
    if prob >= 25.0 or (tmin is not None and tmin <= 0.0):
        return "MODERADO"
    return "BAJO"


def campaign_risk_level(probability_pct: Any) -> str:
    """Nivel de riesgo de pérdida de campaña (probabilidad histórica, %)."""
    prob = _finite(probability_pct) or 0.0
    if prob >= 75.0:
        return "CRITICO"
    if prob >= 55.0:
        return "ALTO"
    if prob >= 35.0:
        return "MODERADO"
    return "BAJO"


def cap_severity(level: str) -> str:
    return RISK_SCALE.get(level, RISK_SCALE["BAJO"])["cap_severity"]


def max_level(*levels: str) -> str:
    """El nivel más severo entre varios (ignora valores desconocidos)."""
    known = [level for level in levels if level in RISK_SCALE]
    return max(known, key=lambda level: RISK_SCALE[level]["orden"], default="BAJO")


def scale_description() -> list[dict[str, Any]]:
    """Escala publicada por la API para que el frontend y terceros usen los mismos colores."""
    return [{"nivel": level, **RISK_SCALE[level]} for level in NIVELES]
