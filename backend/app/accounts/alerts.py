"""
Alertas por parcela.

Para cada parcela activa:
1. Etapa del cultivo: grados-día desde la fecha de siembra con la temperatura media típica de la
   estación SENAMHI de referencia llevada a la altitud de la parcela (-0.65 °C/100 m). Sin fecha
   de siembra se usa la etapa más sensible del cultivo (criterio conservador).
2. Umbrales de helada de esa etapa (Tabla 4: alerta y daño).
3. Ensamble multimodelo calibrado (ECMWF IFS y AIFS, NOAA GEFS, ECCC GEPS, UKMO; 172 escenarios)
   en el punto exacto y a la altitud de la parcela:
   probabilidad de que la mínima de los próximos 3 días no supere cada umbral.
4. Nivel (escala única de 4 niveles):
   CRÍTICO  si P(Tmin <= daño) >= 50 %
   ALTO     si P(Tmin <= daño) >= 25 % o P(Tmin <= alerta) >= 60 %
   MODERADO si P(Tmin <= alerta) >= 30 %
5. Siembra reciente (hasta 30 días) y semana próxima casi sin lluvia: riesgo de perder la
   germinación (MODERADO; ALTO si incluso el escenario más húmedo trae menos de 5 mm).

Cada alerta se envía una sola vez por parcela, peligro, fecha, canal y nivel (si el nivel sube,
se vuelve a enviar). Un correo por usuario y ejecución agrupa todas sus parcelas.
Si el servidor estaba apagado a la hora programada (p. ej. por un despliegue), el envío se
recupera al arrancar.
"""
from __future__ import annotations

import asyncio
import html
import logging
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import and_, select
from sqlalchemy.exc import IntegrityError

from app.accounts import db
from app.accounts.notifications import layout, send_email, send_sms
from app.accounts.security import new_link_token
from app.core.config import settings
from app.services import climatology
from app.services.agro_physics import CROP_CONFIG, crop_threshold_profile
from app.services.ensemble_forecast import fetch_district_ensemble
from app.services.risk_scale import NIVELES, RISK_SCALE

logger = logging.getLogger("agroalerta.alerts")
LIMA_TZ = ZoneInfo("America/Lima")
LAPSE_C_PER_M = -0.0065
HORIZON_DAYS = 3
RECENT_SOWING_DAYS = 30

CROP_NAMES = {key: cfg["nombre"].split(" (")[0] for key, cfg in CROP_CONFIG.items()}

FROST_ACTIONS = {
    "MODERADO": [
        "Revisa el pronóstico de la tarde antes de decidir labores.",
        "Si tienes riego, riega ligeramente la tarde anterior: el suelo húmedo guarda más calor.",
    ],
    "ALTO": [
        "Riega ligeramente la tarde anterior a la noche fría.",
        "Cubre almácigos y plantas pequeñas con paja, mantas o plástico antes del anochecer.",
        "En papa, un buen aporque protege los brotes y tubérculos.",
    ],
    "CRITICO": [
        "Riega la tarde anterior y cubre almácigos y plantas sensibles antes del anochecer.",
        "Si el cultivo está por cosecharse, considera adelantar la cosecha.",
        "Coordina con tu comunidad y la agencia agraria; registra los daños para el seguro agrario.",
    ],
}
DRY_ACTIONS = [
    "Si aún no siembras, espera a que vuelva la lluvia.",
    "Si ya sembraste y tienes riego, da un riego de auxilio para asegurar la germinación.",
    "Conserva la humedad: evita remover el suelo y usa cobertura (rastrojo, paja).",
]


def now_lima() -> datetime:
    return datetime.now(LIMA_TZ).replace(tzinfo=None)


def _reference_station(ubigeo: Optional[str], lat: float, lon: float) -> Optional[str]:
    location = climatology.get_location(ubigeo) if ubigeo else None
    if location and location.get("estacion_referencia"):
        return location["estacion_referencia"]
    stations = [(sid, climatology.get_location(sid)) for sid in ("000664", "000665", "000666", "000742", "000743")]
    stations = [(sid, loc) for sid, loc in stations if loc]
    if not stations:
        return None
    return min(stations, key=lambda item: (item[1]["lat"] - lat) ** 2 + (item[1]["lon"] - lon) ** 2)[0]


def accumulated_gdd(crop: str, sowing: Optional[date], today: date, altitude_m: float, station_id: Optional[str]) -> Optional[float]:
    if sowing is None or sowing > today or station_id is None:
        return None
    station = climatology.station(station_id) or {}
    tmean = station.get("tmedia_dia_c")
    if not tmean:
        return None
    cfg = CROP_CONFIG[crop]
    offset = LAPSE_C_PER_M * (altitude_m - float(station.get("altitud_m") or altitude_m))
    gdd = 0.0
    day = sowing
    while day < today:
        t = tmean[min(day.timetuple().tm_yday, 365) - 1] + offset
        gdd += max(0.0, min(t, cfg["t_upper"]) - cfg["t_base"])
        day += timedelta(days=1)
    return round(gdd, 0)


def frost_level(p_alert: Optional[float], p_damage: Optional[float]) -> str:
    a, d = p_alert or 0.0, p_damage or 0.0
    if d >= 50:
        return "CRITICO"
    if d >= 25 or a >= 60:
        return "ALTO"
    if a >= 30:
        return "MODERADO"
    return "BAJO"


def evaluate_parcel(parcel: Dict[str, Any], today: Optional[date] = None) -> Dict[str, Any]:
    """Estado actual de una parcela: etapa, umbrales y eventos de los próximos días."""
    today = today or now_lima().date()
    station_id = _reference_station(parcel.get("ubigeo"), parcel["lat"], parcel["lon"])
    gdd = accumulated_gdd(parcel["cultivo"], parcel.get("fecha_siembra"), today, parcel["altitud_m"], station_id)
    profile = crop_threshold_profile(parcel["cultivo"], gdd)
    thresholds = (float(profile["umbral_helada_c"]), float(profile["umbral_dano_c"]))
    calibration = climatology.monthly_calibration(parcel["ubigeo"]) if parcel.get("ubigeo") else {}
    forecast = fetch_district_ensemble(parcel["lat"], parcel["lon"], parcel["altitud_m"], calibration, None, thresholds, station_id)

    events: List[Dict[str, Any]] = []
    upcoming = [d for d in forecast["dias"] if date.fromisoformat(d["fecha"]) > today][:HORIZON_DAYS]
    for day in upcoming:
        frost = day["helada"]
        p_alert = frost.get("prob_tmin_le_umbral_cultivo_pct")
        p_damage = frost.get("prob_tmin_le_dano_cultivo_pct")
        level = frost_level(p_alert, p_damage)
        events.append({
            "peligro": "helada",
            "fecha": day["fecha"],
            "nivel": level,
            "prob_alerta_pct": p_alert,
            "prob_dano_pct": p_damage,
            "tmin_p50_c": frost.get("tmin_p50_c"),
            "tmin_p10_c": frost.get("tmin_p10_c"),
            "acciones": FROST_ACTIONS.get(level, []),
        })

    sowing = parcel.get("fecha_siembra")
    week = forecast["acumulados"][0] if forecast.get("acumulados") else None
    if sowing and week and -7 <= (today - sowing).days <= RECENT_SOWING_DAYS:
        p50, p90 = week.get("mm_p50") or 0.0, week.get("mm_p90") or 0.0
        level = "ALTO" if p90 < 5 else "MODERADO" if p50 < 5 and (week.get("prob_ge_20mm_pct") or 0) < 20 else "BAJO"
        events.append({
            "peligro": "sequia_siembra",
            "fecha": week["desde"],
            "nivel": level,
            "lluvia_semana_mm_p50": p50,
            "lluvia_semana_mm_p90": p90,
            "acciones": DRY_ACTIONS if level != "BAJO" else [],
        })

    worst = max((e["nivel"] for e in events), key=NIVELES.index, default="BAJO")
    return {
        "parcela_id": parcel["id"],
        "fecha_evaluacion": today.isoformat(),
        "cultivo": CROP_NAMES.get(parcel["cultivo"], parcel["cultivo"]),
        "gdd_acumulado": gdd,
        "etapa": profile["etapa_referencia"],
        "criterio_etapa": profile["criterio_umbral"],
        "umbral_alerta_c": thresholds[0],
        "umbral_dano_c": thresholds[1],
        "estacion_referencia": station_id,
        "nivel": worst,
        "color": RISK_SCALE[worst]["color_hex"],
        "eventos": events,
        "fuente": forecast.get("fuente"),
        "generado_utc": forecast.get("generado_utc"),
    }


# ---------------------------------------------------------------------------
# Despacho
# ---------------------------------------------------------------------------
WEEKDAYS_ES = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")


def spanish_day(iso: str) -> str:
    """'2026-12-15' -> 'martes 15/12' (sin depender del idioma del servidor)."""
    d = date.fromisoformat(iso)
    return f"{WEEKDAYS_ES[d.weekday()]} {d.day:02d}/{d.month:02d}"


HAZARD_NAMES = {"helada": "Helada", "sequia_siembra": "Pocas lluvias tras la siembra"}


def _render_email(user: Dict[str, Any], items: List[Dict[str, Any]], unsubscribe_url: str) -> tuple[str, str, str]:
    worst = max((event["nivel"] for _, _, event in items), key=NIVELES.index)
    spec = RISK_SCALE[worst]
    level_word = {"MODERADO": "moderado", "ALTO": "alto", "CRITICO": "crítico"}.get(worst, worst.lower())
    subject = f"Alerta de nivel {level_word}: " + (
        "helada en tu parcela" if any(e["peligro"] == "helada" for _, _, e in items) else "pocas lluvias tras la siembra"
    )
    blocks_html, lines = [], []
    for parcel, status, event in items:
        espec = RISK_SCALE[event["nivel"]]
        day = spanish_day(event["fecha"])
        if event["peligro"] == "helada":
            what = (
                f"Probabilidad de que la temperatura baje de {status['umbral_alerta_c']} °C (umbral de alerta de "
                f"{CROP_NAMES.get(parcel['cultivo']).lower()} en {status['etapa'].lower()}): "
                f"<strong>{event['prob_alerta_pct']} %</strong>. De bajar de {status['umbral_dano_c']} °C (daño): "
                f"<strong>{event['prob_dano_pct']} %</strong>. Mínima más probable: {event['tmin_p50_c']} °C."
            )
            text_what = (
                f"Prob. de bajar de {status['umbral_alerta_c']} °C: {event['prob_alerta_pct']} %; "
                f"de {status['umbral_dano_c']} °C (daño): {event['prob_dano_pct']} %. Mínima probable {event['tmin_p50_c']} °C."
            )
        else:
            what = (
                f"Lluvia probable en la semana: <strong>{event['lluvia_semana_mm_p50']} mm</strong> "
                f"(escenario húmedo: {event['lluvia_semana_mm_p90']} mm). La semilla puede secarse."
            )
            text_what = f"Lluvia probable en la semana: {event['lluvia_semana_mm_p50']} mm."
        actions = "".join(f"<li>{html.escape(a)}</li>" for a in event["acciones"])
        blocks_html.append(
            f"""<div style="border-left:6px solid {espec['color_hex']};padding:8px 12px;margin:12px 0;background:#f8faf7">
<p style="margin:0;font-size:12px;font-weight:bold;color:#3d4a3d">NIVEL {html.escape(event['nivel'])} · {html.escape(HAZARD_NAMES[event['peligro']]).upper()} · {html.escape(day)}</p>
<p style="margin:4px 0 0;font-size:16px;font-weight:bold">{html.escape(parcel['nombre'])} · {html.escape(CROP_NAMES.get(parcel['cultivo'], ''))} · {html.escape(parcel.get('distrito') or '')}</p>
<p style="margin:6px 0 0;font-size:14px;line-height:20px">{what}</p>
<ul style="margin:8px 0 0;padding-left:18px;font-size:14px;line-height:20px">{actions}</ul></div>"""
        )
        lines.append(f"- NIVEL {event['nivel']} · {HAZARD_NAMES[event['peligro']]} · {day} · {parcel['nombre']}: {text_what}")
        lines.extend(f"    · {a}" for a in event["acciones"])

    app_url = settings.public_app_url.rstrip("/")
    body = (
        f"<h1 style='font-size:22px;margin:0'>Hola {html.escape(user['nombre'].split(' ')[0])},</h1>"
        f"<p style='font-size:15px;line-height:22px'>El pronóstico de 5 modelos (Unión Europea, EE. UU., Canadá y "
        f"Reino Unido; 172 escenarios, corregidos con SENAMHI) indica riesgo <strong>{html.escape(worst)}</strong> en tus parcelas. {html.escape(spec['accion'])}</p>"
        + "".join(blocks_html)
        + f"<p style='font-size:14px'><a href='{app_url}/mis-parcelas' style='color:#0b57d0;font-weight:bold'>Ver el detalle de tus parcelas</a></p>"
    )
    footer = (
        "Recibes este correo porque registraste parcelas en AgroAlerta Ayacucho y aceptaste recibir alertas. "
        "Es información de apoyo; ante emergencias sigue los avisos oficiales de SENAMHI y de tu municipalidad. "
        f"<a href='{app_url}/mis-parcelas' style='color:#0b57d0'>Cambiar preferencias</a> · "
        f"<a href='{unsubscribe_url}' style='color:#0b57d0'>Dejar de recibir alertas</a>"
    )
    text = (
        f"Hola {user['nombre'].split(' ')[0]},\n\nRiesgo {worst} en tus parcelas. {spec['accion']}\n\n"
        + "\n".join(lines)
        + f"\n\nDetalle: {app_url}/mis-parcelas\nDejar de recibir alertas: {unsubscribe_url}\n"
    )
    return subject, layout(subject, body, footer), text


def _already_sent(conn, parcel_id: str, event: Dict[str, Any], channel: str) -> bool:
    row = conn.execute(
        select(db.deliveries.c.id).where(
            and_(
                db.deliveries.c.parcela_id == parcel_id,
                db.deliveries.c.peligro == event["peligro"],
                db.deliveries.c.fecha_evento == date.fromisoformat(event["fecha"]),
                db.deliveries.c.canal == channel,
                db.deliveries.c.nivel == event["nivel"],
                db.deliveries.c.estado.in_(["enviado", "simulado"]),
            )
        )
    ).first()
    return row is not None


def _record(conn, parcel_id: str, user_id: str, event: Dict[str, Any], channel: str, result: Dict[str, Any]) -> None:
    try:
        with conn.begin_nested():
            conn.execute(db.deliveries.insert().values(
                parcela_id=parcel_id,
                usuario_id=user_id,
                fecha_evento=date.fromisoformat(event["fecha"]),
                peligro=event["peligro"],
                nivel=event["nivel"],
                canal=channel,
                estado=result["estado"],
                id_proveedor=result.get("id_proveedor"),
                detalle=result.get("detalle"),
                creado_en=now_lima(),
            ))
    except IntegrityError:
        conn.execute(
            db.deliveries.update()
            .where(and_(
                db.deliveries.c.parcela_id == parcel_id,
                db.deliveries.c.peligro == event["peligro"],
                db.deliveries.c.fecha_evento == date.fromisoformat(event["fecha"]),
                db.deliveries.c.canal == channel,
                db.deliveries.c.nivel == event["nivel"],
            ))
            .values(estado=result["estado"], id_proveedor=result.get("id_proveedor"), detalle=result.get("detalle"), creado_en=now_lima())
        )


def unsubscribe_links(conn, user_id: str) -> tuple[str, str]:
    """(enlace visible en la web, URL de baja en un clic para la cabecera List-Unsubscribe, RFC 8058)."""
    token, token_hash = new_link_token()
    conn.execute(db.link_tokens.insert().values(
        hash=token_hash, usuario_id=user_id, proposito="baja",
        expira_en=now_lima() + timedelta(days=60), creado_en=now_lima(),
    ))
    web = f"{settings.public_app_url.rstrip('/')}/baja?token={token}"
    one_click = f"{settings.public_api_url.rstrip('/')}/api/v1/cuenta/baja?token={token}" if settings.public_api_url else None
    return web, one_click


def dispatch_alerts(today: Optional[date] = None) -> Dict[str, Any]:
    """Evalúa todas las parcelas activas y envía las alertas nuevas. Devuelve un resumen."""
    if not db.is_ready():
        return {"estado": "SIN_BD", "detalle": "La base de datos de cuentas no está disponible"}
    today = today or now_lima().date()
    summary = {"estado": "OK", "usuarios": 0, "parcelas": 0, "correos": 0, "sms": 0, "fallidos": 0, "errores_pronostico": 0}
    engine = db.get_engine()
    with engine.begin() as conn:
        users = conn.execute(
            select(db.users).where(and_(
                db.users.c.activo.is_(True),
                db.users.c.email_verificado_en.is_not(None),
                db.users.c.acepta_alertas_en.is_not(None),
            ))
        ).mappings().all()
    for user in users:
        with engine.begin() as conn:
            parcels = conn.execute(
                select(db.parcels).where(and_(db.parcels.c.usuario_id == user["id"], db.parcels.c.activa.is_(True)))
            ).mappings().all()
        if not parcels:
            continue
        summary["usuarios"] += 1
        min_rank = NIVELES.index(user["nivel_minimo"]) if user["nivel_minimo"] in NIVELES else 1
        pending_email: List[tuple] = []
        pending_sms: List[tuple] = []
        with engine.begin() as conn:
            for row in parcels:
                parcel = dict(row)
                summary["parcelas"] += 1
                try:
                    status = evaluate_parcel(parcel, today)
                except Exception:
                    logger.exception("No se pudo evaluar la parcela %s", parcel["id"])
                    summary["errores_pronostico"] += 1
                    continue
                for event in status["eventos"]:
                    if NIVELES.index(event["nivel"]) < max(min_rank, 1):
                        continue
                    if user["notificar_email"] and not _already_sent(conn, parcel["id"], event, "email"):
                        pending_email.append((parcel, status, event))
                    if (
                        user["notificar_sms"] and user.get("telefono")
                        and NIVELES.index(event["nivel"]) >= 2
                        and not _already_sent(conn, parcel["id"], event, "sms")
                    ):
                        pending_sms.append((parcel, status, event))
            if pending_email:
                web_link, one_click = unsubscribe_links(conn, user["id"])
                subject, html_body, text_body = _render_email(dict(user), pending_email, web_link)
                result = send_email(user["email"], user["nombre"], subject, html_body, text_body,
                                    unsubscribe_url=one_click, tags=["alerta-parcela"])
                for parcel, _, event in pending_email:
                    _record(conn, parcel["id"], user["id"], event, "email", result)
                summary["correos" if result["estado"] != "fallido" else "fallidos"] += 1
            for parcel, status, event in pending_sms:
                day = spanish_day(event["fecha"])
                text = (
                    f"AgroAlerta: {HAZARD_NAMES[event['peligro']]} NIVEL {event['nivel']} el {day} en "
                    f"{parcel['nombre']}. {(event['acciones'] or [''])[0]}"
                )
                result = send_sms(user["telefono"], text)
                _record(conn, parcel["id"], user["id"], event, "sms", result)
                summary["sms" if result["estado"] != "fallido" else "fallidos"] += 1
    return summary


ALERT_RUN_TIMES = ((7, 45), (17, 0))  # tras la sincronización de la mañana y antes de la noche fría


LAST_RUN_KEY = "ultimo_despacho_alertas"


def _last_slot(now: datetime) -> datetime:
    """Último horario programado que ya pasó (hoy o ayer)."""
    slots = [now.replace(hour=h, minute=m, second=0, microsecond=0) for h, m in ALERT_RUN_TIMES]
    past = [t for t in slots if t <= now]
    return max(past) if past else max(slots) - timedelta(days=1)


def _read_last_run() -> Optional[datetime]:
    if not db.is_ready():
        return None
    with db.get_engine().connect() as conn:
        row = conn.execute(select(db.cache_entries.c.generado_en).where(db.cache_entries.c.clave == LAST_RUN_KEY)).first()
    return row[0].replace(tzinfo=LIMA_TZ) if row else None


def _write_last_run(when: datetime) -> None:
    if not db.is_ready():
        return
    with db.get_engine().begin() as conn:
        conn.execute(db.cache_entries.delete().where(db.cache_entries.c.clave == LAST_RUN_KEY))
        conn.execute(db.cache_entries.insert().values(clave=LAST_RUN_KEY, generado_en=when.replace(tzinfo=None), contenido="{}"))


def missed_run(now: Optional[datetime] = None, last_run: Optional[datetime] = None) -> bool:
    """True si el último horario ya pasó y no hay registro de que se haya despachado después."""
    now = now or datetime.now(LIMA_TZ)
    slot = _last_slot(now)
    # Solo se recupera dentro de las 8 h siguientes: un aviso más viejo ya no sirve.
    return (last_run is None or last_run < slot) and now - slot <= timedelta(hours=8)


def _run_dispatch() -> Dict[str, Any]:
    result = dispatch_alerts()
    if result.get("estado") == "OK":
        _write_last_run(datetime.now(LIMA_TZ))
    return result


async def alerts_scheduler_loop() -> None:
    """Despacha alertas por parcela dos veces al día (America/Lima) y recupera el envío perdido al arrancar."""
    await asyncio.sleep(20)
    try:
        if missed_run(last_run=await asyncio.to_thread(_read_last_run)):
            logger.info("Recuperando el despacho de alertas no realizado: %s", await asyncio.to_thread(_run_dispatch))
    except Exception:
        logger.exception("Falló la recuperación del despacho de alertas")
    while True:
        now = datetime.now(LIMA_TZ)
        candidates = []
        for hour, minute in ALERT_RUN_TIMES:
            target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if target <= now:
                target += timedelta(days=1)
            candidates.append(target)
        target = min(candidates)
        await asyncio.sleep((target - now).total_seconds())
        try:
            result = await asyncio.to_thread(_run_dispatch)
            logger.info("Despacho de alertas por parcela: %s", result)
        except Exception:
            logger.exception("Falló el despacho de alertas por parcela")
