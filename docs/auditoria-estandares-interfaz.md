# Auditoría de la interfaz de AgroAlerta frente a estándares ISO / IEC / IEEE

Fecha: 13 de diciembre de 2026 · Alcance: frontend React (`frontend/`), despliegue (Vercel / nginx) y contrato de la API que alimenta la interfaz.

El objetivo es pasar de un prototipo (PMV) a un sistema de alerta temprana apto para producción: que un agricultor o extensionista pueda **confiar** en lo que ve, **entenderlo** sin ayuda y **actuar** a tiempo.

## 1. Marco normativo aplicado

| Estándar | Qué exige para AgroAlerta |
| --- | --- |
| **ISO/IEC 25010:2023** (modelo de calidad del producto) | 9 características. Dos son clave aquí: *Interaction capability* (antes *Usability*; añade inclusividad y autodescripción) y *Safety* (nueva: restricción operativa, identificación de riesgos, **fallo seguro**, **advertencia de peligro**, integración segura). |
| **ISO 9241-110:2020** (principios de interacción) | Siete principios: adecuación a la tarea, autodescripción, conformidad con las expectativas, aprendibilidad, controlabilidad, robustez ante errores de uso y compromiso del usuario. |
| **ISO 9241-210:2019** (diseño centrado en el usuario) | Comprender el contexto de uso, especificar requisitos de usuario, diseñar soluciones y **evaluarlas con usuarios reales**. Es un proceso iterativo, no una lista de verificación. |
| **ISO 9241-112:2017** (presentación de la información) | La información debe ser detectable, legible, discriminable, interpretable y concisa, con unidades y procedencia explícitas. |
| **WCAG 2.2 = ISO/IEC 40500:2025** | Accesibilidad web. Nivel AA como mínimo: contraste de texto ≥ 4.5:1 (1.4.3), uso del color no exclusivo (1.4.1), mecanismo para saltar bloques (2.4.1), foco visible (2.4.7) y foco no oculto (2.4.11). |
| **ISO 22324:2022** (alertas codificadas por color) | Usar una escala de color de estado coherente (espectro verde → amarillo → rojo, con colores suplementarios) para comunicar severidad al público y a los primeros respondedores. |
| **IEC 62682:2022 / ISA-18.2** (gestión de alarmas) y **ISA-101** (HMI) | Fundamento del enfoque *Dark Cockpit*: la pantalla está "en silencio" en condiciones normales y solo resalta lo anormal; las alarmas se priorizan y no deben saturar al operador. |
| **OMM-N.º 1150** y **OASIS CAP v1.2** | Pronóstico basado en impactos y alertas interoperables (ya implementado en `/api/v1/alertas/cap`). |
| **ISO/IEC 27001:2022 (A.8.26)** y **OWASP ASVS v4 (14.4)** | Cabeceras de seguridad HTTP en la aplicación web publicada. |
| **IEEE 29148-2018** e **IEEE 1012-2016** | Requisitos verificables y trazables, y verificación/validación independiente. Cada requisito de la interfaz debe tener una prueba asociada. |

## 2. Contraste: estado anterior frente a lo exigido

| # | Hallazgo (estado anterior) | Estándar | Severidad | Estado |
| --- | --- | --- | --- | --- |
| 1 | 8 de 11 combinaciones de texto/fondo medidas no alcanzaban el contraste 4.5:1 (p. ej. `--text-subtle` 3.87:1, `--color-watch` sobre su fondo 3.84:1, `slate-500` en paneles del mapa 3.75:1). | WCAG 2.2 SC 1.4.3 | Alta | **Corregido**: tokens recalibrados y `slate-500` → `slate-400` en el mapa. |
| 2 | 34 textos de 9 px en el visor `/mapa` y en el layout: ilegibles a la intemperie y en pantallas de gama baja. | ISO 9241-112 (legibilidad) | Alta | **Corregido**: mínimo de 11 px en el mapa, el layout y los componentes. |
| 3 | Los marcadores de estación comunicaban el riesgo **solo por color** (verde/ámbar/rojo), sin texto ni nombre accesible. | WCAG 1.4.1, ISO 22324 | Alta | **Corregido**: etiqueta "▲ ALTO / ● MOD." visible, `aria-label` y `title` con el nivel de riesgo. |
| 4 | Si la sincronización con SENAMHI fallaba, el mapa mostraba datos de hace días **como si fueran vigentes** (solo una nota en el panel lateral). | ISO/IEC 25010:2023, *Safety*: fallo seguro y advertencia de peligro | **Crítica** | **Corregido**: aviso `role="status"` cuando la última observación tiene más de 48 h, o cuando no hay observaciones. |
| 5 | Sin mecanismo para saltar la navegación lateral con teclado. | WCAG 2.4.1 | Media | **Corregido**: enlace "Saltar al contenido principal" y `<main>` enfocable. |
| 6 | Foco visible solo en `button`, `a`, `input` y `select`; los controles personalizados no lo mostraban. | WCAG 2.4.7 | Media | **Corregido**: foco visible también para `[role=radio]` y `[tabindex]`. |
| 7 | El mapa no permitía elegir el escenario microclimático: el riesgo de **fondo de valle** (inversión térmica) quedaba oculto en un panel. | ISO 9241-110, adecuación a la tarea | Alta | **Corregido**: selector *Centroide / Fondo valle / Ladera* que recolorea los distritos, el filtro de riesgo y el *tooltip*. |
| 8 | Sin cabeceras de seguridad (CSP, HSTS, `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) en Vercel ni en nginx. | ISO/IEC 27001 A.8.26, OWASP ASVS 14.4 | Alta | **Corregido** en `vercel.json` y `nginx.conf` (CSP con *hash* del único script inline). |
| 9 | Un cultivo inválido podía aceptarse en `/mapa`; en `/prediccion/heladas` el rechazo dependía de un `Literal`. | ISO 9241-110, robustez ante errores | Media | **Corregido**: validación contra `CROP_CONFIG` con mensaje 422 claro. |
| 10 | Si Open-Meteo fallaba, Tw, el tipo de helada y la fenología se mostraban como "—" en toda la interfaz. | ISO/IEC 25010, fiabilidad (tolerancia a fallos) | Media | **Corregido**: respaldo con la HR observada reciente y campo `fuente_humedad_tw` para la trazabilidad. |
| 11 | El informe declara un MAE "< 0.85 °C", pero el artefacto del modelo registra **1.20 / 1.31 / 1.35 °C** (+24/+48/+72 h). | ISO/IEC 25010, exactitud funcional; IEEE 1012 | Alta (credibilidad) | **Pendiente**: corregir el informe o reentrenar. No se debe publicar la cifra de 0.85 °C. |
| 12 | Escala de riesgo de 3 niveles en el mapa (BAJO/MODERADO/ALTO) frente a 4 niveles en la fenología (añade CRÍTICO), con colores distintos entre módulos. | ISO 22324 (coherencia de la escala) | Media | **Corregido**: escala única BAJO/MODERADO/ALTO/CRÍTICO = verde/amarillo/naranja/rojo = CAP Minor/Moderate/Severe/Extreme, definida en `backend/app/services/risk_scale.py` (espejo en `frontend/src/lib/riskScale.ts`), publicada en `GET /api/v1/escala-riesgo` y comunicada con color + texto + símbolo. |
| 13 | Sin evaluación con usuarios reales (agricultores, extensionistas de la DRA). | ISO 9241-210 | Alta | **Pendiente**: pruebas de usabilidad en campo (5–8 usuarios por perfil, tareas críticas y SUS ≥ 70). |
| 14 | Sin modo sin conexión: en zonas altoandinas la cobertura móvil es intermitente. | ISO/IEC 25010, disponibilidad | Alta | **Pendiente**: PWA con *service worker*, guardando el último pronóstico con su fecha visible. |
| 15 | Interfaz solo en castellano técnico. | ISO/IEC 25010, inclusividad | Media | **Pendiente**: lenguaje llano en las alertas y versión en quechua (chanka) de los mensajes CAP. |
| 16 | Sin pruebas automáticas de accesibilidad ni E2E. | IEEE 1012, IEEE 29148 (trazabilidad) | Media | **Pendiente**: `axe-core` + Playwright en CI con WCAG 2.2 AA como criterio de aceptación. |

## 3. Lo que ya cumplía (fortalezas)

- `lang="es"`, `meta viewport` y respeto de `prefers-reduced-motion` y `prefers-color-scheme`.
- Más de 180 atributos ARIA/`role`, navegación con `aria-label` y un límite de errores por ruta (`RouteErrorBoundary`).
- Alertas exportables en OASIS CAP v1.2 (JSON y XML) y criterios FOGASA/SAC visibles.
- Enfoque *Dark Cockpit* coherente con ISA-101: fondo neutro y color reservado para lo anormal.
- Bandas P10–P90 conformales expuestas por horizonte: la incertidumbre se comunica en vez de ocultarse.

## 4. Ventaja competitiva: qué valor real aporta frente a SENAMHI y las apps genéricas

1. **Microclima a nivel de parcela**: escenarios de fondo de valle y ladera con DEM de 30 m. El aviso departamental no distingue en qué parte del distrito helará.
2. **Riesgo traducido al cultivo**: etapa fenológica por GDD, umbral de daño y tipo de helada (negra o blanca) se traducen en una acción concreta en finca.
3. **Honestidad operativa**: intervalos P10–P90, procedencia de cada dato y aviso de datos desactualizados. En alerta temprana, la confianza es el producto.
4. **Interoperabilidad**: CAP v1.2 permite redistribuir la alerta por SMS, radio comunitaria o el sistema nacional sin rehacer la integración.

Para que esa ventaja se materialice, faltan sobre todo los puntos 11 a 15: credibilidad de las métricas, validación con usuarios, funcionamiento sin conexión e inclusión lingüística.

## 5. Verificación de esta entrega

- `npm run build` sin errores; `vitest` 10/10; `oxlint` sin errores (solo avisos que ya existían).
- Contrastes recalculados con la fórmula de luminancia relativa de WCAG: todos los tokens corregidos ≥ 4.5:1.
- Backend: `pytest` 71/71, incluidos `tests/test_full_system_audit.py` y `tests/test_risk_scale.py`.

## Referencias

- [W3C — WCAG 2.2 aprobada como ISO/IEC 40500:2025](https://www.w3.org/WAI/news/2025-10-21/wcag22-iso)
- [ISO/IEC 25010:2023 — Product quality model](https://www.iso.org/standard/78176.html)
- [Johner Institute — cambios de ISO/IEC 25010:2023](https://blog.johner-institute.com/?p=14267)
- [ISO 22324:2022 — Guidelines for colour-coded alert](https://www.iso.org/standard/84559.html)
- [IEC 62682:2022 — Management of alarm systems for the process industries](https://webstore.iec.ch/publication/65543)
