"""
Asesor de fecha de siembra por distrito y cultivo.

Para cada fecha de siembra posible (cada 5 días, 1 set - 31 ene) combina:

* Agua (CHIRPS 1991-2025 del distrito): % de años con 10 días secos en los 30 días siguientes a
  la siembra (riesgo de perder la germinación) y % de años en que las lluvias ya estaban
  establecidas; si en menos de la mitad de los años lo estaban, el riesgo es al menos MODERADO.
* Helada en la etapa sensible: la fenología se estima por grados-día (Tabla 4) con la temperatura
  media típica observada en la estación SENAMHI de referencia, llevada a la altitud del distrito
  con -0.65 °C/100 m; la probabilidad de helada de esos meses es la MEDIDA en esa estación.
* Fase de El Niño actual (ONI): si hay al menos 4 temporadas con la misma fase, las cifras de
  agua se calculan con esos años; si no, con todos.

El nivel de riesgo de cada fecha usa la escala única de 4 niveles.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from app.services import climatology
from app.services.agro_physics import CROP_CONFIG, crop_config_key
from app.services.risk_scale import NIVELES, RISK_SCALE

LAPSE_C_PER_M = -0.0065
MAX_SEASON_DAYS = 300
# % de años con el problema -> nivel (BAJO < 15 %, MODERADO < 30 %, ALTO < 50 %, CRÍTICO >= 50 %).
LEVEL_LIMITS = (15.0, 30.0, 50.0)


def level_for_pct(pct: Optional[float]) -> Optional[str]:
    if pct is None:
        return None
    for limit, level in zip(LEVEL_LIMITS, NIVELES):
        if pct < limit:
            return level
    return NIVELES[-1]


def _season_year(today: date) -> int:
    """Año en que empieza la temporada de siembra vigente (set-ago)."""
    return today.year if today.month >= 8 else today.year - 1


def _sowing_date(mmdd: str, season_year: int) -> date:
    month, day = (int(x) for x in mmdd.split("-"))
    return date(season_year if month >= 8 else season_year + 1, month, day)


def _phenology(
    sow: date, tmean_doy: List[float], offset_c: float, cfg: Dict[str, Any]
) -> Dict[str, Any]:
    """Fechas de inicio/fin de la etapa sensible y de madurez por grados-día."""
    stages = cfg["etapas"]
    sensitive = max(stages, key=lambda e: (e[3], e[4]))
    final_start = stages[-1][0]
    gdd = 0.0
    sens_start = sens_end = maturity = None
    day = sow
    for _ in range(MAX_SEASON_DAYS):
        t = tmean_doy[min(day.timetuple().tm_yday, 365) - 1] + offset_c
        gdd += max(0.0, min(t, cfg["t_upper"]) - cfg["t_base"])
        if sens_start is None and gdd >= sensitive[0]:
            sens_start = day
        if sens_end is None and gdd >= sensitive[1]:
            sens_end = day
        if maturity is None and gdd >= final_start:
            maturity = day
            break
        day += timedelta(days=1)
    return {
        "etapa_sensible": sensitive[2],
        "umbral_alerta_c": sensitive[3],
        "etapa_sensible_inicio": sens_start,
        "etapa_sensible_fin": sens_end or (maturity if sens_start else None),
        "madurez": maturity,
    }


def _frost_in_window(start: Optional[date], end: Optional[date], frost_by_month: Dict[int, float]) -> Optional[float]:
    """Probabilidad media de noche con helada (estación de referencia) entre dos fechas."""
    if start is None or end is None or end < start:
        return None
    values = []
    day = start
    while day <= end:
        values.append(frost_by_month.get(day.month, 0.0))
        day += timedelta(days=1)
    return round(sum(values) / len(values), 1) if values else None


def planting_advice(
    location_id: str,
    cultivo: str,
    fase_enso: Optional[str],
    today: Optional[date] = None,
    altitud_m: Optional[float] = None,
) -> Dict[str, Any]:
    """ValueError si la ubicación o el cultivo no existen."""
    location = climatology.get_location(location_id)
    if location is None:
        raise ValueError(f"Sin climatología para {location_id}")
    key = crop_config_key(cultivo)
    if key is None:
        raise ValueError(f"Cultivo no soportado: {cultivo}. Opciones: {sorted(CROP_CONFIG)}")
    cfg = CROP_CONFIG[key]
    today = today or date.today()
    station_id = location["estacion_referencia"]
    station = climatology.station(station_id) or {}
    tmean = station.get("tmedia_dia_c")
    if not tmean:
        raise ValueError(f"Sin temperatura típica para la estación {station_id}")
    station_alt = station.get("altitud_m") or location["altitud_m"]
    field_alt = float(altitud_m) if altitud_m is not None else float(location["altitud_m"])
    offset = LAPSE_C_PER_M * (field_alt - station_alt)
    station_loc = climatology.get_location(station_id) or location
    frost_by_month = {m["mes"]: m["prob_helada_dia_pct"] or 0.0 for m in station_loc["mensual"]}

    rows_src = location.get("siembra") or []
    use_phase = bool(fase_enso) and all(r.get(fase_enso) for r in rows_src)
    base = fase_enso if use_phase else "todos"
    season = _season_year(today)

    rows: List[Dict[str, Any]] = []
    for src in rows_src:
        water = src.get(base) or src["todos"]
        sow = _sowing_date(src["fecha"], season)
        phen = _phenology(sow, tmean, offset, cfg)
        frost = _frost_in_window(phen["etapa_sensible_inicio"], phen["etapa_sensible_fin"], frost_by_month)
        water_level = level_for_pct(water["seco_10d_pct"])
        if water["lluvias_establecidas_pct"] < 50 and NIVELES.index(water_level) < 1:
            water_level = "MODERADO"
        reaches = phen["madurez"] is not None
        levels = [water_level, level_for_pct(frost) if frost is not None else None]
        if not reaches:
            levels.append("CRITICO")
        overall = max((lv for lv in levels if lv), key=NIVELES.index)
        rows.append({
            "fecha_siembra": sow.isoformat(),
            "pasada": sow < today,
            "lluvias_establecidas_pct": water["lluvias_establecidas_pct"],
            "seco_10d_pct": water["seco_10d_pct"],
            "lluvia_30d_mm_p50": water["lluvia_30d_mm_p50"],
            "anios": water["anios"],
            "riesgo_agua": water_level,
            "etapa_sensible": phen["etapa_sensible"],
            "etapa_sensible_inicio": phen["etapa_sensible_inicio"].isoformat() if phen["etapa_sensible_inicio"] else None,
            "etapa_sensible_fin": phen["etapa_sensible_fin"].isoformat() if phen["etapa_sensible_fin"] else None,
            "madurez": phen["madurez"].isoformat() if phen["madurez"] else None,
            "alcanza_madurez": reaches,
            "helada_etapa_sensible_pct": frost,
            "riesgo_helada": level_for_pct(frost) if frost is not None else None,
            "riesgo": overall,
            "color": RISK_SCALE[overall]["color_hex"],
        })

    upcoming = [r for r in rows if not r["pasada"]] or rows
    best_level = min((r["riesgo"] for r in upcoming), key=NIVELES.index) if upcoming else None
    best = [r["fecha_siembra"] for r in upcoming if r["riesgo"] == best_level]
    return {
        "id": location_id,
        "cultivo": cfg["nombre"],
        "cultivo_clave": key,
        "t_base_c": cfg["t_base"],
        "altitud_m": round(field_alt),
        "altitud_mediana_distrito_m": location["altitud_m"],
        "diferencia_altitud_estacion_m": round(field_alt - station_alt),
        "estacion_referencia": {"id": station_id, "nombre": station.get("nombre"), "altitud_m": station_alt},
        "temporada": f"{season}-{season + 1}",
        "base_agua": base,
        "fase_enso": fase_enso,
        "fechas": rows,
        "mejor_ventana": {
            "nivel": best_level,
            "desde": best[0] if best else None,
            "hasta": best[-1] if best else None,
            "fechas": best,
        },
        "metodo": (
            "Agua: CHIRPS 1991-2025 del distrito (seco = 10 días con < 3 mm por pentada en los 30 días "
            "siguientes a la siembra; lluvias establecidas = inicio agronómico ya ocurrido). Fenología: grados-día "
            "(Tabla 4) con la temperatura media típica de la estación de referencia ajustada a la altitud "
            "del distrito. Helada: noches con helada medidas en esa estación en los meses de la etapa sensible."
        ),
    }
