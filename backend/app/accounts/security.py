"""
Seguridad de cuentas (solo biblioteca estándar).

* Contraseñas: PBKDF2-HMAC-SHA256 con 600 000 iteraciones y sal aleatoria de 16 bytes
  (recomendación OWASP Password Storage Cheat Sheet 2023 para PBKDF2-SHA256).
* Sesión: token firmado con HMAC-SHA256 (`AUTH_SECRET`), con usuario, emisión y vencimiento.
  Se invalida al cambiar la contraseña (incluye la versión de la contraseña del usuario).
* Enlaces de un solo uso (verificar correo, restablecer contraseña, darse de baja): token
  aleatorio de 32 bytes; en la base de datos se guarda solo su SHA-256.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, Optional

PBKDF2_ITERATIONS = 600_000
MIN_PASSWORD_LENGTH = 10


class AuthConfigError(RuntimeError):
    """Falta AUTH_SECRET en el entorno."""


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algorithm, iterations, salt, digest = stored.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        candidate = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), _unb64(salt), int(iterations))
        return hmac.compare_digest(candidate, _unb64(digest))
    except (ValueError, TypeError):
        return False


def password_problem(password: str, email: str = "") -> Optional[str]:
    """Motivo por el que la contraseña no es aceptable (NIST SP 800-63B: largo, no trivial)."""
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"La contraseña debe tener al menos {MIN_PASSWORD_LENGTH} caracteres."
    if len(password) > 128:
        return "La contraseña no puede superar 128 caracteres."
    lowered = password.lower()
    local = email.split("@")[0].lower()
    if local and len(local) >= 4 and local in lowered:
        return "La contraseña no debe contener tu correo."
    if len(set(password)) < 4 or lowered in {"agroalerta123", "contraseña123", "password123", "1234567890"}:
        return "La contraseña es demasiado fácil de adivinar."
    return None


def password_version(stored_hash: str) -> str:
    """Huella corta del hash: cambia si cambia la contraseña y así invalida sesiones previas."""
    return hashlib.sha256(stored_hash.encode("utf-8")).hexdigest()[:12]


def issue_session_token(secret: str, user_id: str, pwd_version: str, hours: int) -> str:
    if not secret:
        raise AuthConfigError("AUTH_SECRET no está configurado")
    now = int(time.time())
    payload = {"sub": user_id, "pv": pwd_version, "iat": now, "exp": now + hours * 3600}
    body = _b64(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signature = _b64(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{signature}"


def read_session_token(secret: str, token: str) -> Optional[Dict[str, Any]]:
    if not secret or not token or token.count(".") != 1:
        return None
    body, signature = token.split(".")
    expected = _b64(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(signature, expected):
        return None
    try:
        payload = json.loads(_unb64(body))
    except (ValueError, TypeError):
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    return payload


def new_link_token() -> tuple[str, str]:
    """(token para el enlace, SHA-256 para guardar)."""
    token = secrets.token_urlsafe(32)
    return token, sha256_hex(token)


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
