"""Envío por Brevo (API transaccional v3): correo y SMS."""
from __future__ import annotations

import html
import logging
from typing import Any, Dict, List, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger("agroalerta.notifications")

BREVO_EMAIL_URL = "https://api.brevo.com/v3/smtp/email"
BREVO_SMS_URL = "https://api.brevo.com/v3/transactionalSMS/send"


class DeliveryResult(Dict[str, Any]):
    """{'estado': 'enviado'|'fallido'|'simulado', 'id_proveedor': str|None, 'detalle': str|None}"""


def email_configured() -> bool:
    return bool(settings.brevo_api_key and settings.brevo_sender_email)


def sms_configured() -> bool:
    return bool(settings.brevo_api_key and settings.brevo_sms_sender)


def _result(estado: str, provider_id: Optional[str] = None, detalle: Optional[str] = None) -> DeliveryResult:
    return DeliveryResult(estado=estado, id_proveedor=provider_id, detalle=detalle)


def send_email(
    to_email: str,
    to_name: str,
    subject: str,
    html_body: str,
    text_body: str,
    unsubscribe_url: Optional[str] = None,
    tags: Optional[List[str]] = None,
) -> DeliveryResult:
    if settings.alerts_dry_run or not email_configured():
        logger.info("Correo simulado a %s: %s", to_email, subject)
        return _result("simulado", detalle="Brevo no configurado o modo de prueba")
    payload: Dict[str, Any] = {
        "sender": {"email": settings.brevo_sender_email, "name": settings.brevo_sender_name},
        "to": [{"email": to_email, "name": to_name}],
        "subject": subject,
        "htmlContent": html_body,
        "textContent": text_body,
        "tags": tags or [],
    }
    if unsubscribe_url:
        payload["headers"] = {
            "List-Unsubscribe": f"<{unsubscribe_url}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
    try:
        response = httpx.post(
            BREVO_EMAIL_URL,
            json=payload,
            headers={"api-key": settings.brevo_api_key, "accept": "application/json"},
            timeout=20.0,
        )
        if response.status_code >= 400:
            return _result("fallido", detalle=f"Brevo {response.status_code}: {response.text[:300]}")
        return _result("enviado", provider_id=response.json().get("messageId"))
    except httpx.HTTPError as exc:
        return _result("fallido", detalle=f"Error de red con Brevo: {exc}")


def send_sms(phone_e164: str, content: str) -> DeliveryResult:
    """SMS transaccional (requiere créditos SMS en Brevo y un remitente de hasta 11 caracteres)."""
    if settings.alerts_dry_run or not sms_configured():
        return _result("simulado", detalle="SMS no configurado o modo de prueba")
    try:
        response = httpx.post(
            BREVO_SMS_URL,
            json={
                "sender": settings.brevo_sms_sender[:11],
                "recipient": phone_e164.lstrip("+"),
                "content": content[:600],
                "type": "transactional",
                "tag": "alerta-parcela",
            },
            headers={"api-key": settings.brevo_api_key, "accept": "application/json"},
            timeout=20.0,
        )
        if response.status_code >= 400:
            return _result("fallido", detalle=f"Brevo {response.status_code}: {response.text[:300]}")
        return _result("enviado", provider_id=str(response.json().get("messageId")))
    except httpx.HTTPError as exc:
        return _result("fallido", detalle=f"Error de red con Brevo: {exc}")


def layout(title: str, body_html: str, footer_html: str) -> str:
    """Plantilla HTML sencilla y accesible (idioma, contraste, texto además del color)."""
    return f"""<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f6f3;font-family:Arial,Helvetica,sans-serif;color:#1f2a1f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f3;padding:24px 0">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;padding:24px">
<tr><td style="font-size:13px;color:#4b5b4b;font-weight:bold;letter-spacing:.04em">AGROALERTA AYACUCHO</td></tr>
<tr><td style="padding-top:8px">{body_html}</td></tr>
<tr><td style="padding-top:24px;border-top:1px solid #e2e8e0;font-size:12px;line-height:18px;color:#5b6a5b">{footer_html}</td></tr>
</table></td></tr></table></body></html>"""
