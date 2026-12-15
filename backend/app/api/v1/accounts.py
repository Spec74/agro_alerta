"""
Cuentas de productores, parcelas georreferenciadas y preferencias de alerta.

Seguridad: contraseñas PBKDF2 (OWASP), sesión firmada HMAC, enlaces de un solo uso con hash,
respuestas que no revelan si un correo existe, límite de intentos por IP y por correo.
Privacidad (Ley 29733): consentimiento fechado y versionado, descarga y eliminación de datos,
baja de alertas en un clic.
"""
from __future__ import annotations

import html
import json
import re
import threading
import time
import uuid
from collections import defaultdict, deque
from datetime import date, timedelta
from typing import Any, Deque, Dict, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, delete, func, select, update

from app.accounts import db
from app.accounts.alerts import dispatch_alerts, evaluate_parcel, now_lima
from app.accounts.geo import (
    ELEVATION_SOURCE,
    MAX_VERTICES,
    find_district,
    parse_coordinates,
    polygon_area_ha,
    polygon_centroid,
    polygon_self_intersects,
    search_districts,
    search_places,
    terrain_elevation,
)
from app.accounts.notifications import email_configured, layout, send_email, sms_configured
from app.accounts.security import (
    hash_password,
    issue_session_token,
    new_link_token,
    password_problem,
    password_version,
    read_session_token,
    sha256_hex,
    verify_password,
)
from app.core.config import settings
from app.services.agro_physics import CROP_CONFIG, crop_config_key

router = APIRouter(tags=["Cuentas y parcelas"])

EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[A-Za-z]{2,}$")
PHONE_RE = re.compile(r"^\+51 ?9\d{8}$")
MAX_PARCELS = 20
GENERIC_SENT = "Si el correo está registrado, te enviamos un enlace. Revisa tu bandeja de entrada y spam."


# ---------------------------------------------------------------------------
# Límite de intentos (en memoria, por proceso)
# ---------------------------------------------------------------------------
_attempts: Dict[str, Deque[float]] = defaultdict(deque)
_attempts_lock = threading.Lock()


def _rate_limit(key: str, limit: int, window_s: int) -> None:
    now = time.monotonic()
    with _attempts_lock:
        bucket = _attempts[key]
        while bucket and bucket[0] < now - window_s:
            bucket.popleft()
        if len(bucket) >= limit:
            raise HTTPException(status_code=429, detail="Demasiados intentos. Espera unos minutos e inténtalo de nuevo.")
        bucket.append(now)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    return forwarded.split(",")[0].strip() or (request.client.host if request.client else "desconocido")


# ---------------------------------------------------------------------------
# Esquemas
# ---------------------------------------------------------------------------
def normalize_phone(value: Optional[str]) -> Optional[str]:
    """Celular peruano en formato E.164 (+519XXXXXXXX) o None."""
    if value in (None, ""):
        return None
    compact = value.replace(" ", "").replace("-", "")
    if compact.startswith("9") and len(compact) == 9:
        compact = "+51" + compact
    if not PHONE_RE.match(compact):
        raise ValueError("Celular no válido: usa 9 dígitos de Perú, por ejemplo 987654321")
    return compact


def normalize_crop(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    key = crop_config_key(value)
    if key is None:
        raise ValueError(f"Cultivo no soportado. Opciones: {', '.join(sorted(CROP_CONFIG))}")
    return key


def check_sowing(value: Optional[date]) -> Optional[date]:
    if value is None:
        return None
    today = now_lima().date()
    if value > today + timedelta(days=120) or value < today - timedelta(days=400):
        raise ValueError("La fecha de siembra debe estar entre hace 13 meses y dentro de 4 meses")
    return value


class RegisterIn(BaseModel):
    email: str = Field(..., max_length=254)
    password: str = Field(..., max_length=128)
    nombre: str = Field(..., min_length=2, max_length=120)
    telefono: Optional[str] = Field(None, max_length=20)
    acepta_terminos: bool
    acepta_alertas: bool

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        value = value.strip().lower()
        if not EMAIL_RE.match(value):
            raise ValueError("Correo no válido")
        return value

    @field_validator("telefono")
    @classmethod
    def _phone(cls, value: Optional[str]) -> Optional[str]:
        return normalize_phone(value)


class LoginIn(BaseModel):
    email: str = Field(..., max_length=254)
    password: str = Field(..., max_length=128)


class TokenIn(BaseModel):
    token: str = Field(..., min_length=20, max_length=200)


class EmailIn(BaseModel):
    email: str = Field(..., max_length=254)


class ResetIn(TokenIn):
    password: str = Field(..., max_length=128)


class PreferencesIn(BaseModel):
    nombre: Optional[str] = Field(None, min_length=2, max_length=120)
    telefono: Optional[str] = Field(None, max_length=20)
    notificar_email: Optional[bool] = None
    notificar_sms: Optional[bool] = None
    nivel_minimo: Optional[Literal["MODERADO", "ALTO", "CRITICO"]] = None
    acepta_alertas: Optional[bool] = None

    @field_validator("telefono")
    @classmethod
    def _phone(cls, value: Optional[str]) -> Optional[str]:
        return normalize_phone(value)


class LocationIn(BaseModel):
    """Ubicación: un punto (GPS, mapa o coordenadas) o el contorno dibujado en el mapa."""
    lat: float = Field(..., ge=-18.5, le=0.5)
    lon: float = Field(..., ge=-81.5, le=-68.5)
    precision_m: Optional[float] = Field(None, ge=0, le=10000)
    origen_ubicacion: Literal["gps", "mapa", "manual", "contorno"]
    contorno: Optional[list[list[float]]] = Field(None, description="Vértices [lon, lat] del límite (WGS84)")
    altitud_m: Optional[float] = Field(None, ge=500, le=5500, description="Solo si el productor la conoce; si no, se usa el DEM")
    area_ha: Optional[float] = Field(None, gt=0, le=5000, description="Solo sin contorno: el área declarada")

    @field_validator("contorno")
    @classmethod
    def _ring(cls, value: Optional[list[list[float]]]) -> Optional[list[list[float]]]:
        if value is None:
            return None
        ring = [[float(p[0]), float(p[1])] for p in value if len(p) >= 2]
        if len(ring) > 1 and ring[0] == ring[-1]:
            ring = ring[:-1]
        if not 3 <= len(ring) <= MAX_VERTICES:
            raise ValueError(f"El contorno necesita entre 3 y {MAX_VERTICES} puntos")
        if polygon_self_intersects([tuple(p) for p in ring]):
            raise ValueError("Los bordes del contorno se cruzan; vuelve a dibujarlo siguiendo el borde de la chacra")
        return ring


class ParcelIn(LocationIn):
    nombre: str = Field(..., min_length=2, max_length=80)
    cultivo: str = Field(..., min_length=3, max_length=40)
    fecha_siembra: Optional[date] = None

    @field_validator("cultivo")
    @classmethod
    def _crop(cls, value: str) -> str:
        return normalize_crop(value)

    @field_validator("fecha_siembra")
    @classmethod
    def _sowing(cls, value: Optional[date]) -> Optional[date]:
        return check_sowing(value)


class ParcelPatch(BaseModel):
    nombre: Optional[str] = Field(None, min_length=2, max_length=80)
    cultivo: Optional[str] = Field(None, min_length=3, max_length=40)
    fecha_siembra: Optional[date] = None
    activa: Optional[bool] = None

    @field_validator("cultivo")
    @classmethod
    def _crop(cls, value: Optional[str]) -> Optional[str]:
        return normalize_crop(value)

    @field_validator("fecha_siembra")
    @classmethod
    def _sowing(cls, value: Optional[date]) -> Optional[date]:
        return check_sowing(value)


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------
def _require_db() -> None:
    if not db.is_ready():
        raise HTTPException(status_code=503, detail="El registro de productores no está disponible en este momento.")


def _require_auth_secret() -> None:
    if not settings.auth_secret:
        raise HTTPException(status_code=503, detail="AUTH_SECRET no está configurado en el backend")


def _public_user(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "email": row["email"],
        "nombre": row["nombre"],
        "telefono": row["telefono"],
        "email_verificado": row["email_verificado_en"] is not None,
        "acepta_alertas": row["acepta_alertas_en"] is not None,
        "notificar_email": bool(row["notificar_email"]),
        "notificar_sms": bool(row["notificar_sms"]),
        "nivel_minimo": row["nivel_minimo"],
        "creado_en": row["creado_en"].isoformat(),
        "sms_disponible": sms_configured(),
    }


def _public_parcel(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "nombre": row["nombre"],
        "cultivo": row["cultivo"],
        "cultivo_nombre": CROP_CONFIG[row["cultivo"]]["nombre"].split(" (")[0],
        "fecha_siembra": row["fecha_siembra"].isoformat() if row["fecha_siembra"] else None,
        "lat": row["lat"],
        "lon": row["lon"],
        "precision_m": row["precision_m"],
        "origen_ubicacion": row["origen_ubicacion"],
        "altitud_m": row["altitud_m"],
        "origen_altitud": row["origen_altitud"],
        "ubigeo": row["ubigeo"],
        "distrito": row["distrito"],
        "area_ha": row["area_ha"],
        "origen_area": row.get("origen_area"),
        "contorno": json.loads(row["contorno"])["coordinates"][0] if row.get("contorno") else None,
        "activa": bool(row["activa"]),
        "actualizado_en": row["actualizado_en"].isoformat(),
    }


def _session_payload(user: Dict[str, Any]) -> Dict[str, Any]:
    token = issue_session_token(settings.auth_secret, user["id"], password_version(user["password_hash"]), settings.auth_token_hours)
    return {"token": token, "expira_en_horas": settings.auth_token_hours, "usuario": _public_user(user)}


def _issue_link(conn, user_id: str, purpose: str, hours: int) -> str:
    token, token_hash = new_link_token()
    conn.execute(db.link_tokens.insert().values(
        hash=token_hash, usuario_id=user_id, proposito=purpose,
        expira_en=now_lima() + timedelta(hours=hours), creado_en=now_lima(),
    ))
    return token


def _consume_link(conn, token: str, purpose: str) -> Optional[str]:
    row = conn.execute(select(db.link_tokens).where(db.link_tokens.c.hash == sha256_hex(token))).mappings().first()
    if not row or row["proposito"] != purpose or row["usado_en"] is not None or row["expira_en"] < now_lima():
        return None
    conn.execute(update(db.link_tokens).where(db.link_tokens.c.hash == row["hash"]).values(usado_en=now_lima()))
    return row["usuario_id"]


def _send_link_email(user: Dict[str, Any], purpose: str, token: str) -> None:
    app_url = settings.public_app_url.rstrip("/")
    if purpose == "verificar":
        url = f"{app_url}/verificar?token={token}"
        subject = "Confirma tu correo en AgroAlerta"
        intro = "Confirma tu correo para empezar a recibir alertas de helada y lluvia de tus parcelas."
        button = "Confirmar mi correo"
        note = "El enlace vence en 48 horas."
    else:
        url = f"{app_url}/restablecer?token={token}"
        subject = "Restablece tu contraseña de AgroAlerta"
        intro = "Recibimos un pedido para cambiar tu contraseña."
        button = "Crear una contraseña nueva"
        note = "El enlace vence en 1 hora. Si no lo pediste, ignora este correo: tu contraseña no cambia."
    body = (
        f"<h1 style='font-size:22px;margin:0'>Hola {html.escape(user['nombre'].split(' ')[0])},</h1>"
        f"<p style='font-size:15px;line-height:22px'>{intro}</p>"
        f"<p><a href='{url}' style='display:inline-block;background:#1d6b3a;color:#fff;padding:12px 18px;"
        f"border-radius:8px;font-weight:bold;text-decoration:none'>{button}</a></p>"
        f"<p style='font-size:13px;color:#4b5b4b'>{note}</p>"
    )
    footer = "Si el botón no funciona, copia este enlace en tu navegador: " + html.escape(url)
    send_email(user["email"], user["nombre"], subject, layout(subject, body, footer),
               f"Hola {user['nombre']},\n\n{intro}\n{button}: {url}\n\n{note}\n", tags=[f"cuenta-{purpose}"])


def current_user(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _require_db()
    _require_auth_secret()
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Inicia sesión para continuar", headers={"WWW-Authenticate": "Bearer"})
    payload = read_session_token(settings.auth_secret, authorization.split(" ", 1)[1].strip())
    if not payload:
        raise HTTPException(status_code=401, detail="Tu sesión venció. Vuelve a ingresar.", headers={"WWW-Authenticate": "Bearer"})
    with db.get_engine().begin() as conn:
        user = conn.execute(select(db.users).where(db.users.c.id == payload["sub"])).mappings().first()
    if not user or not user["activo"] or password_version(user["password_hash"]) != payload.get("pv"):
        raise HTTPException(status_code=401, detail="Tu sesión ya no es válida. Vuelve a ingresar.")
    return dict(user)


# ---------------------------------------------------------------------------
# Cuenta
# ---------------------------------------------------------------------------
@router.get("/cuenta/estado")
def accounts_status():
    """Si el registro y los canales de alerta están disponibles (para la interfaz)."""
    return {
        "registro_disponible": db.is_ready() and bool(settings.auth_secret),
        "correo_disponible": email_configured(),
        "sms_disponible": sms_configured(),
        "version_consentimiento": db.CONSENT_VERSION,
        "cultivos": [{"id": key, "nombre": cfg["nombre"].split(" (")[0]} for key, cfg in CROP_CONFIG.items()],
    }


@router.post("/cuenta/registro", status_code=202)
def register(body: RegisterIn, request: Request):
    _require_db()
    _require_auth_secret()
    _rate_limit(f"registro:{_client_ip(request)}", 5, 3600)
    if not body.acepta_terminos:
        raise HTTPException(status_code=422, detail="Debes aceptar el tratamiento de datos para crear la cuenta.")
    problem = password_problem(body.password, body.email)
    if problem:
        raise HTTPException(status_code=422, detail=problem)
    now = now_lima()
    with db.get_engine().begin() as conn:
        existing = conn.execute(select(db.users).where(db.users.c.email == body.email)).mappings().first()
        if existing:
            if existing["email_verificado_en"] is None:
                _send_link_email(dict(existing), "verificar", _issue_link(conn, existing["id"], "verificar", 48))
                wait = _issue_link(conn, existing["id"], "espera", 1)
            else:
                # Cuenta ya verificada: mismo tipo de respuesta, con un código que nunca se resuelve
                # (no revela que el correo existe).
                wait = new_link_token()[0]
            return {"mensaje": "Te enviamos un correo para confirmar tu cuenta.", "espera": wait}
        user_id = str(uuid.uuid4())
        user = {
            "id": user_id,
            "email": body.email,
            "nombre": body.nombre.strip(),
            "telefono": body.telefono,
            "password_hash": hash_password(body.password),
            "acepta_terminos_en": now,
            "acepta_alertas_en": now if body.acepta_alertas else None,
            "version_consentimiento": db.CONSENT_VERSION,
            "notificar_email": True,
            "notificar_sms": False,
            "nivel_minimo": "MODERADO",
            "activo": True,
            "creado_en": now,
            "actualizado_en": now,
        }
        conn.execute(db.users.insert().values(**user))
        _send_link_email(user, "verificar", _issue_link(conn, user_id, "verificar", 48))
        wait = _issue_link(conn, user_id, "espera", 1)
    return {"mensaje": "Te enviamos un correo para confirmar tu cuenta.", "espera": wait}


@router.post("/cuenta/verificar")
def verify_email(body: TokenIn):
    _require_db()
    with db.get_engine().begin() as conn:
        user_id = _consume_link(conn, body.token, "verificar")
        if not user_id:
            raise HTTPException(status_code=400, detail="El enlace no es válido o ya venció. Pide uno nuevo al ingresar.")
        conn.execute(update(db.users).where(db.users.c.id == user_id).values(email_verificado_en=now_lima(), actualizado_en=now_lima()))
        user = conn.execute(select(db.users).where(db.users.c.id == user_id)).mappings().first()
    # El enlace llegó al correo del titular: se inicia la sesión en el navegador donde se abrió.
    return {"mensaje": "Correo confirmado.", **_session_payload(dict(user))}


@router.get("/cuenta/espera")
def wait_for_verification(request: Request, token: str = Query(..., min_length=20, max_length=200)):
    """La pestaña de registro pregunta si el correo ya se confirmó (en cualquier dispositivo).

    Al confirmarse devuelve una sesión una sola vez; el código vence en 1 hora.
    """
    _require_db()
    _require_auth_secret()
    _rate_limit(f"espera-ip:{_client_ip(request)}", 400, 3600)
    with db.get_engine().begin() as conn:
        row = conn.execute(select(db.link_tokens).where(db.link_tokens.c.hash == sha256_hex(token))).mappings().first()
        if not row or row["proposito"] != "espera" or row["usado_en"] is not None or row["expira_en"] < now_lima():
            return {"verificado": False}
        user = conn.execute(select(db.users).where(db.users.c.id == row["usuario_id"])).mappings().first()
        if not user or user["email_verificado_en"] is None or not user["activo"]:
            return {"verificado": False}
        conn.execute(update(db.link_tokens).where(db.link_tokens.c.hash == row["hash"]).values(usado_en=now_lima()))
    return {"verificado": True, **_session_payload(dict(user))}


@router.post("/cuenta/reenviar-verificacion", status_code=202)
def resend_verification(body: EmailIn, request: Request):
    _require_db()
    email = body.email.strip().lower()
    _rate_limit(f"reenvio:{email}", 3, 3600)
    _rate_limit(f"reenvio-ip:{_client_ip(request)}", 10, 3600)
    with db.get_engine().begin() as conn:
        user = conn.execute(select(db.users).where(db.users.c.email == email)).mappings().first()
        if user and user["email_verificado_en"] is None and user["activo"]:
            _send_link_email(dict(user), "verificar", _issue_link(conn, user["id"], "verificar", 48))
    return {"mensaje": GENERIC_SENT}


@router.post("/cuenta/ingresar")
def login(body: LoginIn, request: Request):
    _require_db()
    _require_auth_secret()
    email = body.email.strip().lower()
    _rate_limit(f"ingreso-ip:{_client_ip(request)}", 20, 900)
    _rate_limit(f"ingreso:{email}", 8, 900)
    with db.get_engine().begin() as conn:
        user = conn.execute(select(db.users).where(db.users.c.email == email)).mappings().first()
    if not user or not user["activo"] or not verify_password(body.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Correo o contraseña incorrectos.")
    if user["email_verificado_en"] is None:
        raise HTTPException(status_code=403, detail="Confirma tu correo antes de ingresar. Revisa tu bandeja de entrada.")
    return _session_payload(dict(user))


@router.post("/cuenta/recuperar", status_code=202)
def request_password_reset(body: EmailIn, request: Request):
    _require_db()
    email = body.email.strip().lower()
    _rate_limit(f"recuperar:{email}", 3, 3600)
    _rate_limit(f"recuperar-ip:{_client_ip(request)}", 10, 3600)
    with db.get_engine().begin() as conn:
        user = conn.execute(select(db.users).where(db.users.c.email == email)).mappings().first()
        if user and user["activo"]:
            _send_link_email(dict(user), "restablecer", _issue_link(conn, user["id"], "restablecer", 1))
    return {"mensaje": GENERIC_SENT}


@router.post("/cuenta/restablecer")
def reset_password(body: ResetIn):
    _require_db()
    with db.get_engine().begin() as conn:
        pending = conn.execute(
            select(db.link_tokens.c.usuario_id).where(db.link_tokens.c.hash == sha256_hex(body.token))
        ).first()
        user = conn.execute(select(db.users).where(db.users.c.id == pending[0])).mappings().first() if pending else None
        problem = password_problem(body.password, user["email"] if user else "")
        if problem:
            raise HTTPException(status_code=422, detail=problem)
        user_id = _consume_link(conn, body.token, "restablecer")
        if not user_id:
            raise HTTPException(status_code=400, detail="El enlace no es válido o ya venció. Pide uno nuevo.")
        conn.execute(update(db.users).where(db.users.c.id == user_id).values(
            password_hash=hash_password(body.password),
            email_verificado_en=func.coalesce(db.users.c.email_verificado_en, now_lima()),
            actualizado_en=now_lima(),
        ))
    return {"mensaje": "Contraseña actualizada. Ingresa con la nueva contraseña."}


@router.get("/cuenta/yo")
def me(user: Dict[str, Any] = Depends(current_user)):
    return _public_user(user)


@router.patch("/cuenta/yo")
def update_me(body: PreferencesIn, user: Dict[str, Any] = Depends(current_user)):
    values: Dict[str, Any] = {k: v for k, v in body.model_dump(exclude_unset=True).items() if k != "acepta_alertas"}
    if "acepta_alertas" in body.model_fields_set:
        values["acepta_alertas_en"] = (user["acepta_alertas_en"] or now_lima()) if body.acepta_alertas else None
    phone = values.get("telefono", user["telefono"])
    if values.get("notificar_sms") and not phone:
        raise HTTPException(status_code=422, detail="Registra un celular para recibir SMS.")
    if values.get("notificar_sms") and not sms_configured():
        raise HTTPException(status_code=422, detail="El envío por SMS todavía no está habilitado.")
    values["actualizado_en"] = now_lima()
    with db.get_engine().begin() as conn:
        conn.execute(update(db.users).where(db.users.c.id == user["id"]).values(**values))
        row = conn.execute(select(db.users).where(db.users.c.id == user["id"])).mappings().first()
    return _public_user(dict(row))


@router.get("/cuenta/yo/avisos")
def my_sent_alerts(user: Dict[str, Any] = Depends(current_user)):
    """Últimos avisos enviados al usuario, con su parcela, para verlos en Mis parcelas."""
    with db.get_engine().begin() as conn:
        rows = conn.execute(
            select(db.deliveries, db.parcels.c.nombre.label("parcela_nombre"))
            .select_from(db.deliveries.outerjoin(db.parcels, db.parcels.c.id == db.deliveries.c.parcela_id))
            .where(db.deliveries.c.usuario_id == user["id"])
            .order_by(db.deliveries.c.creado_en.desc())
            .limit(30)
        ).mappings().all()
    return {
        "avisos": [
            {"parcela": r["parcela_nombre"], "fecha_evento": r["fecha_evento"].isoformat(), "peligro": r["peligro"],
             "nivel": r["nivel"], "canal": r["canal"], "estado": r["estado"], "enviado_en": r["creado_en"].isoformat()}
            for r in rows
        ],
    }


@router.get("/cuenta/yo/datos")
def export_my_data(user: Dict[str, Any] = Depends(current_user)):
    """Derecho de acceso (Ley 29733): todos los datos personales guardados del usuario."""
    with db.get_engine().begin() as conn:
        parcel_rows = conn.execute(select(db.parcels).where(db.parcels.c.usuario_id == user["id"])).mappings().all()
        sent = conn.execute(
            select(db.deliveries).where(db.deliveries.c.usuario_id == user["id"]).order_by(db.deliveries.c.creado_en.desc()).limit(500)
        ).mappings().all()
    return {
        "usuario": {**_public_user(user), "acepta_terminos_en": user["acepta_terminos_en"].isoformat(),
                    "version_consentimiento": user["version_consentimiento"]},
        "parcelas": [_public_parcel(dict(r)) for r in parcel_rows],
        "alertas_enviadas": [
            {"fecha_evento": r["fecha_evento"].isoformat(), "peligro": r["peligro"], "nivel": r["nivel"],
             "canal": r["canal"], "estado": r["estado"], "creado_en": r["creado_en"].isoformat()}
            for r in sent
        ],
    }


@router.delete("/cuenta/yo", status_code=204)
def delete_me(user: Dict[str, Any] = Depends(current_user)):
    """Derecho de cancelación: borra la cuenta, sus parcelas y su historial de alertas."""
    with db.get_engine().begin() as conn:
        for table in (db.deliveries, db.link_tokens, db.parcels):
            conn.execute(delete(table).where(table.c.usuario_id == user["id"]))
        conn.execute(delete(db.users).where(db.users.c.id == user["id"]))
    return Response(status_code=204)


@router.api_route("/cuenta/baja", methods=["GET", "POST"])
def unsubscribe(token: str = Query(..., min_length=20, max_length=200)):
    """Baja de alertas en un clic (enlace del correo y cabecera List-Unsubscribe, RFC 8058)."""
    _require_db()
    with db.get_engine().begin() as conn:
        user_id = _consume_link(conn, token, "baja")
        if not user_id:
            raise HTTPException(status_code=400, detail="El enlace no es válido o ya fue usado.")
        conn.execute(update(db.users).where(db.users.c.id == user_id).values(
            notificar_email=False, notificar_sms=False, acepta_alertas_en=None, actualizado_en=now_lima(),
        ))
    return {"mensaje": "Ya no recibirás alertas. Puedes volver a activarlas desde Mis parcelas."}


# ---------------------------------------------------------------------------
# Parcelas
# ---------------------------------------------------------------------------
def _own_parcel(conn, user_id: str, parcel_id: str) -> Dict[str, Any]:
    row = conn.execute(
        select(db.parcels).where(and_(db.parcels.c.id == parcel_id, db.parcels.c.usuario_id == user_id))
    ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Parcela no encontrada")
    return dict(row)


@router.get("/parcelas")
def list_parcels(user: Dict[str, Any] = Depends(current_user)):
    with db.get_engine().begin() as conn:
        rows = conn.execute(
            select(db.parcels).where(db.parcels.c.usuario_id == user["id"]).order_by(db.parcels.c.creado_en)
        ).mappings().all()
    return {"parcelas": [_public_parcel(dict(r)) for r in rows], "maximo": MAX_PARCELS}


def _resolve_location(body: LocationIn) -> Dict[str, Any]:
    """Valida la ubicación y devuelve los campos de la parcela (centroide, área, distrito, altitud)."""
    lat, lon, area, area_source, ring_json = body.lat, body.lon, body.area_ha, None, None
    if body.contorno:
        ring = [tuple(p) for p in body.contorno]
        lat, lon = polygon_centroid(ring)
        area = round(polygon_area_ha(ring), 4)
        if area <= 0 or area > 5000:
            raise HTTPException(status_code=422, detail="El área del contorno debe estar entre 0 y 5000 hectáreas.")
        if any(find_district(p[1], p[0]) is None for p in ring):
            raise HTTPException(status_code=422, detail="Una parte del contorno queda fuera de la región Ayacucho.")
        area_source = "contorno"
        closed = [list(p) for p in ring] + [list(ring[0])]
        ring_json = json.dumps({"type": "Polygon", "coordinates": [[[round(x, 7), round(y, 7)] for x, y in closed]]})
    elif area is not None:
        area_source = "declarada"
    district = find_district(lat, lon)
    if district is None:
        raise HTTPException(status_code=422, detail="La ubicación está fuera de la región Ayacucho. Búscala en el mapa o revisa las coordenadas.")
    if body.altitud_m is not None:
        altitude, altitude_source = float(body.altitud_m), "Declarada por el productor"
    else:
        altitude = terrain_elevation(lat, lon)
        if altitude is None:
            raise HTTPException(status_code=503, detail="No se pudo obtener la altitud del terreno. Escríbela o inténtalo en unos minutos.")
        altitude_source = ELEVATION_SOURCE
    return {
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "precision_m": body.precision_m if body.origen_ubicacion == "gps" else None,
        "origen_ubicacion": body.origen_ubicacion,
        "altitud_m": round(altitude, 0),
        "origen_altitud": altitude_source,
        "ubigeo": district["ubigeo"],
        "distrito": district["nombre"],
        "area_ha": area,
        "origen_area": area_source,
        "contorno": ring_json,
    }


@router.get("/geo/buscar")
def search_place(request: Request, q: str = Query(..., min_length=2, max_length=80)):
    """Busca distritos (local), centros poblados y lugares de Ayacucho (OpenStreetMap) o coordenadas."""
    _rate_limit(f"buscar-ip:{_client_ip(request)}", 60, 300)
    coords = parse_coordinates(q)
    if coords:
        district = find_district(*coords)
        return {"resultados": [{
            "nombre": f"{coords[0]:.5f}, {coords[1]:.5f}",
            "detalle": f"Distrito {district['nombre'].title()}" if district else "Fuera de Ayacucho",
            "tipo": "coordenadas", "lat": coords[0], "lon": coords[1], "bbox": None,
            "dentro_ayacucho": district is not None,
        }]}
    results = search_districts(q)
    agent = f"AgroAlerta-Ayacucho/1.0 (+{settings.public_app_url.rstrip('/') or 'https://github.com'})"
    results += search_places(q, agent)
    return {"resultados": [{**r, "dentro_ayacucho": True} for r in results][:10],
            "fuente": "Distritos INEI · lugares © colaboradores de OpenStreetMap (Nominatim)"}


@router.get("/geo/ubicar")
def locate_point(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180)):
    """Distrito y altitud del terreno de un punto, para confirmarlo antes de guardar la parcela."""
    district = find_district(lat, lon)
    if district is None:
        return {"dentro_ayacucho": False}
    altitude = terrain_elevation(lat, lon)
    return {
        "dentro_ayacucho": True,
        "ubigeo": district["ubigeo"],
        "distrito": district["nombre"],
        "altitud_m": round(altitude) if altitude is not None else None,
        "fuente_altitud": ELEVATION_SOURCE,
    }


@router.post("/parcelas", status_code=201)
def create_parcel(body: ParcelIn, user: Dict[str, Any] = Depends(current_user)):
    location = _resolve_location(body)
    now = now_lima()
    with db.get_engine().begin() as conn:
        count = conn.execute(select(func.count()).select_from(db.parcels).where(db.parcels.c.usuario_id == user["id"])).scalar_one()
        if count >= MAX_PARCELS:
            raise HTTPException(status_code=422, detail=f"Puedes registrar hasta {MAX_PARCELS} parcelas.")
        row = {
            "id": str(uuid.uuid4()),
            "usuario_id": user["id"],
            "nombre": body.nombre.strip(),
            "cultivo": body.cultivo,
            "fecha_siembra": body.fecha_siembra,
            **location,
            "activa": True,
            "creado_en": now,
            "actualizado_en": now,
        }
        conn.execute(db.parcels.insert().values(**row))
    return _public_parcel(row)


@router.put("/parcelas/{parcel_id}/ubicacion")
def update_parcel_location(parcel_id: str, body: LocationIn, user: Dict[str, Any] = Depends(current_user)):
    """Corrige la ubicación o el contorno de una parcela (recalcula distrito, altitud y área)."""
    location = _resolve_location(body)
    with db.get_engine().begin() as conn:
        _own_parcel(conn, user["id"], parcel_id)
        conn.execute(update(db.parcels).where(db.parcels.c.id == parcel_id).values(**location, actualizado_en=now_lima()))
        row = _own_parcel(conn, user["id"], parcel_id)
    return _public_parcel(row)


@router.patch("/parcelas/{parcel_id}")
def update_parcel(parcel_id: str, body: ParcelPatch, user: Dict[str, Any] = Depends(current_user)):
    values = body.model_dump(exclude_unset=True)
    values["actualizado_en"] = now_lima()
    with db.get_engine().begin() as conn:
        _own_parcel(conn, user["id"], parcel_id)
        conn.execute(update(db.parcels).where(db.parcels.c.id == parcel_id).values(**values))
        row = _own_parcel(conn, user["id"], parcel_id)
    return _public_parcel(row)


@router.delete("/parcelas/{parcel_id}", status_code=204)
def delete_parcel(parcel_id: str, user: Dict[str, Any] = Depends(current_user)):
    with db.get_engine().begin() as conn:
        _own_parcel(conn, user["id"], parcel_id)
        conn.execute(delete(db.deliveries).where(db.deliveries.c.parcela_id == parcel_id))
        conn.execute(delete(db.parcels).where(db.parcels.c.id == parcel_id))
    return Response(status_code=204)


@router.get("/parcelas/{parcel_id}/estado")
def parcel_status(parcel_id: str, user: Dict[str, Any] = Depends(current_user)):
    """Etapa del cultivo y riesgo de los próximos días en el punto de la parcela."""
    with db.get_engine().begin() as conn:
        parcel = _own_parcel(conn, user["id"], parcel_id)
    try:
        return evaluate_parcel(parcel)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="El pronóstico no respondió; inténtalo en unos minutos.") from exc


@router.post("/alertas/despachar")
def run_dispatch(x_sync_key: Optional[str] = Header(default=None, alias="X-Sync-Key")):
    """Evalúa todas las parcelas y envía alertas nuevas (lo llama el programador o GitHub Actions)."""
    import hmac

    if not settings.sync_api_key:
        raise HTTPException(status_code=503, detail="SYNC_API_KEY no está configurada en el backend")
    if not x_sync_key or not hmac.compare_digest(x_sync_key, settings.sync_api_key):
        raise HTTPException(status_code=401, detail="Clave de sincronización inválida")
    from app.accounts.alerts import _run_dispatch

    return _run_dispatch()
