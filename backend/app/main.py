import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app.accounts.alerts import alerts_scheduler_loop
from app.accounts.db import init_accounts_db
from app.api.v1.accounts import router as accounts_router
from app.api.v1.intelligence import router as intelligence_router
from app.core.config import settings
from app.services.ml_engine import ml_engine
from app.services.regional_forecast import scheduler_loop as regional_scheduler_loop
from app.services.weather_ingestion import daily_scheduler_loop, init_db_and_seed, sync_if_stale

logger = logging.getLogger("agroalerta.api")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db_and_seed()
    init_accounts_db()
    ml_engine.reload_observations()

    async def startup_catchup() -> None:
        try:
            await sync_if_stale()
        except Exception:
            logger.exception("No se pudo completar la sincronización de puesta al día al iniciar")

    catchup_task = asyncio.create_task(startup_catchup())
    scheduler_task = asyncio.create_task(daily_scheduler_loop())
    alerts_task = asyncio.create_task(alerts_scheduler_loop())
    regional_task = asyncio.create_task(regional_scheduler_loop())
    try:
        yield
    finally:
        for task in (catchup_task, scheduler_task, alerts_task, regional_task):
            task.cancel()
        await asyncio.gather(catchup_task, scheduler_task, alerts_task, regional_task, return_exceptions=True)


app = FastAPI(
    title="AgroAlerta API",
    description="Plataforma de monitoreo agroclimático y alerta temprana de heladas para Ayacucho",
    version="1.0.0",
    lifespan=lifespan,
)

_default_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
]
_cors_origins = list(dict.fromkeys([*_default_origins, *settings.cors_origins]))

app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_origin_regex=r"https://.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/v1/health", tags=["Sistema"])
def health_check():
    return {
        "status": "ok",
        "service": "AgroAlerta API",
        "ml_engine_loaded": True,
        "estaciones_activas": len(ml_engine.estaciones),
        "registros_diarios_bd": len(ml_engine.obs_diaria),
        "scheduler_diario": "07:30 America/Lima",
        "alertas_por_parcela": "07:45 y 17:00 America/Lima",
    }


app.include_router(intelligence_router, prefix="/api/v1")
app.include_router(accounts_router, prefix="/api/v1")