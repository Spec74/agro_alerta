"""Catálogo único de distritos de Ayacucho (ubigeo INEI, nombre y provincia normalizados)."""
from __future__ import annotations

import json
import unicodedata
from functools import lru_cache
from typing import Any, Dict, Optional

from app.core.config import get_artifacts_dir


def fold(text: Any) -> str:
    """Mayúsculas sin tildes ni espacios: 'Acos Vinchos' y 'ACOSVINCHOS' coinciden."""
    plain = unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode("ascii")
    return "".join(plain.upper().split())


@lru_cache(maxsize=1)
def _entries() -> list[Dict[str, Any]]:
    path = get_artifacts_dir() / "ayacucho_distrito_centroids.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else []


def by_ubigeo(ubigeo: str) -> Optional[Dict[str, Any]]:
    code = str(ubigeo).zfill(6)
    return next((e for e in _entries() if str(e.get("ubigeo")).zfill(6) == code), None)


def ubigeo_for(distrito: str, provincia: Optional[str] = None) -> Optional[str]:
    target = fold(distrito)
    matches = [e for e in _entries() if fold(e.get("distrito_norm", "")) == target or fold(e.get("nombre_fuente", "")) == target]
    if provincia and len(matches) > 1:
        matches = [e for e in matches if fold(e.get("provincia_norm", "")) == fold(provincia)] or matches
    return str(matches[0]["ubigeo"]).zfill(6) if matches else None
