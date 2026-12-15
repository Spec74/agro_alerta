"""Cuentas de productores, parcelas con GPS y alertas por parcela (SQLite en memoria)."""
from datetime import date, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.pool import StaticPool

from app.accounts import alerts, db, notifications, security
from app.api.v1 import accounts as accounts_api
from app.core.config import settings
from app.main import app
from app.services.ensemble_forecast import summarize_ensemble

AYACUCHO = {"lat": -13.1588, "lon": -74.2232}  # ciudad de Ayacucho (distrito 050101)
PASSWORD = "Quinua-Cosecha-2026"


@pytest.fixture()
def client(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    db.set_engine(engine)
    assert db.init_accounts_db()
    monkeypatch.setattr(settings, "auth_secret", "secreto-de-prueba-con-longitud-suficiente-123")
    monkeypatch.setattr(settings, "sync_api_key", "clave-sync")
    monkeypatch.setattr(settings, "public_app_url", "https://agroalerta.test")
    outbox = []

    def fake_send(to_email, to_name, subject, html_body, text_body, unsubscribe_url=None, tags=None):
        outbox.append({"to": to_email, "subject": subject, "text": text_body, "html": html_body})
        return {"estado": "enviado", "id_proveedor": f"msg-{len(outbox)}", "detalle": None}

    monkeypatch.setattr(accounts_api, "send_email", fake_send)
    monkeypatch.setattr(alerts, "send_email", fake_send)
    monkeypatch.setattr(accounts_api, "terrain_elevation", lambda lat, lon: 2761.0)
    accounts_api._attempts.clear()
    test_client = TestClient(app)
    test_client.outbox = outbox
    yield test_client
    db.set_engine(create_engine("sqlite://"))


def _token_from(mail, path):
    text = mail["text"]
    start = text.index(f"{path}?token=") + len(f"{path}?token=")
    return text[start:].split()[0]


def _register_and_login(client, email="productora@example.com"):
    r = client.post("/api/v1/cuenta/registro", json={
        "email": email, "password": PASSWORD, "nombre": "Rosa Quispe",
        "telefono": "987654321", "acepta_terminos": True, "acepta_alertas": True,
    })
    assert r.status_code == 202
    token = _token_from(client.outbox[-1], "/verificar")
    assert client.post("/api/v1/cuenta/verificar", json={"token": token}).status_code == 200
    r = client.post("/api/v1/cuenta/ingresar", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_password_hashing_and_session_token():
    stored = security.hash_password(PASSWORD)
    assert stored.startswith("pbkdf2_sha256$600000$")
    assert security.verify_password(PASSWORD, stored)
    assert not security.verify_password("otra-clave-123", stored)
    token = security.issue_session_token("s" * 40, "u1", "pv", 1)
    assert security.read_session_token("s" * 40, token)["sub"] == "u1"
    assert security.read_session_token("t" * 40, token) is None
    assert security.password_problem("corta") is not None
    assert security.password_problem("aaaaaaaaaaaa") is not None


def test_register_requires_verification_and_does_not_leak(client):
    body = {"email": "Juan@Example.com", "password": PASSWORD, "nombre": "Juan Huamán",
            "acepta_terminos": True, "acepta_alertas": True}
    assert client.post("/api/v1/cuenta/registro", json=body).status_code == 202
    # El correo queda normalizado y no se puede ingresar sin verificar.
    r = client.post("/api/v1/cuenta/ingresar", json={"email": "juan@example.com", "password": PASSWORD})
    assert r.status_code == 403
    # Registrar de nuevo el mismo correo responde igual (no revela que existe).
    assert client.post("/api/v1/cuenta/registro", json=body).json()["mensaje"].startswith("Te enviamos")
    assert client.post("/api/v1/cuenta/registro", json={**body, "acepta_terminos": False}).status_code == 422
    assert client.post("/api/v1/cuenta/registro", json={**body, "email": "x@y.pe", "password": "123"}).status_code == 422
    r = client.post("/api/v1/cuenta/ingresar", json={"email": "juan@example.com", "password": "Equivocada-2026"})
    assert r.status_code == 401
    assert client.post("/api/v1/cuenta/recuperar", json={"email": "nadie@example.com"}).status_code == 202


def test_parcels_with_gps_belong_to_their_owner(client):
    headers = _register_and_login(client)
    assert client.get("/api/v1/cuenta/yo", headers=headers).json()["telefono"] == "+51987654321"
    payload = {"nombre": "Chacra Huatatas", "cultivo": "Papa", "fecha_siembra": (date.today() - timedelta(days=40)).isoformat(),
               "origen_ubicacion": "gps", "precision_m": 8, **AYACUCHO}
    r = client.post("/api/v1/parcelas", json=payload, headers=headers)
    assert r.status_code == 201, r.text
    parcel = r.json()
    assert parcel["ubigeo"] == "050101" and parcel["cultivo"] == "papa" and parcel["altitud_m"] == 2761.0
    assert "Copernicus" in parcel["origen_altitud"]
    # Fuera de Ayacucho (Lima) se rechaza.
    assert client.post("/api/v1/parcelas", json={**payload, "lat": -12.05, "lon": -75.0}, headers=headers).status_code == 422
    # Otro usuario no ve ni modifica la parcela.
    other = _register_and_login(client, "vecino@example.com")
    assert client.get("/api/v1/parcelas", headers=other).json()["parcelas"] == []
    assert client.patch(f"/api/v1/parcelas/{parcel['id']}", json={"nombre": "Mía"}, headers=other).status_code == 404
    assert client.get("/api/v1/parcelas", headers={}).status_code == 401
    r = client.patch(f"/api/v1/parcelas/{parcel['id']}", json={"cultivo": "maiz"}, headers=headers)
    assert r.json()["cultivo"] == "maiz"


def _fake_forecast(tmin_value, rain_value=3.0):
    def fake(lat, lon, elevation_m, calibration=None, topo=None, frost_thresholds=None, station_id=None):
        today = date.today()
        times = [(today + timedelta(days=i)).isoformat() for i in range(15)]
        daily = {"time": times}
        for m in range(40):
            daily[f"temperature_2m_min_member{m:02d}"] = [tmin_value + (m % 5) * 0.2] * 15
            daily[f"precipitation_sum_member{m:02d}"] = [rain_value] * 15
        return {**summarize_ensemble(daily, calibration, topo, frost_thresholds), "fuente": "prueba", "generado_utc": "x"}
    return fake


def test_dispatch_sends_once_per_event_and_respects_unsubscribe(client, monkeypatch):
    headers = _register_and_login(client)
    client.post("/api/v1/parcelas", json={"nombre": "Papa alta", "cultivo": "papa", "origen_ubicacion": "mapa",
                                          "fecha_siembra": (date.today() - timedelta(days=70)).isoformat(), **AYACUCHO},
                headers=headers)
    monkeypatch.setattr(alerts, "fetch_district_ensemble", _fake_forecast(-3.0))
    sent_before = len(client.outbox)
    r = client.post("/api/v1/alertas/despachar", headers={"X-Sync-Key": "clave-sync"})
    assert r.status_code == 200 and r.json()["correos"] == 1
    mail = client.outbox[-1]
    assert "helada" in mail["subject"].lower() and "Papa alta" in mail["text"]
    assert "/baja?token=" in mail["text"]
    assert any(day in mail["text"] for day in alerts.WEEKDAYS_ES), "el día debe ir en castellano"
    assert "172 escenarios" in mail["html"]
    # El productor ve el aviso enviado en Mis parcelas.
    sent = client.get("/api/v1/cuenta/yo/avisos", headers=headers).json()["avisos"]
    assert sent and sent[0]["parcela"] == "Papa alta" and sent[0]["canal"] == "email" and sent[0]["estado"] in ("enviado", "simulado")
    # Queda registrada la hora del despacho: tras un reinicio no se repite.
    assert alerts._read_last_run() is not None
    # Segunda ejecución con el mismo pronóstico: no se repite el correo.
    assert client.post("/api/v1/alertas/despachar", headers={"X-Sync-Key": "clave-sync"}).json()["correos"] == 0
    assert len(client.outbox) == sent_before + 1
    assert client.post("/api/v1/alertas/despachar", headers={"X-Sync-Key": "mala"}).status_code == 401
    # Baja en un clic: ya no recibe alertas.
    token = _token_from(mail, "/baja")
    assert client.post(f"/api/v1/cuenta/baja?token={token}").status_code == 200
    with db.get_engine().begin() as conn:
        conn.execute(db.deliveries.delete())
    assert client.post("/api/v1/alertas/despachar", headers={"X-Sync-Key": "clave-sync"}).json()["correos"] == 0


def test_parcel_status_uses_crop_stage_thresholds(client, monkeypatch):
    headers = _register_and_login(client)
    parcel = client.post("/api/v1/parcelas", json={"nombre": "Maíz", "cultivo": "maiz", "origen_ubicacion": "gps",
                                                   "fecha_siembra": (date.today() - timedelta(days=100)).isoformat(),
                                                   **AYACUCHO}, headers=headers).json()
    monkeypatch.setattr(alerts, "fetch_district_ensemble", _fake_forecast(8.0))
    status = client.get(f"/api/v1/parcelas/{parcel['id']}/estado", headers=headers).json()
    assert status["nivel"] == "BAJO" and status["gdd_acumulado"] > 0
    assert status["criterio_etapa"] == "etapa_actual"
    assert {e["peligro"] for e in status["eventos"]} == {"helada"}
    assert alerts.frost_level(70, 10) == "ALTO" and alerts.frost_level(90, 60) == "CRITICO" and alerts.frost_level(35, 0) == "MODERADO"


def test_recent_sowing_with_dry_week_warns(client, monkeypatch):
    headers = _register_and_login(client)
    parcel = client.post("/api/v1/parcelas", json={"nombre": "Quinua", "cultivo": "quinua", "origen_ubicacion": "gps",
                                                   "fecha_siembra": (date.today() - timedelta(days=5)).isoformat(),
                                                   **AYACUCHO}, headers=headers).json()
    monkeypatch.setattr(alerts, "fetch_district_ensemble", _fake_forecast(9.0, rain_value=0.0))
    status = client.get(f"/api/v1/parcelas/{parcel['id']}/estado", headers=headers).json()
    dry = [e for e in status["eventos"] if e["peligro"] == "sequia_siembra"]
    assert dry and dry[0]["nivel"] == "ALTO"


def test_export_and_delete_account(client):
    headers = _register_and_login(client)
    client.post("/api/v1/parcelas", json={"nombre": "Haba", "cultivo": "haba", "origen_ubicacion": "manual",
                                          "altitud_m": 3300, **AYACUCHO}, headers=headers)
    data = client.get("/api/v1/cuenta/yo/datos", headers=headers).json()
    assert data["usuario"]["version_consentimiento"] == db.CONSENT_VERSION
    assert data["parcelas"][0]["origen_altitud"] == "Declarada por el productor"
    assert client.delete("/api/v1/cuenta/yo", headers=headers).status_code == 204
    with db.get_engine().begin() as conn:
        assert conn.execute(select(db.users)).first() is None
        assert conn.execute(select(db.parcels)).first() is None
    assert client.get("/api/v1/cuenta/yo", headers=headers).status_code == 401


def test_password_reset_invalidates_old_sessions(client):
    headers = _register_and_login(client)
    assert client.post("/api/v1/cuenta/recuperar", json={"email": "productora@example.com"}).status_code == 202
    token = _token_from(client.outbox[-1], "/restablecer")
    assert client.post("/api/v1/cuenta/restablecer", json={"token": token, "password": "123"}).status_code == 422
    assert client.post("/api/v1/cuenta/restablecer", json={"token": token, "password": "Nueva-Clave-Andina-9"}).status_code == 200
    assert client.get("/api/v1/cuenta/yo", headers=headers).status_code == 401
    assert client.post("/api/v1/cuenta/restablecer", json={"token": token, "password": "Otra-Clave-Andina-9"}).status_code == 400


def test_email_template_is_simulated_without_brevo(monkeypatch):
    monkeypatch.setattr(settings, "brevo_api_key", "")
    result = notifications.send_email("a@b.pe", "A", "Asunto", "<p>x</p>", "x")
    assert result["estado"] == "simulado"
    assert np.isfinite(1.0)


def test_registration_tab_logs_in_after_confirmation_elsewhere(client):
    r = client.post("/api/v1/cuenta/registro", json={
        "email": "otro.dispositivo@example.com", "password": PASSWORD, "nombre": "Ana Cconislla",
        "acepta_terminos": True, "acepta_alertas": True,
    })
    wait = r.json()["espera"]
    assert client.get("/api/v1/cuenta/espera", params={"token": wait}).json() == {"verificado": False}
    # El enlace se abre en otro dispositivo: ese navegador queda con sesión.
    verified = client.post("/api/v1/cuenta/verificar", json={"token": _token_from(client.outbox[-1], "/verificar")}).json()
    assert verified["usuario"]["email_verificado"] is True
    assert client.get("/api/v1/cuenta/yo", headers={"Authorization": f"Bearer {verified['token']}"}).status_code == 200
    # La pestaña de registro recibe su sesión una sola vez.
    first = client.get("/api/v1/cuenta/espera", params={"token": wait}).json()
    assert first["verificado"] is True and first["token"]
    assert client.get("/api/v1/cuenta/espera", params={"token": wait}).json() == {"verificado": False}
    # Un correo ya verificado no revela su existencia: el código nunca se resuelve.
    again = client.post("/api/v1/cuenta/registro", json={
        "email": "otro.dispositivo@example.com", "password": PASSWORD, "nombre": "X Y",
        "acepta_terminos": True, "acepta_alertas": True,
    }).json()
    assert again["mensaje"] == r.json()["mensaje"]
    assert client.get("/api/v1/cuenta/espera", params={"token": again["espera"]}).json() == {"verificado": False}


def _square(lat0, lon0, side_m):
    import math

    dlat = side_m / 111320
    dlon = side_m / (111320 * math.cos(math.radians(lat0)))
    return [[lon0, lat0], [lon0 + dlon, lat0], [lon0 + dlon, lat0 + dlat], [lon0, lat0 + dlat]]


def test_parcel_outline_computes_area_and_centroid(client):
    headers = _register_and_login(client)
    ring = _square(AYACUCHO["lat"], AYACUCHO["lon"], 200)  # 200 m x 200 m = 4 ha
    r = client.post("/api/v1/parcelas", json={
        "nombre": "Contorno", "cultivo": "quinua", "origen_ubicacion": "contorno",
        "contorno": ring, "area_ha": 99, **AYACUCHO,
    }, headers=headers)
    assert r.status_code == 201, r.text
    parcel = r.json()
    assert parcel["origen_area"] == "contorno" and abs(parcel["area_ha"] - 4.0) < 0.01  # el área declarada se ignora
    assert len(parcel["contorno"]) == 5 and parcel["contorno"][0] == parcel["contorno"][-1]
    assert abs(parcel["lat"] - (AYACUCHO["lat"] + 100 / 111320)) < 1e-4
    # Bordes cruzados (moño) y contorno fuera de Ayacucho se rechazan con un mensaje claro.
    bow = [ring[0], ring[2], ring[1], ring[3]]
    bad = client.post("/api/v1/parcelas", json={"nombre": "Prueba", "cultivo": "papa", "origen_ubicacion": "contorno",
                                                "contorno": bow, **AYACUCHO}, headers=headers)
    assert bad.status_code == 422 and "cruzan" in bad.text
    far = _square(-9.578, -76.226, 200)
    bad = client.post("/api/v1/parcelas", json={"nombre": "Prueba", "cultivo": "papa", "origen_ubicacion": "contorno",
                                                "contorno": far, "lat": -9.578, "lon": -76.226}, headers=headers)
    assert bad.status_code == 422 and "fuera de la región Ayacucho" in bad.json()["detail"]
    # Mover la parcela recalcula distrito, área y altitud.
    moved = client.put(f"/api/v1/parcelas/{parcel['id']}/ubicacion", json={
        "origen_ubicacion": "mapa", "lat": -13.6535, "lon": -73.9535, "area_ha": 1.5,
    }, headers=headers).json()
    assert moved["ubigeo"] != "050101" and moved["distrito"] == "VILCAS HUAMAN" and moved["origen_area"] == "declarada" and moved["contorno"] is None


def test_point_outside_ayacucho_gets_friendly_message(client):
    headers = _register_and_login(client)
    r = client.post("/api/v1/parcelas", json={"nombre": "Lejos", "cultivo": "papa", "origen_ubicacion": "mapa",
                                              "lat": -9.57851, "lon": -76.22658}, headers=headers)
    assert r.status_code == 422 and "fuera de la región Ayacucho" in r.json()["detail"]


def test_place_search_and_locate(client, monkeypatch):
    monkeypatch.setattr(accounts_api, "search_places", lambda q, agent: [])
    found = client.get("/api/v1/geo/buscar", params={"q": "vilcas"}).json()["resultados"]
    assert found[0]["tipo"] == "distrito" and "Vilcas" in found[0]["nombre"] and len(found[0]["bbox"]) == 4
    coords = client.get("/api/v1/geo/buscar", params={"q": "13.1588, 74.2232"}).json()["resultados"][0]
    assert coords["tipo"] == "coordenadas" and coords["dentro_ayacucho"] and coords["lat"] < 0
    located = client.get("/api/v1/geo/ubicar", params=AYACUCHO).json()
    assert located == {"dentro_ayacucho": True, "ubigeo": "050101", "distrito": "AYACUCHO", "altitud_m": 2761,
                       "fuente_altitud": located["fuente_altitud"]}
    assert client.get("/api/v1/geo/ubicar", params={"lat": -9.57, "lon": -76.22}).json() == {"dentro_ayacucho": False}


def test_migration_adds_new_columns_to_existing_table():
    from sqlalchemy import inspect, text

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE agro_parcelas (id VARCHAR(36) PRIMARY KEY, nombre VARCHAR(80))"))
    db.set_engine(engine)
    assert db.init_accounts_db()
    columns = {c["name"] for c in inspect(engine).get_columns("agro_parcelas")}
    assert {"contorno", "origen_area", "cultivo"} <= columns


def test_spanish_day_and_missed_run_recovery():
    from datetime import datetime

    assert alerts.spanish_day("2026-12-15") == "martes 15/12"
    tz = alerts.LIMA_TZ
    at_0800 = datetime(2026, 12, 15, 8, 0, tzinfo=tz)
    assert alerts.missed_run(at_0800, None) is True
    assert alerts.missed_run(at_0800, datetime(2026, 12, 15, 7, 46, tzinfo=tz)) is False
    assert alerts.missed_run(at_0800, datetime(2026, 12, 14, 17, 1, tzinfo=tz)) is True
    # Pasadas 8 h del horario ya no se recupera (el aviso perdió vigencia).
    assert alerts.missed_run(datetime(2026, 12, 15, 16, 30, tzinfo=tz), datetime(2026, 12, 14, 17, 1, tzinfo=tz)) is False
