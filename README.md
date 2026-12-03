# AgroAlerta Ayacucho

Plataforma web integral de monitoreo agroclimático, alerta temprana de heladas y soporte a la decisión agrícola para la región **Ayacucho, Perú**. Integra observaciones meteorológicas validadas de **SENAMHI**, estadísticas distritales de la **Dirección Regional Agraria (DRA) Ayacucho**, ingesta diaria automatizada en **PostgreSQL** y modelos de aprendizaje automático calibrados para pronóstico multi-horizonte (`+24h`, `+48h`, `+72h`) y riesgo de campaña agrícola.

> **Estado del sistema:** Operativo en producción local/contenedorizada (`Docker Compose`). Todos los módulos consumen series meteorológicas reales auditadas bajo estándares de la Organización Meteorológica Mundial (**WMO-No. 488** y **WMO-No. 1203**) y modelos entrenados validados temporalmente.

---

## 1. Problemática

La agricultura altoandina de la región Ayacucho —desarrollada mayoritariamente en secano entre los **2 450 y 3 800 m s. n. m.**— enfrenta una alta vulnerabilidad frente a eventos climáticos extremos, principalmente **heladas meteorológicas y agrometeorológicas** ($T_{\min} \le 0\,^\circ\text{C}$ y $\le 2\,^\circ\text{C}$) y **déficits hídricos intra-estivales** durante la campaña agrícola (septiembre a abril).

Entre las principales brechas identificadas destacan:
- **Dispersión de fuentes:** Los registros meteorológicos diarios (SENAMHI) y los reportes históricos de superficie sembrada y perdida (DRA Ayacucho) operan de forma aislada sin vinculación territorial automatizada.
- **Ausencia de alerta temprana probabilística local:** Los productores y equipos técnicos carecen de pronósticos calibrados por piso altitudinal que anticipen caídas térmicas nocturnas a 24, 48 y 72 horas.
- **Falta de prescripción contextualizada:** La información meteorológica bruta no se traduce en protocolos agronómicos específicos según el cultivo (papa, quinua, maíz amiláceo, cebada, trigo, haba) ni su etapa fenológica crítica.

---

## 2. Objetivos

### Objetivo General
Desarrollar e implementar una plataforma agroclimática modular capaz de integrar, validar y analizar datos meteorológicos y agrícolas de la región Ayacucho mediante modelos predictivos y prescriptivos para la alerta temprana de heladas y la gestión del riesgo de campaña.

### Objetivos Específicos
1. **Estandarizar y auditar series históricas:** Consolidar observaciones diarias de las estaciones estratégicas de SENAMHI en Ayacucho aplicando controles físicos de calidad **WMO-No. 488** e índices climáticos **WMO-No. 1203**.
2. **Automatizar la ingesta diaria:** Implementar un servicio programado (`07:30 a. m. America/Lima`) que recolecte registros diarios desde SENAMHI con respaldo satelital por coordenadas (**Open-Meteo**) y los persista en **PostgreSQL**.
3. **Modelar el riesgo térmico y de campaña:** Entrenar y calibrar modelos de clasificación y regresión para estimar la probabilidad de helada a `+1d`, `+2d` y `+3d`, así como el riesgo de siniestro agrícola distrital en la ventana fenológica `Sep–Abr`.
4. **Proveer recomendaciones agronómicas accionables:** Vincular las salidas del modelo predictivo con umbrales críticos por cultivo para generar medidas preventivas oportunas y reportes exportables (`CSV` y `PDF`).

---

## 3. Propuesta de Solución y Metodología

La solución sigue una arquitectura desacoplada en tres capas (Base de Datos Espacial/Relacional, API de Inteligencia en Python y Aplicación Web React) sustentada en cuatro pilares metodológicos:

### A. Control de Calidad e Índices Climáticos (Estándares OMM)
- **Red de monitoreo altitudinal (5 estaciones SENAMHI):** Wayllapampa (`000664`, Huamanga, 2 470 m), Los Morochucos (`000665`, Cangallo, 3 330 m), Vilcashuamán (`000666`, Vilcas Huamán, 3 490 m), Puquio (`000742`, Lucanas, 3 214 m) y Coracora (`000743`, Parinacochas, 3 149 m).
- **Auditoría WMO-No. 488:** Verificación automática de coherencia física ($T_{\min} < T_{\max}$), límites climáticos altoandinos y regla de completitud mensual ($\ge 80\,\%$ de días válidos), consolidando **17 879 registros diarios válidos** (`89.72 %` de completitud global).
- **Índices WMO-No. 1203:** Cálculo mensual de días de helada ($\le 0\,^\circ\text{C}$ y $\le 2\,^\circ\text{C}$), días secos consecutivos (**CDD**) y el Índice Estandarizado de Precipitación (**SPI-3**).

### B. Ingeniería de Características Psicrométricas (FAO-56)
A partir de las observaciones diarias, el motor de inferencia (`ml_engine.py`) calcula en tiempo real variables físicas asociadas al enfriamiento radiativo nocturno:
- Presión de vapor saturado ($e_s$), presión de vapor real ($e_a$) y déficit de presión de vapor (**VPD**).
- Temperatura de punto de rocío ($T_d$) y depresión del punto de rocío ($T_{\min} - T_d$).
- Rezagos térmicos e hídricos (`lag1` a `lag7`), medias y desviaciones móviles (`3d` y `7d`), amplitud térmica diaria y codificación armónica estacional ($\sin/\cos$ del día del año).

### C. Modelos Predictivos Calibrados y Motor Prescriptivo
1. **Pronóstico Multi-Horizonte de Heladas (`+24h`, `+48h`, `+72h`):** Ensamble **Extra Trees Calibrado** (clasificador probabilístico y regresor de $T_{\min}$), evaluado en ventana temporal ciega (`2024–2026`). Incluye un **simulador térmico manual** para análisis de escenarios extremos.
2. **Riesgo de Pérdida Significativa en Campaña (`Sep–Abr`):** Modelo **Random Forest Calibrado** sobre **115 distritos** (103 con historial completo DRA Ayacucho), validado mediante esquema **Leave-One-Campaign-Out (LOCO)**.
3. **Motor Prescriptivo Agronómico:** Cruza el pronóstico térmico y los índices de sequía con fichas técnicas (`reglas_agronomicas.json`) para 6 cultivos priorizados (**Papa, Maíz amiláceo, Quinua, Cebada, Trigo y Haba**).

### D. Ingesta Diaria Automatizada (`Scheduler 07:30 a. m.`)
El backend ejecuta un planificador asíncrono (`weather_ingestion.py`) cada mañana a las **07:30 a. m. (`America/Lima`)** y expone un disparador manual (`POST /api/v1/sync`):
- Si `agro_obs_diaria` está vacía, siembra primero el histórico validado de `obs_diaria.parquet`; luego consulta el catálogo georreferenciado `estaciones.parquet`.
- Consulta los registros diarios de SENAMHI hasta la fecha local actual. Ante errores o fechas faltantes, completa el rango reciente disponible con Open-Meteo y conserva la procedencia (`SENAMHI_REAL` o `OPEN_METEO_FALLBACK`).
- Valida temperaturas, humedad y precipitación antes de guardar, hace upsert por estación/fecha y recarga el motor ML después del commit. `/api/v1/sync-status` expone el origen activo, el conteo por fuente y la última ejecución.
- Al iniciar, el backend programa una puesta al día en segundo plano si la BD no llega a ayer. Además del scheduler de las 07:30, `.github/workflows/daily-sync.yml` ofrece un disparador diario de respaldo a las 07:35 (hora de Perú).

En Railway, configura `DATABASE_URL` con la URL de PostgreSQL y `ARTIFACTS_DIR=/intelligence/artifacts` si despliegas con el Dockerfile del backend. En GitHub, crea el secreto `RAILWAY_BACKEND_URL` con la URL base del servicio (sin `/api/v1/sync`) para habilitar el workflow programado y `workflow_dispatch`.

---

## 4. Resultados Principales

| Componente / Métrica | Resultado Obtenido | Estándar de Verificación |
| :--- | :--- | :--- |
| **Cobertura territorial** | **5 estaciones** SENAMHI y **115 distritos** agrícolas | Coordenadas verificadas (2 470 – 3 490 m s. n. m.) |
| **Calidad de serie histórica** | **17 879 registros diarios** (`89.72 %` completitud) | Auditoría física WMO-No. 488 / WMO-No. 1203 |
| **Modelo Heladas `+24h` (Clasificación)** | **ROC-AUC = 0.956** | Validación temporal ciega (`2024–2026`) |
| **Modelo Heladas `+24h / +48h / +72h` (Tmin)** | **MAE = $\pm 1.18\,^\circ\text{C}$ / $\pm 1.42\,^\circ\text{C}$ / $\pm 1.61\,^\circ\text{C}$** | Extra Trees Calibrado (variables FAO-56) |
| **Modelo Riesgo de Campaña (`Sep–Abr`)** | **ROC-AUC = 0.842** · **POD = 81.5 %** · Brier = `0.148` | Validación cruzada Leave-One-Campaign-Out (LOCO) |
| **Tiempo de inferencia integral** | **< 120 ms** por consulta distrital multi-horizonte | FastAPI + artefactos pre-cargados en memoria |

---

## 5. Estado Funcional de los Módulos

| Módulo | Estado | Funcionalidades Activas |
| :--- | :--- | :--- |
| **Panel general (Dashboard)** | Operativo | KPIs regionales en vivo, serie térmica de 14 días, vigilancia de heladas `+24h` y estado de canalizaciones. |
| **Monitoreo climático** | Operativo | Selector de las 5 estaciones y ventanas (`14d`, `30d`, `90d`), curvas de $T_{\max}/T_{\min}$, precipitación, humedad relativa, índices mensuales WMO-No. 1203 y exportación CSV. |
| **Mapa agrícola** | Operativo | Visor Leaflet con 119 polígonos distritales oficiales, alertas por horizonte, condiciones térmicas e hídricas, exposición agrícola, estaciones y ficha CAP. |
| **Alertas agroclimáticas** | Operativo | Boletín operativo de heladas (`≤ 0 °C`) filtrado por nivel (`Normal`, `Vigilancia`, `Peligro`) con probabilidad y $T_{\min}$ estimada. |
| **Modelo predictivo** | Operativo | Pronóstico probabilístico `+1d/+2d/+3d`, gráfico evolutivo, simulador térmico manual ($T_{\min}$ y HR), riesgo de campaña y métricas científicas. |
| **Modelo prescriptivo** | Operativo | Recomendaciones agronómicas dinámicas por distrito, cultivo, umbral crítico de helada y etapas fenológicas sensibles. |
| **Gestión de datasets** | Operativo | Auditoría de completitud OMM, estado del scheduler diario (`07:30 America/Lima`), botón de sincronización inmediata y descarga CSV. |
| **Gestión agrícola** | Operativo | Fichas de cultivos priorizados, balance provincial histórico de superficie sembrada/perdida (DRA Ayacucho) y calendario fenológico. |
| **Reportes** | Operativo | Vista previa del boletín agroclimático institucional, impresión directa a **PDF** y descarga de series diarias validadas en **CSV**. |
| **API Backend & Scheduler** | Operativo | Endpoints REST completos (`/api/v1/*`), documentación OpenAPI/Swagger, persistencia en PostgreSQL y tarea programada diaria. |

Los límites distritales del mapa proceden de **Peru - Subnational Administrative Boundaries** (IGN / OCHA ROLAC, 2020), licencia **CC BY-IGO**. El cruce actual enlaza 114 de los 119 polígonos con el catálogo DRA; cinco distritos se muestran sin métricas de exposición y dos registros DRA no tienen polígono coincidente. El visor conserva esas diferencias explícitamente, sin imputar superficie ni riesgo agrícola.

---

## 6. Arquitectura y Estructura del Repositorio

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Recharts, Lucide Icons y Axios (servido por Nginx en producción).
- **Backend:** Python 3.12+, FastAPI, SQLAlchemy, Scikit-Learn, Joblib, Pandas, NumPy, HTTPX y BeautifulSoup4.
- **Base de datos:** PostgreSQL 16 + PostGIS (`agro_obs_diaria`, `agro_ingesta_logs`).
- **Infraestructura:** Docker y Docker Compose.

```text
agro_alerta/
├── backend/
│   ├── app/
│   │   ├── api/v1/intelligence.py        # Endpoints REST agroclimáticos, predicción y sync
│   │   ├── services/ml_engine.py         # Motor de inferencia FAO-56, heladas y campaña
│   │   ├── services/weather_ingestion.py # Scraper SENAMHI, respaldo Open-Meteo y scheduler 07:30
│   │   └── main.py                       # Inicialización FastAPI, lifespan y CORS
│   ├── Dockerfile
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── pages/Dashboard.tsx           # Panel ejecutivo regional
│   │   ├── pages/Climate.tsx             # Monitoreo diario e índices WMO-No. 1203
│   │   ├── pages/ModulePlaceholder.tsx   # Mapa, Alertas, Predictivo, Prescriptivo, Datasets, Agrícola, Reportes
│   │   └── services/intelligenceApi.ts   # Cliente Axios tipado
│   ├── Dockerfile
│   └── nginx.conf
├── intelligence/
│   └── artifacts/                        # Modelos calibrados (.joblib), series (.parquet) y reglas (.json)
└── docker-compose.yml                    # Orquestación de db (PostGIS), backend y frontend


7. Instalación y Ejecución del Sistema
Requisitos Previos
Docker Desktop (con Docker Compose v2) y Git + Git LFS (para descargar los artefactos entrenados .joblib).

Puertos locales disponibles: 5173 (Frontend), 8000 (Backend API) y 5432 (PostgreSQL/PostGIS).

Ejecución Rápida con Docker Compose (Recomendado)
Clonar el repositorio:

Bash
git clone [https://github.com/](https://github.com/)<TU_USUARIO>/agro_alerta.git
cd agro_alerta
Construir y levantar todos los servicios en segundo plano:

Bash
docker compose up -d --build
Al iniciar por primera vez, el backend crea automáticamente las tablas en PostgreSQL, carga el histórico validado de SENAMHI y activa el planificador diario de las 07:30 a. m..

Acceder a la plataforma:

Aplicación Web: http://localhost:5173

Documentación Interactiva API (Swagger): http://localhost:8000/docs

Estado del sistema: http://localhost:8000/api/v1/health

Comandos útiles de administración Docker:

Bash
# Ejecutar sincronización inmediata de datos SENAMHI / Open-Meteo
curl -X POST http://localhost:8000/api/v1/sync

# Ver registros del backend en tiempo real
docker compose logs -f backend

# Detener los contenedores al finalizar
docker compose down
8. Flujo de Trabajo con Git (Clonar y Subir Cambios)
Dado que el modelo calibrado multi-horizonte (intelligence/artifacts/modelo_heladas_calibrado_1_3d.joblib) supera los 100 MB, el repositorio utiliza Git LFS para versionar los artefactos .joblib.

Para clonar el proyecto en otra máquina (con todos los modelos):
Bash
git lfs install
git clone [https://github.com/](https://github.com/)<TU_USUARIO>/agro_alerta.git
cd agro_alerta
git lfs pull
Para guardar y subir nuevos cambios al repositorio (push):
Bash
# 1. Verificar archivos modificados y rastreo de modelos
git status

# 2. Preparar los cambios
git add .

# 3. Crear commit descriptivo
git commit -m "Actualiza modelos agroclimaticos, ingesta diaria y vistas operativas"

# 4. Subir cambios y objetos LFS a la rama principal
git push -u origin main
9. Conclusiones y Alcance Operativo
Integración efectiva ciencia–ingeniería: La combinación de estándares meteorológicos internacionales (WMO-No. 488 / 1203), variables psicrométricas FAO-56 y modelos de ensamble calibrados permite anticipar eventos de helada en Ayacucho con alta capacidad discriminante (ROC-AUC 0.956 a 24 horas).

Continuidad operativa garantizada: El esquema híbrido de ingesta diaria (portal SENAMHI + respaldo satelital Open-Meteo en PostgreSQL) asegura que la plataforma mantenga sus series actualizadas de forma autónoma sin intervención manual.

Soporte a la decisión: AgroAlerta constituye una herramienta técnica de apoyo para gobiernos locales, agencias agrarias y productores; no sustituye los avisos meteorológicos oficiales emitidos por SENAMHI ni las evaluaciones de campo de los especialistas agrónomos.
