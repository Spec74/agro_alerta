"""
Evalúa el modelo de riesgo de campaña con validación Leave-One-Campaign-Out (LOCO) y guarda
las métricas reales en intelligence/artifacts/metricas_modelo_campana.json.

El backend publica estas cifras en /api/v1/prediccion/metricas; no deben escribirse a mano.

Ejecutar desde la raíz del repositorio:
    python scripts/evaluate_campaign_model.py
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.metrics import brier_score_loss, recall_score, roc_auc_score

ARTIFACTS = Path("intelligence/artifacts")


def main() -> None:
    artifact = joblib.load(ARTIFACTS / "modelo_riesgo_campana.joblib")
    data = pd.read_parquet(ARTIFACTS / "riesgo_distrital_campana.parquet")
    features = artifact["features"]
    threshold = float(artifact["umbral_siniestro_pct"])
    target = (data["pct_perdida"] >= threshold).astype(int)

    probabilities = np.full(len(data), np.nan)
    campaigns = sorted(data["campana"].astype(str).unique())
    evaluated = []
    for campaign in campaigns:
        test = (data["campana"].astype(str) == campaign).to_numpy()
        if target[~test].nunique() < 2:
            continue
        model = clone(artifact["modelo"]).fit(data.loc[~test, features], target[~test])
        probabilities[test] = model.predict_proba(data.loc[test, features])[:, 1]
        evaluated.append(campaign)

    valid = ~np.isnan(probabilities)
    y_true, y_prob = target[valid], probabilities[valid]
    metrics = {
        "modelo": artifact.get("nombre_modelo", "Random Forest"),
        "estandar_verificacion": "Leave-One-Campaign-Out (LOCO)",
        "umbral_siniestro_pct": threshold,
        "roc_auc_loco": round(float(roc_auc_score(y_true, y_prob)), 3),
        "pod_recall": round(float(recall_score(y_true, y_prob >= 0.5)), 3),
        "brier_score": round(float(brier_score_loss(y_true, y_prob)), 3),
        "tasa_base_siniestro": round(float(y_true.mean()), 3),
        "n_registros": int(valid.sum()),
        "campanas_evaluadas": evaluated,
        "generado_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    out = ARTIFACTS / "metricas_modelo_campana.json"
    out.write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(metrics, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
