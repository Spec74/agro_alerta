"""
Trabajador automatizado con Playwright headless para extracción resiliente de SENAMHI.

Diseñado para ejecutarse desde GitHub Actions (fuera del contenedor de Railway)
con el fin de superar desafíos WAF / Cloudflare Turnstile sin consumir memoria RAM
en el servidor API. Extrae tablas diarias en codificación latin-1 de las 5 estaciones
núcleo de la Dirección Zonal 11 Ayacucho, aplica control de calidad OMM-N.º 488
y envía lotes autenticados (X-Sync-Key) a POST /api/v1/ingest/batch.
"""
from __future__ import annotations

import argparse
import logging
import math
import os
import re
import sys
import unicodedata
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

import httpx
from bs4 import BeautifulSoup

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("agroalerta.senamhi_playwright")

LIMA_TZ = ZoneInfo("America/Lima")
SENAMHI_BASE_URL = "https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/_dato_esta_tipo02.php"
SENAMHI_PORTAL_URL = "https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/"

ESTACIONES_AYACUCHO = (
    "000664",  # Wayllapampa (Huamanga, 2470 m)
    "000665",  # Los Morochucos (Cangallo, 3330 m)
    "000666",  # Vilcashuamán (Vilcas Huamán, 3490 m)
    "000742",  # Puquio (Lucanas, 3215 m)
    "000743",  # Coracora (Parinacochas, 3175 m)
)


def _parse_float_senamhi(val: Any) -> Optional[float]:
    if val is None:
        return None
    clean = str(val).strip().upper()
    if clean in ("", "S/D", "SD", "-", "--", "---", "—", "–", "NONE", "NULL", "N/A", "ND"):
        return None
    if clean == "T":
        return 0.05
    clean = clean.replace(",", ".")
    clean = re.sub(r"[^0-9.\-]", "", clean)
    try:
        parsed = float(clean)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def _parse_timestamp(value: str) -> Optional[datetime]:
    clean = re.sub(r"\s+", " ", value.strip())
    if not clean:
        return None
    try:
        parsed = datetime.fromisoformat(clean.replace("Z", "+00:00"))
    except ValueError:
        parsed = None
        for fmt in (
            "%d/%m/%Y %H:%M:%S",
            "%d-%m-%Y %H:%M:%S",
            "%d/%m/%Y %H:%M",
            "%d-%m-%Y %H:%M",
            "%Y-%m-%d",
            "%d/%m/%Y",
            "%d-%m-%Y",
            "%d/%m/%y",
        ):
            try:
                parsed = datetime.strptime(clean, fmt)
                break
            except ValueError:
                continue
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=LIMA_TZ)
    return parsed.astimezone(LIMA_TZ)


def _normalize_header(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_text = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", "", ascii_text.lower())


def validar_wmo488(
    tmin: Optional[float],
    tmax: Optional[float],
    pp: Optional[float],
    hr: Optional[float],
) -> bool:
    if tmin is None or tmax is None or pp is None:
        return False
    if not all(math.isfinite(v) for v in (tmin, tmax, pp)):
        return False
    if not (-25.0 <= tmin <= 45.0) or not (-25.0 <= tmax <= 45.0):
        return False
    if tmin >= tmax:
        return False
    if pp < 0.0:
        return False
    if hr is not None and (not math.isfinite(hr) or not (0.0 <= hr <= 100.0)):
        return False
    return True


def parse_senamhi_html(estacion_id: str, html: str) -> List[Dict[str, Any]]:
    """Parsea tablas diarias y horarias del portal SENAMHI bajo criterios OMM-N.º 488."""
    soup = BeautifulSoup(html, "html.parser")
    daily_records: List[Dict[str, Any]] = []
    hourly_records: Dict[date, Dict[datetime, Dict[str, Optional[float]]]] = {}

    for table in soup.find_all("table"):
        col_idx: Dict[str, int] = {"fecha": 0, "tmax": 1, "tmin": 2, "hr": 3, "pp": 4}
        hourly_temp_idx: Optional[int] = None
        has_header = False
        has_daily_temps = False

        for row in table.find_all("tr"):
            cells = row.find_all(["td", "th"], recursive=False)
            if not cells:
                continue
            values = [cell.get_text(" ", strip=True) for cell in cells]
            if row.find("th", recursive=False):
                has_header = True
                found_tmax = False
                found_tmin = False
                normalized = [_normalize_header(v) for v in values]
                for idx, header in enumerate(normalized):
                    if header in ("fecha", "date", "datetime", "fechahora", "dia"):
                        col_idx["fecha"] = idx
                    elif any(tok in header for tok in ("tmax", "tempmax", "temperaturamax", "maxima")):
                        col_idx["tmax"] = idx
                        found_tmax = True
                    elif any(tok in header for tok in ("tmin", "tempmin", "temperaturamin", "minima")):
                        col_idx["tmin"] = idx
                        found_tmin = True
                    elif header.startswith("hr") or header in ("humedad", "humedadrelativa", "hrmedia") or "humedadrelativa" in header:
                        col_idx["hr"] = idx
                    elif header in ("pp", "ppmm", "pp24h", "ppdiaria") or "precipit" in header or "lluvia" in header:
                        col_idx["pp"] = idx
                    elif header in ("t", "temperatura", "temp", "temperaturac", "t2m", "t2mc"):
                        hourly_temp_idx = idx
                has_daily_temps = found_tmax and found_tmin
                continue

            if not row.find("td", recursive=False):
                continue
            ts_idx = col_idx["fecha"]
            if ts_idx >= len(values):
                continue
            ts = _parse_timestamp(values[ts_idx])
            if ts is None:
                continue

            pp = _parse_float_senamhi(values[col_idx["pp"]]) if col_idx["pp"] < len(values) else None
            hr = _parse_float_senamhi(values[col_idx["hr"]]) if col_idx["hr"] < len(values) else None

            if has_daily_temps or not has_header:
                if col_idx["tmax"] >= len(values) or col_idx["tmin"] >= len(values):
                    continue
                tmax = _parse_float_senamhi(values[col_idx["tmax"]])
                tmin = _parse_float_senamhi(values[col_idx["tmin"]])
                if validar_wmo488(tmin, tmax, pp, hr):
                    daily_records.append(
                        {
                            "estacion_id": estacion_id.zfill(6),
                            "fecha": ts.date().isoformat(),
                            "tmin_c": round(float(tmin), 2),
                            "tmax_c": round(float(tmax), 2),
                            "pp_mm": round(float(pp), 2),
                            "hr_pct": round(float(hr), 1) if hr is not None else None,
                            "fuente": "SENAMHI_REAL",
                        }
                    )
                continue

            if hourly_temp_idx is None or hourly_temp_idx >= len(values):
                continue
            temp = _parse_float_senamhi(values[hourly_temp_idx])
            if temp is None:
                continue
            hourly_records.setdefault(ts.date(), {})[ts] = {"temperature": temp, "pp": pp, "hr": hr}

    for obs_date, hourly_map in hourly_records.items():
        temps = [v["temperature"] for v in hourly_map.values() if v["temperature"] is not None]
        if len(temps) < 18:
            continue
        pps = [v["pp"] for v in hourly_map.values() if v["pp"] is not None]
        hrs = [v["hr"] for v in hourly_map.values() if v["hr"] is not None]
        if not pps:
            continue
        rec = {
            "estacion_id": estacion_id.zfill(6),
            "fecha": obs_date.isoformat(),
            "tmin_c": round(float(min(temps)), 2),
            "tmax_c": round(float(max(temps)), 2),
            "pp_mm": round(float(sum(pps)), 2),
            "hr_pct": round(float(sum(hrs) / len(hrs)), 1) if hrs else None,
            "fuente": "SENAMHI_REAL",
        }
        if validar_wmo488(rec["tmin_c"], rec["tmax_c"], rec["pp_mm"], rec["hr_pct"]):
            daily_records.append(rec)

    return daily_records


def _recent_months(today: date, lookback_days: int = 29) -> List[str]:
    start = today - timedelta(days=lookback_days)
    months: List[str] = []
    cur = start.replace(day=1)
    end = today.replace(day=1)
    while cur <= end:
        months.append(cur.strftime("%Y%m"))
        cur = (cur.replace(day=28) + timedelta(days=4)).replace(day=1)
    return months


def extract_with_playwright(
    stations: tuple[str, ...] = ESTACIONES_AYACUCHO,
    lookback_days: int = 29,
) -> List[Dict[str, Any]]:
    """Navega el portal SENAMHI usando Chromium headless para superar Cloudflare Turnstile."""
    from playwright.sync_api import sync_playwright

    today = datetime.now(LIMA_TZ).date()
    earliest = today - timedelta(days=lookback_days)
    months = _recent_months(today, lookback_days)
    deduped: Dict[tuple[str, str], Dict[str, Any]] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--disable-blink-features=AutomationControlled", "--no-sandbox"],
        )
        context = browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/131.0.0.0 Safari/537.36"
            ),
            locale="es-PE",
            timezone_id="America/Lima",
        )
        page = context.new_page()
        try:
            logger.info("Inicializando sesión en portal SENAMHI (%s)...", SENAMHI_PORTAL_URL)
            page.goto(SENAMHI_PORTAL_URL, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(2500)
        except Exception as exc:
            logger.warning("No se pudo precalentar la sesión principal de SENAMHI: %s", exc)

        for station_id in stations:
            for ym in months:
                station_found = False
                for estado in ("AUTOMATICA", "REAL", "DIFERIDA"):
                    target_url = (
                        f"{SENAMHI_BASE_URL}?estaciones={station_id}"
                        f"&CBOFiltro={ym}&t_e=M&estado={estado}"
                    )
                    try:
                        resp = page.goto(target_url, wait_until="domcontentloaded", timeout=25000)
                        if resp is None:
                            continue
                        raw_bytes = resp.body()
                        html = raw_bytes.decode("latin-1", errors="replace")
                        if "cf-turnstile" in html.lower() or "challenge-platform" in html.lower():
                            logger.info(
                                "Desafío Cloudflare detectado en %s (%s/%s); esperando resolución...",
                                station_id,
                                ym,
                                estado,
                            )
                            page.wait_for_timeout(5000)
                            html = page.content()

                        records = parse_senamhi_html(station_id, html)
                        valid_in_window = [
                            r
                            for r in records
                            if earliest <= date.fromisoformat(r["fecha"]) <= today
                        ]
                        if valid_in_window:
                            for rec in valid_in_window:
                                deduped[(rec["estacion_id"], rec["fecha"])] = rec
                            logger.info(
                                "Estación %s (%s/%s): %d observaciones válidas extraídas.",
                                station_id,
                                ym,
                                estado,
                                len(valid_in_window),
                            )
                            station_found = True
                            break
                    except Exception as exc:
                        logger.warning(
                            "Error consultando estación %s (%s/%s): %s",
                            station_id,
                            ym,
                            estado,
                            exc,
                        )
                if not station_found:
                    logger.warning("Sin registros parseables de SENAMHI para %s en %s.", station_id, ym)

        browser.close()

    return sorted(deduped.values(), key=lambda r: (r["estacion_id"], r["fecha"]))


def push_batch_to_backend(
    records: List[Dict[str, Any]],
    backend_url: str,
    sync_api_key: str,
) -> Dict[str, Any]:
    endpoint = f"{backend_url.rstrip('/')}/api/v1/ingest/batch"
    headers = {"X-Sync-Key": sync_api_key, "Content-Type": "application/json"}
    with httpx.Client(timeout=60.0) as client:
        resp = client.post(endpoint, json={"records": records}, headers=headers)
        resp.raise_for_status()
        return resp.json()


def main() -> int:
    parser = argparse.ArgumentParser(description="Extracción Playwright SENAMHI -> AgroAlerta API")
    parser.add_argument("--dry-run", action="store_true", help="Extrae y valida sin enviar al backend")
    parser.add_argument("--lookback-days", type=int, default=29, help="Ventana en días (máx. 29)")
    args = parser.parse_args()

    backend_url = os.getenv("RAILWAY_BACKEND_URL", "").strip()
    sync_api_key = os.getenv("SYNC_API_KEY", "").strip()
    if not args.dry_run:
        # Validar secretos ANTES de abrir Chromium: evita minutos de scraping inútil.
        if not backend_url or not sync_api_key:
            logger.error("Faltan variables de entorno RAILWAY_BACKEND_URL o SYNC_API_KEY.")
            return 1
        if not backend_url.startswith(("https://", "http://")):
            logger.error("RAILWAY_BACKEND_URL debe incluir el esquema (https://...).")
            return 1

    records = extract_with_playwright(lookback_days=min(max(args.lookback_days, 1), 29))
    logger.info("Total registros SENAMHI_REAL extraídos y validados (WMO-488): %d", len(records))

    if args.dry_run:
        logger.info("Modo dry-run activo; primeros 5 registros: %s", records[:5])
        return 0

    if not records:
        logger.warning("No se obtuvieron registros SENAMHI_REAL en esta ejecución.")
        return 0

    result = push_batch_to_backend(records, backend_url, sync_api_key)
    logger.info("Respuesta de /api/v1/ingest/batch: %s", result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
