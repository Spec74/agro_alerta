# Alertas por parcela: configuración

Los productores crean una cuenta, confirman su correo y registran sus parcelas con GPS o en el mapa
satelital. Cada parcela guarda: cultivo, fecha de siembra, coordenadas, altitud (Copernicus DEM o
declarada) y distrito (polígonos INEI). El backend revisa todas las parcelas a las 07:45 y 17:00
(America/Lima) y envía por Brevo las alertas nuevas.

## Variables en Railway (servicio del backend)

| Variable | Obligatoria | Valor |
| --- | --- | --- |
| `AUTH_SECRET` | Sí | Texto aleatorio de 48+ caracteres (`python -c "import secrets;print(secrets.token_urlsafe(48))"`). Si cambia, se cierran todas las sesiones. |
| `BREVO_API_KEY` | Sí | Clave API de Brevo con permiso de correos transaccionales. |
| `BREVO_SENDER_EMAIL` | Sí | Remitente **verificado** en Brevo (Configuración > Remitentes, dominio, IP). |
| `BREVO_SENDER_NAME` | No | Por defecto `AgroAlerta Ayacucho`. |
| `PUBLIC_APP_URL` | Sí | URL del frontend en Vercel (enlaces de confirmación, contraseña y baja). |
| `PUBLIC_API_URL` | Recomendada | URL pública del backend (baja en un clic, cabecera List-Unsubscribe). |
| `BREVO_SMS_SENDER` | No | Remitente SMS (máx. 11 caracteres). Solo con créditos SMS en Brevo. |
| `ALERTS_DRY_RUN` | No | `true` para registrar sin enviar. |

Las tablas (`agro_usuarios`, `agro_parcelas`, `agro_tokens_enlace`, `agro_alertas_enviadas`) se crean
solas al iniciar la API en el mismo PostgreSQL.

## Criterios de alerta

- **Helada:** probabilidad (82 escenarios ECMWF + NOAA en el punto y a la altitud de la parcela) de que
  la mínima no supere el umbral de alerta y el de daño del cultivo en su etapa actual (Tabla 4; etapa
  por grados-día desde la siembra). CRÍTICO si P(daño) ≥ 50 %; ALTO si P(daño) ≥ 25 % o P(alerta) ≥ 60 %;
  MODERADO si P(alerta) ≥ 30 %.
- **Pocas lluvias tras la siembra:** siembra en los últimos 30 días y semana siguiente con menos de 5 mm
  probables (ALTO si incluso el escenario húmedo trae menos de 5 mm).
- Cada evento se envía una vez por parcela, fecha, canal y nivel; si el nivel sube, se vuelve a avisar.
- SMS solo para niveles ALTO y CRÍTICO.

## Privacidad (Ley 29733)

Consentimiento fechado y versionado, descarga de datos, eliminación de la cuenta, baja de alertas en un
clic (RFC 8058) y política en `/privacidad`.
