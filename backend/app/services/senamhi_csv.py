"""Importación de los CSV que exporta el portal de estaciones de SENAMHI ("Exportar a CSV").

El portal está protegido con Cloudflare Turnstile, por lo que la descarga la hace una persona
desde el navegador y AgroAlerta solo procesa el archivo. Se admiten los dos formatos que
genera el portal:

* Estación convencional (CO), diaria:
    AÑO / MES / DÍA, TEMPERATURA (°C) [MAX, MIN], HUMEDAD RELATIVA (%), PRECIPITACIÓN (mm/día)
* Estación automática (EMA), horaria:
    AÑO / MES / DÍA, HORA, TEMPERATURA (°C), PRECIPITACIÓN (mm/hora), HUMEDAD (%), ...
  Se agrega a valores diarios con el criterio OMM-N.º 488 de completitud (>= 18 horas válidas).

Cada fila diaria pasa el mismo control de calidad que el resto de la ingesta
(`validar_registro_wmo488`). Las filas que no lo pasan se informan con su motivo.
"""
from __future__ import annotations

import csv
import io
import math
import re
import unicodedata
from collections import defaultdict
from datetime import date, datetime
from typing import Any, Dict, List, Optional

import pandas as pd

MIN_HOURS_PER_DAY = 18  # OMM-N.º 488: >= 75 % de 24 h
MAX_MATCH_DISTANCE_KM = 5.0

# Códigos que el portal publica con un identificador distinto al del catálogo histórico.
# Verificados con las coordenadas y el distrito de cada exportación (dic. 2026).
CODE_ALIASES: Dict[str, str] = {
    "156211": "000666",    # VILCASHUAMAN (CO) -> Vilcashuamán
    "4729D600": "000665",  # PAMPA CANGALLO (EMA) -> Los Morochucos (automática)
}


def _normalize(text: Any) -> str:
    value = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode("ascii")
    return " ".join(value.upper().replace(":", " ").split())


def parse_number(value: Any, *, trace: bool = False) -> Optional[float]:
    """Número del portal: 'S/D' y vacíos -> None; 'T' (trazas) -> 0.05 mm; '.8' -> 0.8."""
    text = str(value if value is not None else "").strip().upper()
    if text in {"", "S/D", "SD", "-", "--", "---", "NONE"}:
        return None
    if text == "T":
        return 0.05 if trace else None
    try:
        number = float(text.replace(",", "."))
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def _dms_to_decimal(text: str) -> Optional[float]:
    """'13°33'42.61''' -> -13.5618 (todas las coordenadas del portal son S / W)."""
    parts = re.findall(r"[\d.]+", text or "")
    if not parts:
        return None
    degrees = float(parts[0])
    minutes = float(parts[1]) if len(parts) > 1 else 0.0
    seconds = float(parts[2]) if len(parts) > 2 else 0.0
    return -(degrees + minutes / 60.0 + seconds / 3600.0)


def _parse_date(text: str) -> Optional[date]:
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(text.strip(), fmt).date()
        except ValueError:
            continue
    return None


def _metadata(rows: List[List[str]]) -> Dict[str, Any]:
    meta: Dict[str, Any] = {}
    for row in rows[:6]:
        cells = [cell.strip() for cell in row]
        joined = " ".join(cells)
        if _normalize(joined).startswith("ESTACION"):
            meta["nombre"] = joined.split(":", 1)[-1].strip()
        for index, cell in enumerate(cells[:-1]):
            key = _normalize(cell)
            value = cells[index + 1]
            if key == "DEPARTAMENTO":
                meta["departamento"] = value
            elif key == "PROVINCIA":
                meta["provincia"] = value
            elif key == "DISTRITO":
                meta["distrito"] = value
            elif key == "LATITUD":
                meta["lat"] = _dms_to_decimal(value)
            elif key == "LONGITUD":
                meta["lon"] = _dms_to_decimal(value)
            elif key == "ALTITUD":
                meta["altitud_m"] = parse_number(re.sub(r"[^\d.]", "", value))
            elif key == "TIPO":
                meta["tipo"] = value
            elif key == "CODIGO":
                meta["codigo"] = value
    return meta


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def match_station(meta: Dict[str, Any], stations: pd.DataFrame) -> Dict[str, Any]:
    """Empareja la estación del CSV con el catálogo: código, alias verificado o cercanía."""
    code = str(meta.get("codigo") or "").strip()
    ids = set(stations["estacion_id"].astype(str).str.zfill(6))
    if code.isdigit() and code.zfill(6) in ids:
        return {"estacion_id": code.zfill(6), "regla": "codigo"}
    if code in CODE_ALIASES and CODE_ALIASES[code] in ids:
        return {"estacion_id": CODE_ALIASES[code], "regla": "alias_verificado"}
    lat, lon = meta.get("lat"), meta.get("lon")
    if lat is not None and lon is not None:
        best = None
        for _, station in stations.iterrows():
            distance = _haversine_km(lat, lon, float(station["lat"]), float(station["lon"]))
            same_province = _normalize(station.get("provincia")) == _normalize(meta.get("provincia"))
            if same_province and distance <= MAX_MATCH_DISTANCE_KM and (best is None or distance < best[0]):
                best = (distance, str(station["estacion_id"]).zfill(6))
        if best:
            return {"estacion_id": best[1], "regla": f"cercania_{best[0]:.1f}km"}
    return {"estacion_id": None, "regla": "sin_coincidencia"}


def _header_index(rows: List[List[str]]) -> int:
    for index, row in enumerate(rows):
        if row and _normalize(row[0]).startswith("ANO / MES / DIA"):
            return index
    raise ValueError("No se encontró la cabecera 'AÑO / MES / DÍA': no parece un CSV del portal SENAMHI.")


def _daily_rows(rows: List[List[str]], start: int) -> List[Dict[str, Any]]:
    records = []
    for row in rows[start:]:
        if not row or not row[0].strip():
            continue
        day = _parse_date(row[0])
        if day is None:
            continue
        cells = (row + [""] * 5)[:5]
        records.append(
            {
                "fecha": day,
                "tmax_c": parse_number(cells[1]),
                "tmin_c": parse_number(cells[2]),
                "hr_pct": parse_number(cells[3]),
                "pp_mm": parse_number(cells[4], trace=True),
                "horas_validas": None,
            }
        )
    return records


def _hourly_to_daily(rows: List[List[str]], start: int) -> List[Dict[str, Any]]:
    by_day: Dict[date, List[Dict[str, Optional[float]]]] = defaultdict(list)
    for row in rows[start:]:
        if len(row) < 5:
            continue
        day = _parse_date(row[0])
        if day is None:
            continue
        by_day[day].append(
            {
                "t": parse_number(row[2]),
                "pp": parse_number(row[3], trace=True),
                "hr": parse_number(row[4]),
            }
        )
    records = []
    for day in sorted(by_day):
        hours = by_day[day]
        temps = [h["t"] for h in hours if h["t"] is not None]
        pps = [h["pp"] for h in hours if h["pp"] is not None]
        hrs = [h["hr"] for h in hours if h["hr"] is not None]
        complete = len(temps) >= MIN_HOURS_PER_DAY and len(pps) >= MIN_HOURS_PER_DAY
        records.append(
            {
                "fecha": day,
                "tmax_c": round(max(temps), 1) if complete else None,
                "tmin_c": round(min(temps), 1) if complete else None,
                "hr_pct": round(sum(hrs) / len(hrs), 1) if complete and hrs else None,
                "pp_mm": round(sum(pps), 1) if complete else None,
                "horas_validas": len(temps),
            }
        )
    return records


def parse_senamhi_csv(text: str, stations: pd.DataFrame) -> Dict[str, Any]:
    """Convierte un CSV del portal en registros diarios listos para `ingest_senamhi_batch`."""
    from app.services.weather_ingestion import validar_registro_wmo488

    rows = list(csv.reader(io.StringIO(text.lstrip("﻿"))))
    meta = _metadata(rows)
    header = _header_index(rows)
    header_cells = [_normalize(cell) for cell in rows[header]]
    hourly = len(header_cells) > 1 and header_cells[1] == "HORA"
    data_start = header + 1
    if not hourly and data_start < len(rows) and _normalize(" ".join(rows[data_start])).startswith("MAX"):
        data_start += 1  # sub-cabecera MAX, MIN, TOTAL
    daily = _hourly_to_daily(rows, data_start) if hourly else _daily_rows(rows, data_start)

    match = match_station(meta, stations)
    valid: List[Dict[str, Any]] = []
    rejected: List[Dict[str, Any]] = []
    for record in daily:
        reason = None
        if record["horas_validas"] is not None and record["horas_validas"] < MIN_HOURS_PER_DAY:
            reason = f"Solo {record['horas_validas']} h válidas (mínimo {MIN_HOURS_PER_DAY})"
        elif record["tmax_c"] is None or record["tmin_c"] is None:
            reason = "Temperatura máxima o mínima sin dato (S/D)"
        elif record["pp_mm"] is None:
            reason = "Precipitación sin dato (S/D)"
        elif not validar_registro_wmo488(record["tmin_c"], record["tmax_c"], record["pp_mm"], record["hr_pct"]):
            reason = "No supera el control físico OMM-488"
        if reason:
            rejected.append({"fecha": record["fecha"].isoformat(), "motivo": reason})
            continue
        valid.append(
            {
                "estacion_id": match["estacion_id"],
                "fecha": record["fecha"],
                "tmin_c": record["tmin_c"],
                "tmax_c": record["tmax_c"],
                "pp_mm": record["pp_mm"],
                "hr_pct": record["hr_pct"],
                "fuente": "SENAMHI_REAL",
            }
        )
    return {
        "estacion_csv": meta,
        "formato": "EMA_HORARIA" if hourly else "CONVENCIONAL_DIARIA",
        "estacion_id": match["estacion_id"],
        "regla_emparejamiento": match["regla"],
        "registros_validos": valid,
        "rechazados": rejected,
    }
