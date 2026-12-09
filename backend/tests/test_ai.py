import pytest
from fastapi.testclient import TestClient

from app.ai import Analysis, AiError, Answer, pages_block, parse_analysis, parse_answer
from app.config import get_settings
from app.main import create_app
from app.store import MemoryStore

from .test_api import FakeVerifier, sign_in

TEXT = ["AIRTEL POSTPAID BILL\nBill date 05 Mar 2026\nAmount due Rs 1,249.00\nDue 20 Mar 2026"]


class FakeAi:
    names = ["groq", "cerebras", "gemini"]

    def __init__(self):
        self.analyses = 0
        self.chats: list[tuple] = []
        self.allowed: list = []
        self.fail = False

    async def analyze(self, pages, kind, allowed=None):
        self.allowed.append(allowed)
        if self.fail:
            raise AiError("down")
        self.analyses += 1
        return Analysis(
            title="Airtel bill March 2026",
            category="bill",
            summary=["Airtel postpaid bill."],
            key_fields={"Amount due": "Rs 1,249.00"},
            language="en",
        )

    async def chat(self, title, pages, history, question, allowed=None):
        self.allowed.append(allowed)
        if self.fail:
            raise AiError("down")
        self.chats.append((title, pages, history, question))
        return Answer(text="Rs 1,249.00, due 20 Mar 2026.", pages=[1])


@pytest.fixture
def ai():
    return FakeAi()


@pytest.fixture
def client(ai):
    store = MemoryStore()
    app = create_app(store=store, verifier=FakeVerifier(), ai=ai)
    with TestClient(app, headers={"X-FourScan-Country": "IN"}) as c:
        c.store = store
        yield c


def ai_on(client, sub="alice"):
    headers, user = sign_in(client, sub)
    client.patch("/api/me/settings", headers=headers, json={"ai_enabled": True})
    return headers, user


def index(client, headers, **extra):
    body = {"drive_file_id": "f1", "kind": "pdf", "title": "Scan", "ocr_pages": TEXT, **extra}
    res = client.post("/api/documents", headers=headers, json=body)
    assert res.status_code == 201, res.text
    return res.json()


def test_analyze_needs_ai_turned_on(client):
    headers, _ = sign_in(client)
    res = client.post("/api/ai/analyze", headers=headers, json={"pages": TEXT})
    assert res.status_code == 403


def test_analyze_returns_suggestions_and_counts_once(client, ai):
    headers, _ = ai_on(client)
    res = client.post("/api/ai/analyze", headers=headers, json={"pages": TEXT, "kind": "pdf"})
    assert res.status_code == 200, res.text
    assert res.json()["title"] == "Airtel bill March 2026"
    assert res.json()["category"] == "bill"
    # The same text again is served from the cache and not charged.
    assert client.post("/api/ai/analyze", headers=headers, json={"pages": TEXT}).status_code == 200
    assert ai.analyses == 1
    assert client.get("/api/ai/usage", headers=headers).json()["analyses_used"] == 1


def test_analyze_rejects_too_little_text(client):
    headers, _ = ai_on(client)
    res = client.post("/api/ai/analyze", headers=headers, json={"pages": ["  hi  "]})
    assert res.status_code == 422


def test_analyze_quota(client):
    headers, _ = ai_on(client)
    limit = get_settings().ai_analyses_per_month
    for i in range(limit):
        pages = [f"{TEXT[0]} copy {i}"]
        assert client.post("/api/ai/analyze", headers=headers, json={"pages": pages}).status_code == 200
    res = client.post("/api/ai/analyze", headers=headers, json={"pages": [TEXT[0] + " more"]})
    assert res.status_code == 429
    assert "30" in res.json()["detail"]


def test_failed_call_is_not_charged(client, ai):
    headers, _ = ai_on(client)
    ai.fail = True
    assert client.post("/api/ai/analyze", headers=headers, json={"pages": TEXT}).status_code == 502
    assert client.get("/api/ai/usage", headers=headers).json()["analyses_used"] == 0


def test_text_is_kept_only_with_ai_on(client):
    headers, user = sign_in(client)
    doc = index(client, headers, ocr_excerpt="secret text")
    assert doc["has_text"] is False and doc["ocr_excerpt"] is None
    assert client.store.texts == {}

    client.patch("/api/me/settings", headers=headers, json={"ai_enabled": True})
    doc = index(client, headers)
    assert doc["has_text"] is True
    assert client.store.texts[(user["id"], doc["id"])] == TEXT
    assert "ocr_pages" not in doc


def test_ask_document(client, ai):
    headers, _ = ai_on(client)
    doc = index(client, headers, title="Airtel bill")
    res = client.post(
        f"/api/documents/{doc['id']}/ask",
        headers=headers,
        json={
            "question": "How much do I owe?",
            "history": [{"role": "user", "text": "Hi"}, {"role": "model", "text": "Hello"}],
        },
    )
    assert res.status_code == 200, res.text
    assert res.json() == {"answer": "Rs 1,249.00, due 20 Mar 2026.", "pages": [1], "provider": ""}
    title, pages, history, question = ai.chats[0]
    assert title == "Airtel bill" and pages == TEXT and len(history) == 2
    assert client.get("/api/ai/usage", headers=headers).json()["chats_used"] == 1


def test_ask_needs_stored_text_and_own_document(client):
    headers, _ = sign_in(client)
    doc = index(client, headers)  # indexed with AI off: no text kept
    client.patch("/api/me/settings", headers=headers, json={"ai_enabled": True})
    ask = {"question": "What is this?"}
    assert client.post(f"/api/documents/{doc['id']}/ask", headers=headers, json=ask).status_code == 409

    other, _ = ai_on(client, "bob")
    assert client.post(f"/api/documents/{doc['id']}/ask", headers=other, json=ask).status_code == 404


def test_turning_ai_off_forgets_text(client):
    headers, _ = ai_on(client)
    index(client, headers)
    assert client.store.texts
    client.patch("/api/me/settings", headers=headers, json={"ai_enabled": False})
    assert client.store.texts == {}


def test_deleting_document_or_account_removes_text(client):
    headers, _ = ai_on(client)
    doc = index(client, headers)
    assert client.delete(f"/api/documents/{doc['id']}", headers=headers).status_code == 204
    assert client.store.texts == {}
    index(client, headers, drive_file_id="f2")
    assert client.delete("/api/me", headers=headers).status_code == 204
    assert client.store.texts == {} and client.store.cache == {}


def test_get_document(client):
    headers, _ = ai_on(client)
    doc = index(client, headers, summary=["A bill."], key_fields={"Total": "1"}, category="bill")
    got = client.get(f"/api/documents/{doc['id']}", headers=headers).json()
    assert got["summary"] == ["A bill."] and got["category"] == "bill" and got["has_text"]
    other, _ = sign_in(client, "bob")
    assert client.get(f"/api/documents/{doc['id']}", headers=other).status_code == 404


def test_ai_not_configured(monkeypatch):
    for key in ("GEMINI_API_KEY", "GROQ_API_KEY", "CEREBRAS_API_KEY"):
        monkeypatch.setenv(key, "")
    get_settings.cache_clear()
    try:
        app = create_app(store=MemoryStore(), verifier=FakeVerifier())
    finally:
        get_settings.cache_clear()
    with TestClient(app) as c:
        headers, _ = sign_in(c)
        c.patch("/api/me/settings", headers=headers, json={"ai_enabled": True})
        assert c.get("/api/ai/usage", headers=headers).json()["available"] is False
        assert c.post("/api/ai/analyze", headers=headers, json={"pages": TEXT}).status_code == 503


# ---------- Parsing the model's answers ----------


def test_parse_analysis_cleans_and_bounds():
    a = parse_analysis(
        {
            "title": '  "Bill / March\\2026."  ',
            "category": "spaceship",
            "summary": ["one", "", "two"],
            "key_fields": [{"label": "Total", "value": "5"}, {"label": "", "value": "x"}]
            + [{"label": f"k{i}", "value": "v"} for i in range(20)],
            "language": "en",
        }
    )
    assert a.title == "Bill - March-2026"
    assert a.category == "other"
    assert a.summary == ["one", "two"]
    assert len(a.key_fields) == 8 and a.key_fields["Total"] == "5"


def test_parse_answer_keeps_valid_pages():
    ans = parse_answer({"answer": " yes ", "pages": [3, 1, 1, 9, "2", 0]}, page_count=3)
    assert ans.text == "yes" and ans.pages == [1, 3]


def test_pages_block_shares_budget():
    block = pages_block(["a" * 10_000, "b" * 10_000, "c" * 10_000], limit=6_000)
    assert block.count("<page") == 3
    assert len(block) < 6_500


def test_list_documents_by_drive_ids(client):
    headers, _ = sign_in(client)
    for fid in ("a", "b", "c"):
        index(client, headers, drive_file_id=fid)
    got = client.get("/api/documents?drive_ids=a,c,zz", headers=headers).json()
    assert sorted(d["drive_file_id"] for d in got) == ["a", "c"]


# ---------- Country policy ----------


def test_policy_standard_country_uses_whole_chain(client, ai):
    headers, _ = ai_on(client)
    client.post("/api/ai/analyze", headers=headers, json={"pages": TEXT})
    assert ai.allowed[-1] == {"groq", "cerebras", "gemini"}
    policy = client.get("/api/ai/usage", headers=headers).json()["policy"]
    assert policy["region"] == "standard" and policy["cloud_allowed"]


def test_policy_gdpr_country_only_gets_providers_with_a_dpa(client, ai):
    headers, _ = ai_on(client)
    eu = {**headers, "X-FourScan-Country": "de"}
    assert client.post("/api/ai/analyze", headers=eu, json={"pages": TEXT}).status_code == 200
    assert ai.allowed[-1] == {"gemini"}
    policy = client.get("/api/ai/usage", headers=eu).json()["policy"]
    assert policy["region"] == "gdpr" and policy["providers"] == ["gemini"]


def test_policy_unknown_country_is_treated_strictly(client, ai):
    headers, _ = ai_on(client)
    client.post("/api/ai/analyze", headers={**headers, "X-FourScan-Country": ""}, json={"pages": TEXT})
    assert ai.allowed[-1] == {"gemini"}


def test_policy_unavailable_country_blocks_cloud_ai_and_text(client, ai):
    headers, _ = ai_on(client)
    cn = {**headers, "X-FourScan-Country": "CN"}
    res = client.post("/api/ai/analyze", headers=cn, json={"pages": TEXT})
    assert res.status_code == 403 and "phone" in res.json()["detail"]
    assert ai.analyses == 0
    doc = client.post(
        "/api/documents",
        headers=cn,
        json={"drive_file_id": "f", "kind": "pdf", "title": "x", "ocr_pages": TEXT},
    ).json()
    assert doc["has_text"] is False and client.store.texts == {}


def test_policy_dpa_signed_opens_free_providers_in_gdpr(monkeypatch):
    from app.ai_policy import policy_for

    chain = ["groq", "cerebras", "gemini"]
    assert policy_for("FR", chain).providers == ("gemini",)
    assert policy_for("FR", chain, frozenset({"groq"})).providers == ("groq", "gemini")
    assert policy_for("RU", chain).region == "unavailable"
    assert policy_for("US", chain).providers == tuple(chain)
    assert policy_for("zz", chain).region == "gdpr"
