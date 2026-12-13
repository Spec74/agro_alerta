# AgroAlerta frente a los sistemas de alerta temprana de referencia mundial

Fecha: 13 de diciembre de 2026 · Complementa a [auditoria-estandares-interfaz.md](auditoria-estandares-interfaz.md).

**Pregunta:** ¿qué hacen los sistemas operativos de EE. UU., Europa, Asia, África y las regiones polares que AgroAlerta debe adoptar? ¿Y qué conviene adaptar, no copiar, a la realidad de Ayacucho?

## 1. Sistemas de referencia y lección aplicable

| Región / sistema | Qué hace bien | Lección para AgroAlerta | Estado en AgroAlerta |
| --- | --- | --- | --- |
| **EE. UU. — NWS (Frost/Freeze)** | Productos distintos según antelación y certeza: *Freeze Watch* (hasta 48 h, > 50 % de confianza) y *Freeze Warning* / *Frost Advisory* (hasta 24 h, > 80 %). Solo se emiten **dentro de la temporada de cultivo** definida localmente con fechas medianas de heladas. | Separar **vigilancia** (+48/+72 h, certeza "Possible") de **aviso** (+24 h, "Likely"). Ligar la alerta a la **campaña agrícola** (Sep–Abr) y no al calendario. | Parcial: la certeza CAP ya depende de la probabilidad y la fenología usa GDD. **Pendiente**: el tipo de mensaje *watch*/*warning* por horizonte. |
| **Europa — Meteoalarm (EUMETNET)** | Escala de 4 colores (verde/amarillo/naranja/rojo) ligada a **impactos**; mensajes en **CAP**; avisos por **polígono** desde 2021; verde no se considera alerta. | Misma escala en todos los módulos; polígonos distritales en CAP; no notificar el nivel verde. | **Implementado**: escala única de 4 niveles ↔ CAP Minor…Extreme (`/api/v1/escala-riesgo`). **Pendiente**: `<polygon>` distrital en el XML CAP. |
| **Perú — SENAMHI** | Avisos por niveles **blanco / amarillo / naranja / rojo** (nivel 1–4) con recomendaciones de INDECI. Es la **autoridad oficial**. | Hablar el mismo idioma: cada nivel muestra su equivalente SENAMHI y el sistema declara que **no sustituye** el aviso oficial. | **Implementado**: `nivel_aviso` 1–4 y `equivalente_senamhi` en la escala; nota legal en los reportes. Los datos oficiales se cargan importando el CSV del portal (Datasets), porque el portal exige verificación humana (Cloudflare Turnstile) y no admite descarga automatizada. |
| **Asia — JMA (Japón)** | Avisos de helada (霜注意報) por municipio, con umbrales de temperatura mínima ajustados a la estación del año y a la fase de los cultivos. | Umbrales **por etapa fenológica**, no un único 0 °C. | **Implementado** en todos los módulos: `crop_threshold_profile` (Tabla 4) es la fuente única; Agricultura muestra la tabla de etapas y Predicción/Prescripción el umbral de la etapa actual. |
| **África — Early Warnings for All (OMM/ONU)** | Cuatro pilares: conocimiento del riesgo, monitoreo y pronóstico, **difusión y comunicación**, y **preparación y respuesta**. Solo el 40 % de la población africana tiene acceso a alertas; la brecha está en la **difusión**. FAO trabaja los pilares 1 y 4 para la agricultura. | Una alerta que no llega no existe. Hacen falta canales de baja conectividad (SMS, WhatsApp, radio comunitaria) y protocolos de respuesta con la DRA. | Pilares 1 y 2 sólidos; pilar 4 parcial (protocolo en finca, FOGASA/SAC). **Pendiente pilar 3**: difusión fuera de la web. |
| **Ártico / Antártida** (p. ej. MET Norway / Yr; AMPS en la Antártida) | Operan con **datos escasos** y **conectividad mínima**: modelos de mesoescala, ensambles probabilísticos, APIs abiertas y productos ligeros. | Es el caso más parecido a la puna: pocas estaciones (5 para 116 distritos), cobertura móvil intermitente. Hay que comunicar la incertidumbre y funcionar sin conexión. | **Implementado**: bandas P10–P90 conformales, procedencia de datos y aviso de datos desactualizados. **Pendiente**: modo sin conexión (PWA). |

## 2. Cartografía del mapa vivo: estado y estándar

| Requisito (buenas prácticas OMM / ISO 19117 / términos de uso de los proveedores) | Antes | Ahora |
| --- | --- | --- |
| Mapa base sin restricciones y con licencia válida | CARTO Dark Matter mostraba la marca **"API KEY REQUIRED"** (CARTO exige clave desde 2025). | **Esri Dark Gray Canvas** (base + etiquetas), sin clave. |
| Atribución correcta del proveedor | El texto decía "OpenStreetMap contributors" incluso con CARTO o Esri. | Atribución generada del proveedor activo. |
| Barra de escala métrica | No existía. | `ScaleControl` métrico. |
| Sistema de referencia declarado | Implícito. | "WGS 84 / Web Mercator (EPSG:3857)" en el pie del mapa. |
| Leyenda con unidades y rango | Existía (gradiente + °C). | Se mantiene. |
| Fecha y estado (observado/pronóstico) | Existía. | Se mantiene, y se añade un aviso si la última observación tiene más de 48 h. |
| Controles legibles y sin solapes | Etiquetas `slate-700` sobre fondo oscuro; el HUD tapaba el selector; solape en tablet. | Corregido: contraste, HUD solo con el panel contraído y panel contraído por defecto bajo 1100 px. |
| Riesgo no comunicado solo por color | Marcadores solo con color. | Color + símbolo + texto + `aria-label`. |

## 3. Defectos funcionales corregidos en esta revisión

1. **Predicción y Prescripción sustituían en silencio el distrito.** Si un distrito no tenía registros DRA, se usaba la primera fila de la tabla: otro distrito con su estación. Ahora se usa la estación más cercana al distrito real, y un distrito inexistente devuelve 404.
2. **Riesgo de campaña inventado.** Los distritos sin datos DRA mostraban "32 %", un valor por defecto del código. Ahora devuelven `null` con `datos_dra_disponibles: false`, y la interfaz dice "Sin datos DRA".
3. **Boletín ilegible en modo oscuro.** El título, los encabezados y los valores tenían un color fijo `#172033`. Ahora siguen el tema y se fuerzan a negro solo al imprimir.
4. **Tarjetas de cultivo ilegibles en modo oscuro.** Usaban los fondos claros del tema claro. Corregido.
5. **Workflow de sincronización.** El secreto real del repositorio se llama `BACKEND_URL`; el workflow ahora acepta `RAILWAY_BACKEND_URL` o `BACKEND_URL`.

## 4. Hoja de ruta para un sistema operativo de nivel internacional

Ordenada por valor para el agricultor de Ayacucho y por esfuerzo.

| Prioridad | Trabajo | Referencia | Por qué en Ayacucho |
| --- | --- | --- | --- |
| 1 | **Difusión fuera de la web**: SMS y WhatsApp a productores registrados, y un boletín de audio en castellano y quechua chanka para radios comunitarias, generados desde el CAP. | EW4All pilar 3; Meteoalarm (CAP) | La alerta tiene que llegar a quien no abre una web. |
| 2 | **Modo sin conexión (PWA)**: último pronóstico en caché con su fecha visible. | Operación polar / ISO/IEC 25010 (disponibilidad) | La cobertura móvil es intermitente en la puna. |
| 3 | **Vigilancia frente a aviso**: `msgType`/`certainty` CAP por horizonte (+24 h aviso; +48/+72 h vigilancia) y `<polygon>` distrital. | NWS Freeze Watch/Warning; Meteoalarm | Reduce falsas alarmas y permite planificar el riego nocturno. |
| 4 | ~~Umbrales únicos por etapa~~ **Hecho**: Agricultura, Predicción, Prescripción y el mapa usan la Tabla 4. Trigo queda como referencial hasta tener parámetros GDD propios. | JMA; McMaster & Wilhelm | Antes, dos módulos daban umbrales distintos para el mismo cultivo. |
| 5 | **Verificación pública**: aciertos, falsas alarmas y Brier por estación y campaña, y corregir el MAE declarado en el informe (real: 1.20/1.31/1.35 °C). | IEEE 1012; práctica NWS de verificación | Sin métricas verificadas no hay confianza institucional. |
| 6 | **Validación con usuarios** (5–8 por perfil: agricultor, extensionista, DRA) con SUS ≥ 70. | ISO 9241-210 | Es la única forma de saber si la alerta se entiende y se usa. |
| 7 | **Más observaciones**: estaciones de bajo costo o convenios (DRA, municipios, universidades) para bajar de 23 distritos por estación. | OMM — densidad de redes | Con 5 estaciones el downscaling no se puede validar por distrito. |

## Fuentes

- [NWS Charleston — Frost/Freeze program](https://www.weather.gov/rlx/frost-freeze-information) · [NWS Atlanta — criterios de Freeze Watch/Warning](https://www.weather.gov/ffc/cold)
- [Meteoalarm — documentación de avisos](https://meteoalarm.readthedocs.io/en/latest/warnings.html) · [Encuesta EMMA/Meteoalarm (ASR, 2020)](https://asr.copernicus.org/articles/17/29/2020/) · [CAP y Meteoalarm (EFAS 2022)](https://european-flood.emergency.copernicus.eu/sites/default/files/AM/AM2022/5-1_EFAS-Annual-Meeting-2022_Kaltenberger_Hydro-Warnings-and-CAP,Meteoalarm.pdf)
- [Caretas — significado de los avisos SENAMHI](https://caretas.pe/medio-ambiente/senamhi-que-significan-los-avisos-meteorologicos-amarillo-naranja-y-rojo/) · [Aviso SENAMHI DZ13 (SINIA)](https://sinia.minam.gob.pe/sites/default/files/siar-puno/archivos/public/docs/aviso_258_155_dz13.pdf)
- [OMM — Plan de acción Early Warnings for All para África](https://wmo.int/news/media-centre/early-warnings-all-action-plan-africa-launched) · [OMM y FAO — alertas para la agricultura](https://wmo.int/ar/node/23018?book=22533)
- [CARTO — API key de basemaps](https://www.carto.com/basemaps/apikey/) · [Foro de Grafana — marca "API KEY REQUIRED"](https://community.grafana.com/t/geomap-carto-map-api-key-required-watermark/164268)
