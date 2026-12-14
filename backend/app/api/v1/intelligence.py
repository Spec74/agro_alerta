import hmac
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.config import settings
from app.services.agro_physics import CROP_CONFIG
from app.services.ml_engine import ml_engine
from app.services.risk_scale import scale_description
from app.services.senamhi_csv import parse_senamhi_csv
from app.services.ensemble_forecast import fetch_district_ensemble
from app.services import climatology, planting_advisor, regional_forecast, seasonal_outlook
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
    distrito: Optional[str] = Query(None, description="Nombre del distrito en Ayacucho"),
    provincia: Optional[str] = Query(None),
    ubigeo: Optional[str] = Query(None, pattern=r"^\d{6}$", description="Alternativa al nombre: UBIGEO INEI"),
    cultivo: str = Query("PAPA"),
    fecha_siembra: Optional[date] = Query(None, description="Si se omite: inicio típico de lluvias del distrito"),
):
    if ubigeo:
        from app.services.district_catalog import by_ubigeo

        entry = by_ubigeo(ubigeo)
        if entry is None:
            raise HTTPException(status_code=404, detail=f"UBIGEO {ubigeo} no está en el catálogo de Ayacucho")
        distrito, provincia = entry["distrito_norm"], entry["provincia_norm"]
    if not distrito:
        raise HTTPException(status_code=422, detail="Indique el distrito o su UBIGEO")
    try:
        return ml_engine.predecir_integral(
            distrito=distrito,
            provincia=provincia,
            cultivo=cultivo,
            fecha_siembra=fecha_siembra,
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


MAX_CSV_BYTES = 2 * 1024 * 1024


def _lima_today() -> date:
    return datetime.now(ZoneInfo("America/Lima")).date()

INGEST_WINDOW_DAYS = 29


@router.post("/ingest/senamhi-csv")
async def import_senamhi_csv(
    request: Request,
    confirmar: bool = Query(False, description="false = vista previa sin guardar; true = importar"),
    sync_key: Optional[str] = Header(default=None, alias="X-Sync-Key"),
):
    """Importa un CSV exportado manualmente del portal de estaciones de SENAMHI.

    Sin `confirmar` devuelve una vista previa (no escribe). Con `confirmar=true` exige la clave
    de sincronización y guarda las filas válidas como SENAMHI_REAL (UPSERT idempotente).
    """
    body = await request.body()
    if not body:
        raise HTTPException(status_code=422, detail="El archivo está vacío.")
    if len(body) > MAX_CSV_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera 2 MB.")
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = body.decode("latin-1")
    try:
        parsed = parse_senamhi_csv(text, ml_engine.estaciones)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if parsed["estacion_id"] is None:
        meta = parsed["estacion_csv"]
        raise HTTPException(
            status_code=422,
            detail=(
                f"La estación {meta.get('nombre', '?')} (código {meta.get('codigo', '?')}) "
                "no corresponde a ninguna de las 5 estaciones de AgroAlerta."
            ),
        )

    today = _lima_today()
    earliest = today - timedelta(days=INGEST_WINDOW_DAYS)
    in_window, rejected = [], list(parsed["rechazados"])
    for record in parsed["registros_validos"]:
        if earliest <= record["fecha"] <= today:
            in_window.append(record)
        else:
            rejected.append(
                {
                    "fecha": record["fecha"].isoformat(),
                    "motivo": f"Fuera de la ventana de importación ({earliest.isoformat()} a {today.isoformat()})",
                }
            )
    rejected.sort(key=lambda item: item["fecha"])

    result = None
    if confirmar:
        require_sync_key(sync_key)
        if not in_window:
            raise HTTPException(status_code=422, detail="No hay filas válidas para importar.")
        try:
            result = ingest_senamhi_batch(in_window)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    return {
        "modo": "IMPORTADO" if confirmar else "VISTA_PREVIA",
        "estacion_csv": parsed["estacion_csv"],
        "formato": parsed["formato"],
        "estacion_id": parsed["estacion_id"],
        "regla_emparejamiento": parsed["regla_emparejamiento"],
        "registros_validos": [
            {**record, "fecha": record["fecha"].isoformat()} for record in in_window
        ],
        "rechazados": rejected,
        "resultado_ingesta": result,
    }



@router.get("/pronostico/15dias/ubicaciones")
def get_forecast_locations():
    """Distritos (con altitudes del DEM 30 m) y estaciones disponibles para el pronóstico a 15 días."""
    return {"ubicaciones": ml_engine.get_forecast_locations()}


@router.get("/pronostico/15dias")
def get_forecast_15_days(
    id: str = Query(..., pattern=r"^\d{6}$", description="UBIGEO del distrito o código de estación"),
    escenario: Literal["mediana", "fondo_valle", "ladera_media"] = Query("mediana"),
):
    """Probabilidad diaria de lluvia y helada (ensamble ECMWF + GEFS, 82 escenarios) a 15 días."""
    location = next((loc for loc in ml_engine.get_forecast_locations() if loc["id"] == id), None)
    if location is None or location["lat"] is None or location["lon"] is None:
        raise HTTPException(status_code=404, detail=f"Ubicación {id} no encontrada")
    altitude = location["altitudes_m"].get(escenario) or location["altitudes_m"].get("mediana")
    topo = None
    terrain = location.get("topografia")
    if terrain and escenario != "mediana" and terrain.get(escenario):
        topo = {
            "tpi": terrain[escenario]["tpi"],
            "cad": terrain[escenario]["cad"],
            "tpi_ref": terrain["mediana"]["tpi"],
            "cad_ref": terrain["mediana"]["cad"],
        }
    try:
        reference = (climatology.get_location(id) or {}).get("estacion_referencia") or (id if location["tipo"] == "ESTACION" else None)
        forecast = fetch_district_ensemble(
            location["lat"], location["lon"], altitude, climatology.monthly_calibration(id), topo, None, reference
        )
    except Exception as exc:  # servicio externo caído o lento
        raise HTTPException(
            status_code=503,
            detail="El servicio de pronóstico por ensambles no respondió; intente en unos minutos.",
        ) from exc
    return {
        "ubicacion": {**location, "escenario": escenario, "altitud_usada_m": altitude},
        **forecast,
    }



@router.get("/pronostico/regional")
def get_regional_forecast(response: Response):
    """Helada y lluvia de hoy a +15 días en los 116 distritos y 5 estaciones (precalculado cada 6 h)."""
    data = regional_forecast.current()
    if data.get("estado") == "CALCULANDO":
        response.status_code = 202
    return data


@router.get("/perspectiva-estacional")
def get_seasonal_outlook(id: str = Query(..., pattern=r"^\d{6}$")):
    """Cómo suele ser la lluvia de la temporada en años con la fase ENSO actual (ONI de NOAA)."""
    try:
        return seasonal_outlook.seasonal_outlook(id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/asesor-siembra")
def get_planting_advice(
    id: str = Query(..., pattern=r"^\d{6}$"),
    cultivo: str = Query(..., min_length=3, max_length=40),
    altitud_m: Optional[float] = Query(None, ge=1000, le=5000, description="Altitud de la chacra; por defecto la mediana del distrito"),
):
    """Riesgo de cada fecha de siembra (agua y helada en la etapa sensible) para un distrito y cultivo."""
    oni = seasonal_outlook.current_oni()
    try:
        advice = planting_advisor.planting_advice(id, cultivo, oni["fase"] if oni else None, altitud_m=altitud_m)
    except ValueError as exc:
        status = 422 if "Cultivo" in str(exc) else 404
        raise HTTPException(status_code=status, detail=str(exc)) from exc
    return {**advice, "enso": oni}


@router.get("/climatologia")
def get_climatology(id: str = Query(..., pattern=r"^\d{6}$")):
    """Clima típico de la ubicación: lluvia y heladas por mes, inicio de lluvias y temporada de heladas."""
    data = climatology.get_location(id)
    if data is None:
        raise HTTPException(status_code=404, detail=f"Sin climatología para {id}")
    return {"id": id, "fuentes": climatology.sources(), **data}
