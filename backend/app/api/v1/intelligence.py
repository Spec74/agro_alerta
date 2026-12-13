import hmac
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.config import settings
from app.services.agro_physics import CROP_CONFIG
from app.services.ml_engine import ml_engine
from app.services.risk_scale import scale_description
from app.services.weather_ingestion import (
    get_senamhi_diagnostics,
    get_sync_status,
    ingest_senamhi_batch,
    sync_all_stations,
)

router = APIRouter(tags=["Inteligencia Agroclimática"])


class SenamhiBatchRecord(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    estacion_id: str = Field(pattern=r"^\d{1,16}$")
    fecha: date
    tmin_c: float
    tmax_c: float
    pp_mm: float
    hr_pct: Optional[float] = None
    fuente: Literal["SENAMHI_REAL"] = "SENAMHI_REAL"

    @field_validator("estacion_id")
    @classmethod
    def normalize_station_id(cls, value: str) -> str:
        return value.zfill(6)


class SenamhiBatchPayload(BaseModel):
    records: list[SenamhiBatchRecord] = Field(min_length=1, max_length=5000)


def _normalize_crop(cultivo: Optional[str]) -> Optional[str]:
    """Normaliza el cultivo y responde 422 si no está en CROP_CONFIG (agro_physics)."""
    if cultivo is None:
        return None
    key = cultivo.strip().lower()
    if key not in CROP_CONFIG:
        raise HTTPException(
            status_code=422,
            detail=f"Cultivo no soportado: {cultivo!r}. Opciones: {sorted(CROP_CONFIG)}",
        )
    return key


def require_sync_key(sync_key: Optional[str] = Header(default=None, alias="X-Sync-Key")) -> None:
    expected_key = settings.sync_api_key
    if not expected_key:
        raise HTTPException(status_code=503, detail="SYNC_API_KEY no está configurada en el backend")
    if sync_key is None or not hmac.compare_digest(sync_key, expected_key):
        raise HTTPException(status_code=401, detail="Clave de sincronización inválida")


@router.get("/dashboard")
def get_dashboard():
    return ml_engine.get_dashboard_summary()


@router.get("/monitoreo/{estacion_id}")
def get_monitoreo(estacion_id: str, dias: int = Query(30, ge=7, le=365)):
    return ml_engine.get_monitoreo_estacion(estacion_id, dias)


@router.get("/escala-riesgo")
def get_escala_riesgo():
    """Escala única de 4 niveles (ISO 22324 + severidad CAP v1.2) usada en toda la plataforma."""
    return {"estandar": "ISO 22324:2022 + OASIS CAP v1.2", "niveles": scale_description()}


@router.get("/alertas")
def get_alertas():
    return {"alertas": ml_engine.get_alertas_activas()}


@router.get("/alertas/cap")
def get_alertas_cap(formato: Literal["json", "xml"] = Query("json")):
    if formato == "xml":
        return PlainTextResponse(
            content=ml_engine.exportar_cap_v12_xml(),
            media_type="application/xml",
            headers={"Content-Disposition": 'attachment; filename="agroalerta_ayacucho_cap_v12.xml"'},
        )
    return ml_engine.get_alertas_cap()


@router.get("/mapa")
def get_mapa(
    cultivo: Optional[str] = Query(None, description="papa, maiz, quinua, cebada o haba"),
    fecha_siembra: Optional[date] = Query(None),
):
    cultivo = _normalize_crop(cultivo)
    try:
        return ml_engine.get_datos_mapa(cultivo=cultivo, fecha_siembra=fecha_siembra)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/prediccion/integral")
def get_prediccion(
    distrito: str = Query(..., description="Nombre del distrito en Ayacucho"),
    provincia: Optional[str] = Query(None),
    cultivo: str = Query("PAPA"),
    tmin_simulada: Optional[float] = Query(None),
    hr_simulada: Optional[float] = Query(None),
):
    try:
        return ml_engine.predecir_integral(
            distrito=distrito,
            provincia=provincia,
            cultivo=cultivo,
            tmin_simulada=tmin_simulada,
            hr_simulada=hr_simulada,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/prediccion/heladas")
def get_prediccion_heladas(
    cultivo: str = Query("papa", description="papa, maiz, quinua, cebada o haba"),
    fecha_siembra: Optional[date] = Query(None),
    estacion_id: Optional[str] = Query(None, pattern=r"^\d{1,16}$"),
):
    cultivo = _normalize_crop(cultivo)
    try:
        response = ml_engine.get_datos_mapa(cultivo=cultivo, fecha_siembra=fecha_siembra)
    except ValueError as exc:
        # evaluate_phenological_risk / CROP_CONFIG rechazan cultivos no soportados.
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if estacion_id is None:
        return response

    normalized_id = estacion_id.zfill(6)
    stations = [
        station
        for station in response.get("estaciones", [])
        if station.get("estacion_id") == normalized_id
    ]
    if not stations:
        raise HTTPException(status_code=404, detail=f"Estación {normalized_id} no encontrada")

    response["estaciones"] = stations
    response["distritos_riesgo"] = [
        district
        for district in response.get("distritos_riesgo", [])
        if district.get("estacion_id") == normalized_id
    ]
    return response


@router.get("/prediccion/metricas")
def get_metricas_modelos():
    return ml_engine.get_metricas_modelos()


@router.get("/gestion-agricola")
def get_gestion_agricola(provincia: Optional[str] = Query(None)):
    return ml_engine.get_gestion_agricola()


@router.get("/datasets")
def get_datasets():
    observations = ml_engine.obs_diaria
    fecha_maxima = observations["fecha"].max() if not observations.empty else None
    conteo_por_fuente = (
        {
            str(source): int(count)
            for source, count in observations["fuente"]
            .fillna("DESCONOCIDO")
            .value_counts()
            .items()
        }
        if "fuente" in observations
        else {}
    )
    return {
        "datasets": ml_engine.get_catalogo_datasets(),
        "origen_observaciones": ml_engine.observations_source,
        "total_registros": len(observations),
        "fecha_maxima": fecha_maxima.strftime("%Y-%m-%d") if fecha_maxima is not None else None,
        "conteo_por_fuente": conteo_por_fuente,
        "senamhi_diagnostico": get_senamhi_diagnostics(),
    }


@router.get("/reportes/exportar", response_class=PlainTextResponse)
def exportar_csv(estacion_id: str = Query(...)):
    csv_data = ml_engine.exportar_csv_estacion(estacion_id)
    return PlainTextResponse(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="senamhi_{estacion_id}_omm.csv"'},
    )


@router.get("/sync-status")
def sync_status():
    return get_sync_status()


@router.post("/sync")
async def trigger_sync(_: None = Depends(require_sync_key)):
    return await sync_all_stations(motivo="MANUAL_USUARIO")


@router.post("/ingest/batch")
def ingest_senamhi_batch_route(
    payload: SenamhiBatchPayload,
    _: None = Depends(require_sync_key),
):
    try:
        return ingest_senamhi_batch([record.model_dump() for record in payload.records])
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc