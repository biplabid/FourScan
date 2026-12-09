import pytest
from fastapi.testclient import TestClient

from app.google import GoogleAuthError, GoogleProfile
from app.main import create_app
from app.store import MemoryStore


class FakeVerifier:
    """Accepts tokens of the form 'good:<sub>'; anything else is rejected."""

    async def verify_id_token(self, token):
        return self._check(token)

    async def verify_access_token(self, token):
        return self._check(token)

    def _check(self, token):
        if not token.startswith("good:"):
            raise GoogleAuthError("bad token")
        sub = token.split(":", 1)[1]
        return GoogleProfile(sub=sub, email=f"{sub}@example.com", name=sub.title())


@pytest.fixture
def client():
    store = MemoryStore()
    with TestClient(create_app(store=store, verifier=FakeVerifier())) as c:
        c.store = store
        yield c


def sign_in(client, sub="alice", via="id_token"):
    res = client.post("/api/auth/google", json={via: f"good:{sub}"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}, res.json()["user"]


def test_health(client):
    assert client.get("/api/health").json() == {"status": "ok"}


def test_sign_in_creates_user_once(client):
    _, user = sign_in(client)
    assert user["email"] == "alice@example.com"
    assert user["drive"] is None
    assert user["settings"]["ai_enabled"] is False
    _, again = sign_in(client, via="access_token")
    assert again["id"] == user["id"]
    assert len(client.store.users) == 1


def test_sign_in_rejects_bad_or_missing_token(client):
    assert client.post("/api/auth/google", json={"id_token": "forged"}).status_code == 401
    assert client.post("/api/auth/google", json={}).status_code == 422


def test_me_requires_valid_session(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Bearer nope"}).status_code == 401
    headers, user = sign_in(client)
    assert client.get("/api/me", headers=headers).json()["id"] == user["id"]


def test_save_drive_and_settings(client):
    headers, _ = sign_in(client)
    res = client.put(
        "/api/me/drive", headers=headers, json={"root_id": "r", "docs_id": "d", "photos_id": "p"}
    )
    assert res.status_code == 200
    assert res.json()["drive"]["docs_id"] == "d"
    assert res.json()["drive"]["connected_at"]

    res = client.patch("/api/me/settings", headers=headers, json={"ai_enabled": True})
    assert res.json()["settings"]["ai_enabled"] is True
    assert res.json()["settings"]["wifi_only"] is False
    assert client.patch(
        "/api/me/settings", headers=headers, json={"keep_local_days": -1}
    ).status_code == 422


def test_document_index_is_per_user_and_deduplicated(client):
    alice, _ = sign_in(client, "alice")
    bob, _ = sign_in(client, "bob")
    doc = {"drive_file_id": "f1", "kind": "pdf", "title": "Electricity bill Nov", "pages": 2}
    first = client.post("/api/documents", headers=alice, json=doc).json()
    second = client.post(
        "/api/documents", headers=alice, json={**doc, "title": "Electricity bill – Nov 2026"}
    ).json()
    assert first["id"] == second["id"]
    client.post(
        "/api/documents",
        headers=alice,
        json={"drive_file_id": "f2", "kind": "jpeg", "title": "Grandma 1974", "category": "photo"},
    )

    assert len(client.get("/api/documents", headers=alice).json()) == 2
    assert client.get("/api/documents", headers=bob).json() == []
    hits = client.get("/api/documents", headers=alice, params={"q": "ELECTRICITY"}).json()
    assert [h["title"] for h in hits] == ["Electricity bill – Nov 2026"]
    photos = client.get("/api/documents", headers=alice, params={"category": "photo"}).json()
    assert [p["drive_file_id"] for p in photos] == ["f2"]

    assert client.delete(f"/api/documents/{first['id']}", headers=bob).status_code == 404
    assert client.delete(f"/api/documents/{first['id']}", headers=alice).status_code == 204
    assert len(client.get("/api/documents", headers=alice).json()) == 1


def test_document_validation(client):
    headers, _ = sign_in(client)
    bad = {"drive_file_id": "f", "kind": "png", "title": "x"}
    assert client.post("/api/documents", headers=headers, json=bad).status_code == 422


def test_ai_usage_defaults(client):
    headers, _ = sign_in(client)
    usage = client.get("/api/ai/usage", headers=headers).json()
    assert usage["analyses_limit"] == 30 and usage["chats_limit"] == 50
    assert usage["analyses_used"] == 0


def test_delete_account_removes_everything(client):
    headers, user = sign_in(client)
    client.post(
        "/api/documents", headers=headers, json={"drive_file_id": "f", "kind": "pdf", "title": "x"}
    )
    assert client.delete("/api/me", headers=headers).status_code == 204
    assert client.get("/api/me", headers=headers).status_code == 401
    assert client.store.documents == {}


def test_deleted_account_token_finds_nothing(client):
    # Read-only routes trust the session token without a database lookup; after the account
    # is deleted its leftover token must still see nothing and change nothing.
    headers, _ = sign_in(client)
    created = client.post(
        "/api/documents", headers=headers, json={"drive_file_id": "f", "kind": "pdf", "title": "x"}
    ).json()
    assert client.delete("/api/me", headers=headers).status_code == 204
    assert client.get("/api/documents", headers=headers).json() == []
    assert client.get(f"/api/documents/{created['id']}", headers=headers).status_code == 404
    assert client.delete(f"/api/documents/{created['id']}", headers=headers).status_code == 404
    new_doc = {"drive_file_id": "g", "kind": "pdf", "title": "y"}
    assert client.post("/api/documents", headers=headers, json=new_doc).status_code == 401
    assert client.get("/api/documents").status_code == 401  # no token at all


def test_read_routes_skip_user_lookup(client, monkeypatch):
    headers, _ = sign_in(client)
    calls = []
    original = client.store.get_user

    async def counting(user_id):
        calls.append(user_id)
        return await original(user_id)

    monkeypatch.setattr(client.store, "get_user", counting)
    client.get("/api/documents", headers=headers)
    client.get("/api/ai/usage", headers=headers)
    assert calls == []
    client.get("/api/me", headers=headers)
    assert len(calls) == 1
