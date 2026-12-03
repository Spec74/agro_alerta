from typing import Optional

from fastapi import APIRouter, Query
from fastapi.responses import PlainTextResponse

from app.services.ml_engine import ml_engine
from app.services.weather_ingestion import get_sync_status, sync_all_stations

router = APIRouter(tags=["Inteligencia Agroclimática"])


@router.get("/dashboard")
def get_dashboard():
    return ml_engine.get_dashboard_summary()


@router.get("/monitoreo/{estacion_id}")
def get_monitoreo(estacion_id: str, dias: int = Query(30, ge=7, le=365)):
    return ml_engine.get_monitoreo_estacion(estacion_id, dias)


@router.get("/alertas")
def get_alertas():
    return {"alertas": ml_engine.get_alertas_activas()}


@router.get("/mapa")
def get_mapa():
    return ml_engine.get_datos_mapa()


@router.get("/prediccion/integral")
def get_prediccion(
    distrito: str = Query(..., description="Nombre del distrito en Ayacucho"),
    provincia: Optional[str] = Query(None),
    cultivo: str = Query("PAPA"),
    tmin_simulada: Optional[float] = Query(None),
    hr_simulada: Optional[float] = Query(None),
):
    return ml_engine.predecir_integral(
        distrito=distrito,
        provincia=provincia,
        cultivo=cultivo,
        tmin_simulada=tmin_simulada,
        hr_simulada=hr_simulada,
    )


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
    return {
        "datasets": ml_engine.get_catalogo_datasets(),
        "origen_observaciones": ml_engine.observations_source,
        "total_registros": len(observations),
        "fecha_maxima": fecha_maxima.strftime("%Y-%m-%d") if fecha_maxima is not None else None,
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
async def trigger_sync():
    return await sync_all_stations(motivo="MANUAL_USUARIO")