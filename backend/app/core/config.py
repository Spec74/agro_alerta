import os
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


def get_artifacts_dir() -> Path:
    configured_dir = os.getenv("ARTIFACTS_DIR") or os.getenv("AGROALERTA_ARTIFACTS_DIR")
    if configured_dir:
        path = Path(configured_dir)
        return path if path.is_absolute() else Path(__file__).resolve().parents[3] / path

    container_dir = Path("/intelligence/artifacts")
    if container_dir.exists():
        return container_dir

    return Path(__file__).resolve().parents[3] / "intelligence" / "artifacts"


class Settings(BaseSettings):
    app_name: str = "AGROALERTA API"
    environment: str = "development"
    api_v1_prefix: str = "/api/v1"
    database_url: str = "postgresql+psycopg://agroalerta:agroalerta@localhost:5432/agroalerta"
    cors_origins: list[str] = ["http://localhost:5173"]
    sync_api_key: str = ""
    # Cuentas de productores y alertas por parcela
    auth_secret: str = ""
    accounts_database_url: str = ""  # opcional; por defecto la misma base que las observaciones
    auth_token_hours: int = 24 * 7
    public_app_url: str = "http://localhost:5173"
    public_api_url: str = ""
    brevo_api_key: str = ""
    brevo_sender_email: str = ""
    brevo_sender_name: str = "AgroAlerta Ayacucho"
    brevo_sms_sender: str = ""
    alerts_dry_run: bool = False

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


settings = Settings()
