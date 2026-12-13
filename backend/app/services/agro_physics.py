"""
Módulo de Física Agrometeorológica Andina y Fenología Dinámica (AgroAlerta) - v2 corregida.

Incluye:
1. Temperatura de Bulbo Húmedo (Tw) ajustada por presión atmosférica FAO-56.
2. Grados-Día de Crecimiento (GDD) con manejo explícito de datos faltantes y
   umbrales de ALERTA / DAÑO SEVERO por etapa fenológica.
3. Corrección térmica topográfica (TPI + CAD + inversión nocturna), RELATIVA a una
   estación de referencia para no contar dos veces el microclima que la estación
   ya incluye en su propia medición.

NOTAS DE RIGOR (leer antes de exponer resultados al usuario final)
- Los umbrales por etapa (`etapas`) son heurísticos y NO están calibrados con datos
  locales. Los de papa provienen de la literatura andina (p. ej. Condori et al., 2014);
  los de maíz, quinua, cebada y haba deben respaldarse con fuentes propias.
- Los valores "umbral_alerta" NO son LT10 en sentido estricto (algunos son > 0 °C):
  son márgenes de alerta preventiva. Se conservan los nombres de campo del API
  (`umbral_alerta_lt10_c`, `umbral_severo_lt50_c`) por compatibilidad con el frontend.
- `PERDIDA_INDICATIVA_PCT` es una tabla indicativa, no un modelo de pérdidas calibrado.
- Los coeficientes ALPHA_* y las escalas del offset topográfico están SIN calibrar.
  Usa `calibrate_offset_coefficients` cuando haya datos suficientes (hoy hay 5 estaciones).
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd

# ---------------------------------------------------------------------------
# Constantes del offset topográfico (sin calibrar; ver nota de rigor)
# ---------------------------------------------------------------------------
ALPHA_TPI = 0.95          # peso de la posición topográfica (°C por unidad normalizada)
ALPHA_CAD = 1.85          # peso del drenaje/acumulación de aire frío
TPI2500_SCALE_M = 120.0   # normalización de TPI_2500
CAD_SCALE = 2.5           # normalización de CAD (depende de las constantes del script DEM)
OFFSET_MIN_C = -3.5
OFFSET_MAX_C = 1.5

# Fecha de siembra referencial (mes, día) por cultivo. AJUSTAR con el calendario
# agrícola local (DRA/MIDAGRI Ayacucho); hoy todos usan la campaña grande estándar.
SIEMBRA_REFERENCIAL: dict[str, tuple[int, int]] = {
    "papa": (10, 15),
    "maiz": (10, 15),
    "quinua": (10, 15),
    "cebada": (10, 15),
    "haba": (10, 15),
}

# Pérdida potencial INDICATIVA por nivel: (helada blanca, helada negra).
PERDIDA_INDICATIVA_PCT: dict[str, tuple[int, int]] = {
    "CRITICO": (45, 65),
    "ALTO": (15, 25),
    "MODERADO": (5, 5),
    "BAJO": (0, 0),
}
_NIVELES = ["BAJO", "MODERADO", "ALTO", "CRITICO"]

# etapas: (gdd_min, gdd_max, nombre, umbral_alerta, umbral_severo)
CROP_CONFIG: dict[str, dict] = {
    "papa": {
        "nombre": "Papa (Solanum tuberosum)",
        "t_base": 4.0,
        "t_upper": 28.0,
        "etapas": [
            (0, 220, "Emergencia", -1.5, -3.5),
            (220, 550, "Desarrollo vegetativo", -1.0, -2.5),
            (550, 950, "Floración e inicio tuberización", 1.0, -1.5),
            (950, 1400, "Llenado de tubérculo", 0.0, -2.0),
            (1400, 9999, "Senescencia / Cosecha", -2.0, -4.0),
        ],
    },
    "maiz": {
        "nombre": "Maíz amiláceo (Zea mays)",
        "t_base": 8.0,
        "t_upper": 30.0,
        "etapas": [
            (0, 200, "Emergencia (V1-V3)", 0.0, -2.0),
            (200, 700, "Crecimiento vegetativo", 0.5, -1.5),
            (700, 1100, "Panojado y espigamiento", 1.5, -0.5),
            (1100, 1600, "Llenado de grano", 1.0, -1.0),
            (1600, 9999, "Madurez fisiológica", -1.0, -3.0),
        ],
    },
    "quinua": {
        "nombre": "Quinua (Chenopodium quinoa)",
        "t_base": 3.0,
        "t_upper": 25.0,
        "etapas": [
            (0, 180, "Emergencia y cotiledón", -2.0, -4.5),
            (180, 650, "Ramificación y panojamiento", -3.0, -5.5),
            (650, 1050, "Antesis y grano lechoso", -1.0, -3.0),
            (1050, 1500, "Grano pastoso", -2.5, -4.5),
            (1500, 9999, "Madurez de cosecha", -4.0, -6.5),
        ],
    },
    "cebada": {
        "nombre": "Cebada (Hordeum vulgare)",
        "t_base": 4.0,
        "t_upper": 28.0,
        "etapas": [
            (0, 180, "Emergencia", -3.0, -6.0),
            (180, 600, "Macollaje y encañado", -3.5, -6.5),
            (600, 950, "Espigado y floración", -1.5, -3.5),
            (950, 9999, "Llenado de grano y madurez", -2.5, -5.0),
        ],
    },
    "haba": {
        "nombre": "Haba (Vicia faba)",
        "t_base": 3.0,
        "t_upper": 26.0,
        "etapas": [
            (0, 190, "Emergencia", -2.0, -4.5),
            (190, 500, "Desarrollo foliar", -1.5, -3.5),
            (500, 900, "Floración y cuajado de vaina", 0.0, -2.0),
            (900, 9999, "Llenado de grano verde", -1.0, -3.0),
        ],
    },
}


# Nombres de cultivo del catálogo DRA / reglas agronómicas -> clave de CROP_CONFIG.
CROP_ALIASES: dict[str, str] = {
    "PAPA": "papa",
    "MAIZ": "maiz",
    "MAIZ AMILACEO": "maiz",
    "QUINUA": "quinua",
    "CEBADA": "cebada",
    "HABA": "haba",
}


def crop_config_key(cultivo: str | None) -> str | None:
    """Clave de CROP_CONFIG para un nombre de cultivo (acepta 'PAPA', 'Maíz amiláceo', 'maiz')."""
    if not cultivo:
        return None
    import unicodedata

    text = unicodedata.normalize("NFKD", str(cultivo)).encode("ascii", "ignore").decode("ascii")
    text = " ".join(text.upper().replace("_", " ").split())
    if text.lower() in CROP_CONFIG:
        return text.lower()
    return CROP_ALIASES.get(text)


def crop_threshold_profile(cultivo: str | None, gdd_acumulado: float | None = None) -> dict | None:
    """
    Umbrales de helada de un cultivo derivados de la Tabla 4 (`CROP_CONFIG`): fuente única para
    todos los módulos. `umbral_helada_c` es el umbral de ALERTA de la etapa actual si se conoce
    el GDD acumulado; si no, el de la etapa más sensible (el más alto, criterio conservador).
    Devuelve None si el cultivo no tiene parámetros fenológicos (p. ej. trigo).
    """
    key = crop_config_key(cultivo)
    if key is None:
        return None
    cfg = CROP_CONFIG[key]
    etapas = [
        {
            "etapa": nombre,
            "gdd_min": g_min,
            "gdd_max": None if g_max >= 9999 else g_max,
            "umbral_alerta_c": alerta,
            "umbral_dano_c": severo,
        }
        for g_min, g_max, nombre, alerta, severo in cfg["etapas"]
    ]
    mas_sensible = max(etapas, key=lambda e: (e["umbral_alerta_c"], e["umbral_dano_c"]))
    ordenadas = sorted(etapas, key=lambda e: (e["umbral_alerta_c"], e["umbral_dano_c"]), reverse=True)

    etapa_actual = None
    if gdd_acumulado is not None:
        etapa_actual = next(
            (e for e in etapas if e["gdd_min"] <= gdd_acumulado < (e["gdd_max"] or float("inf"))),
            etapas[-1],
        )
    referencia = etapa_actual or mas_sensible
    return {
        "cultivo_clave": key,
        "cultivo": cfg["nombre"],
        "t_base_c": cfg["t_base"],
        "t_sup_c": cfg["t_upper"],
        "umbral_helada_c": referencia["umbral_alerta_c"],
        "umbral_dano_c": referencia["umbral_dano_c"],
        "criterio_umbral": "etapa_actual" if etapa_actual else "etapa_mas_sensible",
        "etapa_referencia": referencia["etapa"],
        "etapa_mas_sensible": mas_sensible,
        "etapas_criticas": [e["etapa"] for e in ordenadas[:2]],
        "etapas": etapas,
        "fuente": "Tabla 4 · agro_physics.CROP_CONFIG (GDD, McMaster & Wilhelm 1997)",
    }


# ---------------------------------------------------------------------------
# 1. Bulbo húmedo
# ---------------------------------------------------------------------------
def compute_wet_bulb_temperature(
    temp_c: np.ndarray | float,
    rh_pct: np.ndarray | float,
    altitud_m: np.ndarray | float,
) -> np.ndarray | float:
    """
    Temperatura de bulbo húmedo (Tw) con presión barométrica FAO-56 y 4 iteraciones
    de Newton-Raphson vectorizadas. Resuelve la ecuación psicrométrica, que a su vez
    es una aproximación (no una medición exacta). Para Tw < 0 °C se usa la presión de
    vapor sobre agua (no sobre hielo): error pequeño, pero existe.
    """
    t = np.asarray(temp_c, dtype=np.float64)
    rh = np.clip(np.asarray(rh_pct, dtype=np.float64), 1.0, 100.0)
    z = np.asarray(altitud_m, dtype=np.float64)

    p_kpa = 101.3 * np.power((293.0 - 0.0065 * z) / 293.0, 5.26)
    gamma = 0.000665 * p_kpa

    es_t = 0.6108 * np.exp((17.27 * t) / (t + 237.3))
    ea = (rh / 100.0) * es_t

    ln_ea = np.log(np.maximum(ea / 0.6108, 1e-6))
    td = (237.3 * ln_ea) / (17.27 - ln_ea)
    tw = td + 0.35 * (t - td)

    for _ in range(4):
        es_tw = 0.6108 * np.exp((17.27 * tw) / (tw + 237.3))
        delta_tw = (4098.0 * es_tw) / np.square(tw + 237.3)
        f_val = es_tw - gamma * (t - tw) - ea
        tw = tw - f_val / (delta_tw + gamma)

    out = np.round(tw, 2)
    return float(out) if np.ndim(out) == 0 else out


def classify_frost_type(tmin_c: float, tw_c: float, rh_pct: float) -> str:
    """
    Devuelve SIEMPRE uno de: SIN_HELADA, HELADA_BLANCA, HELADA_NEGRA (compatibilidad API).

    Reglas:
    - Tmin > 0.5 °C  -> SIN_HELADA (el aire no llega a congelar; Tw solo actúa como
      modificador en `evaluate_phenological_risk`, no define helada por sí sola).
    - Tw <= -1.5 °C y HR < 55 %  -> HELADA_NEGRA
    - Tw <= 0 °C y HR >= 65 %    -> HELADA_BLANCA
    - Banda intermedia (55 % <= HR < 65 %, o Tw > -1.5 con HR < 55): se parte en
      HR = 60 % (< 60 negra, >= 60 blanca). Umbral convencional, validar localmente.
    """
    if tmin_c > 0.5:
        return "SIN_HELADA"
    if tw_c <= -1.5 and rh_pct < 55.0:
        return "HELADA_NEGRA"
    if tw_c <= 0.0 and rh_pct >= 65.0:
        return "HELADA_BLANCA"
    return "HELADA_NEGRA" if rh_pct < 60.0 else "HELADA_BLANCA"


# ---------------------------------------------------------------------------
# 2. Fenología (GDD)
# ---------------------------------------------------------------------------
def _fecha_siembra_default(cultivo: str, hoy: date) -> date:
    mes, dia = SIEMBRA_REFERENCIAL.get(cultivo, (10, 15))
    candidata = date(hoy.year, mes, dia)
    return candidata if hoy >= candidata else date(hoy.year - 1, mes, dia)


def compute_gdd(
    obs_df: pd.DataFrame,
    cfg: dict,
    fecha_siembra: date,
    hasta: date,
    ajuste_temp_c: float = 0.0,
) -> dict:
    """
    GDD acumulado (método de corte horizontal sobre Tmax/Tmin) desde la siembra.
    - Huecos de hasta 3 días se interpolan; no se inventan valores fijos.
    - Los días sin dato se excluyen y el acumulado se escala por la cobertura
      (supone que los días faltantes se parecen a los observados).
    - `ajuste_temp_c` permite corregir la serie de la estación al distrito
      (p. ej. por altitud) antes de acumular.
    """
    n_esperados = max((hasta - fecha_siembra).days + 1, 0)
    if n_esperados == 0 or obs_df is None or obs_df.empty:
        return {"gdd": 0.0, "cobertura_pct": 0.0, "dias_con_dato": 0, "dias_esperados": n_esperados}

    df = obs_df[["fecha", "tmax_c", "tmin_c"]].copy()
    df["fecha"] = pd.to_datetime(df["fecha"]).dt.date
    df = df[(df["fecha"] >= fecha_siembra) & (df["fecha"] <= hasta)]
    df = df.sort_values("fecha").drop_duplicates("fecha")
    df[["tmax_c", "tmin_c"]] = (
        df[["tmax_c", "tmin_c"]].astype(float).interpolate(limit=3, limit_area="inside")
    )
    df = df.dropna(subset=["tmax_c", "tmin_c"])
    if df.empty:
        return {"gdd": 0.0, "cobertura_pct": 0.0, "dias_con_dato": 0, "dias_esperados": n_esperados}

    tmax = np.minimum(df["tmax_c"].to_numpy() + ajuste_temp_c, cfg["t_upper"])
    tmin = np.maximum(df["tmin_c"].to_numpy() + ajuste_temp_c, cfg["t_base"])
    gdd_obs = float(np.maximum(0.0, (tmax + tmin) / 2.0 - cfg["t_base"]).sum())

    n_validos = len(df)
    cobertura = min(n_validos / n_esperados, 1.0)
    return {
        "gdd": gdd_obs / cobertura,
        "cobertura_pct": round(100.0 * cobertura, 1),
        "dias_con_dato": n_validos,
        "dias_esperados": n_esperados,
    }


def evaluate_phenological_risk(
    obs_df: pd.DataFrame,
    cultivo: str = "papa",
    fecha_siembra: date | None = None,
    *,
    tmin_pronosticada: float,
    tw_pronosticada: float,
    rh_pronosticada: float,
    ajuste_temp_c: float = 0.0,
    usar_tw_como_dano: bool = False,
    hoy: date | None = None,
) -> dict:
    """
    Evalúa riesgo fenológico por helada.

    Variable de daño: Tmin pronosticada (los umbrales están definidos en temperatura del
    aire). Tw NO se compara directamente con los umbrales, porque Tw <= T siempre y eso
    sobreestima el riesgo; en su lugar, una helada NEGRA (aire seco) eleva un nivel el
    riesgo cuando ya era MODERADO o ALTO. `usar_tw_como_dano=True` restaura el
    comportamiento anterior (min(Tmin, Tw)) solo para comparación.

    Parámetros de pronóstico obligatorios (keyword-only) para evitar riesgos "por defecto".
    Lanza ValueError si el cultivo no existe (el API debería responder 422).
    """
    clave = cultivo.lower()
    if clave not in CROP_CONFIG:
        raise ValueError(f"Cultivo no soportado: {cultivo!r}. Opciones: {sorted(CROP_CONFIG)}")
    cfg = CROP_CONFIG[clave]

    hoy = hoy or date.today()
    aviso = None
    if fecha_siembra is None:
        fecha_siembra = _fecha_siembra_default(clave, hoy)
    dias_desde_siembra = (hoy - fecha_siembra).days
    if dias_desde_siembra < 0:
        aviso = "La fecha de siembra es futura: GDD = 0."
    elif dias_desde_siembra > 300:
        aviso = "La campaña indicada parece terminada; proporcione fecha_siembra de la campaña actual."

    g = compute_gdd(obs_df, cfg, fecha_siembra, hoy, ajuste_temp_c)
    gdd_acum = g["gdd"]

    etapa_actual, lt10, lt50 = cfg["etapas"][-1][2], cfg["etapas"][-1][3], cfg["etapas"][-1][4]
    for g_min, g_max, nombre_etapa, u_alerta, u_severo in cfg["etapas"]:
        if g_min <= gdd_acum < g_max:
            etapa_actual, lt10, lt50 = nombre_etapa, u_alerta, u_severo
            break

    tipo_helada = classify_frost_type(tmin_pronosticada, tw_pronosticada, rh_pronosticada)
    temp_dano = min(tmin_pronosticada, tw_pronosticada) if usar_tw_como_dano else tmin_pronosticada

    if temp_dano <= lt50:
        nivel = "CRITICO"
    elif temp_dano <= lt10:
        nivel = "ALTO"
    elif temp_dano <= lt10 + 1.5:
        nivel = "MODERADO"
    else:
        nivel = "BAJO"

    if tipo_helada == "HELADA_NEGRA" and nivel in ("MODERADO", "ALTO"):
        nivel = _NIVELES[_NIVELES.index(nivel) + 1]

    perdida = PERDIDA_INDICATIVA_PCT[nivel][1 if tipo_helada == "HELADA_NEGRA" else 0]

    return {
        "cultivo": cfg["nombre"],
        "fecha_siembra": fecha_siembra.isoformat(),
        "gdd_acumulado": round(gdd_acum, 1),
        "etapa_fenologica": etapa_actual,
        "umbral_alerta_lt10_c": lt10,
        "umbral_severo_lt50_c": lt50,
        "temp_bulbo_humedo_c": round(float(tw_pronosticada), 2),
        "tipo_helada": tipo_helada,
        "nivel_riesgo_fenologico": nivel,
        "perdida_potencial_sin_accion_pct": perdida,
        # --- campos nuevos (no rompen el frontend existente) ---
        "perdida_indicativa": True,
        "temperatura_dano_usada_c": round(float(temp_dano), 2),
        "cobertura_datos_pct": g["cobertura_pct"],
        "gdd_confiable": g["cobertura_pct"] >= 50.0,
        "dias_desde_siembra": dias_desde_siembra,
        "aviso": aviso,
    }


# ---------------------------------------------------------------------------
# 3. Corrección topográfica
# ---------------------------------------------------------------------------
def compute_i_rad(cloud_cover_pct: float | np.ndarray, wind_speed_ms: float | np.ndarray):
    """Índice de enfriamiento radiativo nocturno (0 = nublado/ventoso, 1 = despejado/calma)."""
    nub = np.clip(np.asarray(cloud_cover_pct, dtype=np.float64), 0.0, 100.0)
    u = np.clip(np.asarray(wind_speed_ms, dtype=np.float64), 0.0, 20.0)
    return ((1.0 - nub / 100.0) ** 1.5) * np.exp(-u / 3.5)


def _topo_term(tpi_2500_m, cad_index, alpha_tpi: float, alpha_cad: float):
    tpi_norm = np.clip(np.asarray(tpi_2500_m, dtype=np.float64) / TPI2500_SCALE_M, -1.5, 1.5)
    cad_norm = np.clip(np.asarray(cad_index, dtype=np.float64) / CAD_SCALE, 0.0, 1.5)
    return alpha_tpi * tpi_norm - alpha_cad * cad_norm


def compute_topographic_thermal_offset(
    tpi_2500_m: float,
    cad_index: float,
    cloud_cover_pct: float,
    wind_speed_ms: float,
    tpi_ref_m: float = 0.0,
    cad_ref: float = 0.0,
    alpha_tpi: float | None = None,
    alpha_cad: float | None = None,
):
    """
    Ajuste térmico nocturno (°C) del sitio RELATIVO a una referencia:

        offset = I_rad * ( f(TPI, CAD)_sitio - f(TPI, CAD)_referencia )

    Para proyectar a un distrito desde una estación, pasa en `tpi_ref_m` y `cad_ref` los
    descriptores de ESA estación: así no se descuenta dos veces el efecto de cuenca que
    la estación ya incluye en sus lecturas. Con la referencia por defecto (0, 0) se
    obtiene el comportamiento absoluto anterior.
    Admite escalares o arreglos NumPy.
    """
    a_t = ALPHA_TPI if alpha_tpi is None else alpha_tpi
    a_c = ALPHA_CAD if alpha_cad is None else alpha_cad
    i_rad = compute_i_rad(cloud_cover_pct, wind_speed_ms)
    delta = _topo_term(tpi_2500_m, cad_index, a_t, a_c) - _topo_term(tpi_ref_m, cad_ref, a_t, a_c)
    out = np.round(np.clip(i_rad * delta, OFFSET_MIN_C, OFFSET_MAX_C), 2)
    return float(out) if np.ndim(out) == 0 else out


def calibrate_offset_coefficients(df: pd.DataFrame) -> dict:
    """
    Ajusta ALPHA_TPI y ALPHA_CAD por mínimos cuadrados.
    Columnas requeridas (una fila por estación-noche, anomalía respecto a la referencia):
      anomalia_c  : Tmin observada - Tmin predicha por el gradiente altitudinal
      i_rad       : índice radiativo de esa noche (`compute_i_rad`)
      tpi_norm    : clip(TPI_2500 / TPI2500_SCALE_M, -1.5, 1.5)
      cad_norm    : clip(CAD / CAD_SCALE, 0, 1.5)
    Con pocas estaciones el ajuste NO es confiable: revisa `n` y usa
    `leave_one_station_out` antes de adoptar los coeficientes.
    """
    d = df.dropna(subset=["anomalia_c", "i_rad", "tpi_norm", "cad_norm"])
    x = np.column_stack([d["i_rad"] * d["tpi_norm"], -d["i_rad"] * d["cad_norm"]])
    y = d["anomalia_c"].to_numpy()
    if len(d) < 3:
        raise ValueError("Datos insuficientes para calibrar (mínimo 3 observaciones).")
    coef, *_ = np.linalg.lstsq(x, y, rcond=None)
    rmse = float(np.sqrt(np.mean((x @ coef - y) ** 2)))
    return {"alpha_tpi": float(coef[0]), "alpha_cad": float(coef[1]), "rmse_c": rmse, "n": int(len(d))}


def leave_one_station_out(df: pd.DataFrame, col_estacion: str = "estacion_id") -> dict[str, float]:
    """RMSE (°C) de predecir cada estación con coeficientes ajustados sin ella."""
    resultados: dict[str, float] = {}
    for est in df[col_estacion].unique():
        train, test = df[df[col_estacion] != est], df[df[col_estacion] == est]
        try:
            c = calibrate_offset_coefficients(train)
        except ValueError:
            continue
        x = np.column_stack([test["i_rad"] * test["tpi_norm"], -test["i_rad"] * test["cad_norm"]])
        pred = x @ np.array([c["alpha_tpi"], c["alpha_cad"]])
        resultados[str(est)] = float(np.sqrt(np.mean((pred - test["anomalia_c"].to_numpy()) ** 2)))
    return resultados
