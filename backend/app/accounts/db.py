"""
Tablas de productores, parcelas y alertas.

Se crean al iniciar la API (CREATE TABLE IF NOT EXISTS vía SQLAlchemy, igual que las tablas de
observaciones) y usan tipos portables: PostgreSQL en producción, SQLite en las pruebas.

Datos personales (Ley 29733 de Protección de Datos Personales del Perú): se guarda solo lo
necesario para enviar alertas; el consentimiento queda fechado con su versión, el usuario puede
descargar y eliminar sus datos, y cada correo trae un enlace para darse de baja.
"""
from __future__ import annotations

import logging
from typing import Optional

from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    UniqueConstraint,
)
from sqlalchemy.engine import Engine

logger = logging.getLogger("agroalerta.accounts")

metadata = MetaData()

CONSENT_VERSION = "2026-12"

users = Table(
    "agro_usuarios",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("email", String(254), nullable=False, unique=True),
    Column("nombre", String(120), nullable=False),
    Column("telefono", String(20)),
    Column("password_hash", String(200), nullable=False),
    Column("email_verificado_en", DateTime),
    Column("acepta_terminos_en", DateTime, nullable=False),
    Column("acepta_alertas_en", DateTime),
    Column("version_consentimiento", String(20), nullable=False),
    Column("notificar_email", Boolean, nullable=False, default=True),
    Column("notificar_sms", Boolean, nullable=False, default=False),
    Column("nivel_minimo", String(10), nullable=False, default="MODERADO"),
    Column("activo", Boolean, nullable=False, default=True),
    Column("creado_en", DateTime, nullable=False),
    Column("actualizado_en", DateTime, nullable=False),
)

parcels = Table(
    "agro_parcelas",
    metadata,
    Column("id", String(36), primary_key=True),
    Column("usuario_id", String(36), ForeignKey("agro_usuarios.id", ondelete="CASCADE"), nullable=False),
    Column("nombre", String(80), nullable=False),
    Column("cultivo", String(20), nullable=False),
    Column("fecha_siembra", Date),
    Column("lat", Float, nullable=False),
    Column("lon", Float, nullable=False),
    Column("precision_m", Float),
    Column("origen_ubicacion", String(10), nullable=False),  # gps | mapa | manual
    Column("altitud_m", Float, nullable=False),
    Column("origen_altitud", String(60), nullable=False),
    Column("ubigeo", String(6)),
    Column("distrito", String(80)),
    Column("area_ha", Float),
    Column("origen_area", String(12)),  # contorno | declarada
    Column("contorno", Text),  # GeoJSON Polygon (WGS84) del límite de la parcela
    Column("activa", Boolean, nullable=False, default=True),
    Column("creado_en", DateTime, nullable=False),
    Column("actualizado_en", DateTime, nullable=False),
    Index("ix_agro_parcelas_usuario", "usuario_id"),
)

link_tokens = Table(
    "agro_tokens_enlace",
    metadata,
    Column("hash", String(64), primary_key=True),
    Column("usuario_id", String(36), ForeignKey("agro_usuarios.id", ondelete="CASCADE"), nullable=False),
    Column("proposito", String(20), nullable=False),  # verificar | restablecer | baja
    Column("expira_en", DateTime, nullable=False),
    Column("usado_en", DateTime),
    Column("creado_en", DateTime, nullable=False),
)

deliveries = Table(
    "agro_alertas_enviadas",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("parcela_id", String(36), ForeignKey("agro_parcelas.id", ondelete="CASCADE"), nullable=False),
    Column("usuario_id", String(36), ForeignKey("agro_usuarios.id", ondelete="CASCADE"), nullable=False),
    Column("fecha_evento", Date, nullable=False),
    Column("peligro", String(20), nullable=False),  # helada | sequia_siembra
    Column("nivel", String(10), nullable=False),
    Column("canal", String(10), nullable=False),  # email | sms
    Column("estado", String(10), nullable=False),  # enviado | fallido | simulado
    Column("id_proveedor", String(120)),
    Column("detalle", Text),
    Column("creado_en", DateTime, nullable=False),
    UniqueConstraint("parcela_id", "peligro", "fecha_evento", "canal", "nivel", name="uq_alerta_parcela_evento"),
)

# Resultados calculados que deben sobrevivir a un reinicio del servidor (p. ej. el pronóstico
# regional, que tarda unos 7 minutos en recalcularse). No guarda datos personales.
cache_entries = Table(
    "agro_cache",
    metadata,
    Column("clave", String(60), primary_key=True),
    Column("generado_en", DateTime, nullable=False),
    Column("contenido", Text, nullable=False),
)


_engine: Optional[Engine] = None
_ready = False


def set_engine(engine: Engine) -> None:
    """Pruebas: usar otra base de datos (p. ej. SQLite en memoria)."""
    global _engine, _ready
    _engine = engine
    _ready = False


def get_engine() -> Engine:
    global _engine
    if _engine is None:
        from app.core.config import settings

        if settings.accounts_database_url:
            from sqlalchemy import create_engine

            _engine = create_engine(settings.accounts_database_url, pool_pre_ping=True)
        else:
            from app.services.weather_ingestion import engine as ingestion_engine

            _engine = ingestion_engine
    return _engine


def init_accounts_db() -> bool:
    """Crea las tablas si no existen. False si la base de datos no está disponible."""
    global _ready
    try:
        engine = get_engine()
        metadata.create_all(engine, checkfirst=True)
        _add_missing_columns(engine)
        _ready = True
    except Exception as exc:  # sin PostgreSQL (desarrollo local con parquet)
        logger.warning("Cuentas y alertas por parcela deshabilitadas: %s", exc)
        _ready = False
    return _ready


def _add_missing_columns(engine: Engine) -> None:
    """Migración aditiva: agrega columnas nuevas a tablas que ya existían (sin borrar datos)."""
    from sqlalchemy import inspect, text

    inspector = inspect(engine)
    with engine.begin() as conn:
        for table in metadata.sorted_tables:
            existing = {col["name"] for col in inspector.get_columns(table.name)}
            for column in table.columns:
                if column.name not in existing:
                    ddl_type = column.type.compile(dialect=engine.dialect)
                    conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN {column.name} {ddl_type}'))
                    logger.info("Columna agregada: %s.%s", table.name, column.name)


def is_ready() -> bool:
    return _ready
