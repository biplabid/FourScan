import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.ai import AiError, Analysis, Answer, ProviderError
from app.config import Settings, get_settings
from app.main import create_app
from app.providers import ChainClient, OpenAICompatClient, _json_from
from app.ratelimit import RateLimiter
from app.store import MemoryStore

from .test_api import FakeVerifier

PAGES = ["AIRTEL POSTPAID BILL\nAmount due Rs 1,249.00\nPay by 20 Mar 2026"]


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class Stub:
    """A provider that answers, fails or is rate limited, as told."""

    def __init__(self, name, chars=10_000, outcome="ok", retry_after=None):
        self.name = name
        self.analyze_chars = self.chat_chars = chars
        self.outcome = outcome
        self.retry_after = retry_after
        self.calls = 0

    async def _go(self):
        self.calls += 1
        if self.outcome == "rate":
            raise ProviderError("busy", rate_limited=True, retry_after=self.retry_after)
        if self.outcome == "fail":
            raise ProviderError("broken")

    async def analyze(self, pages, kind):
        await self._go()
        return Analysis("t", "bill", [], {}, "en", self.name)

    async def chat(self, title, pages, history, question):
        await self._go()
        return Answer("a", [], self.name)


async def test_chain_uses_first_free_provider():
    groq, gemini = Stub("groq"), Stub("gemini")
    result = await ChainClient([groq, gemini]).analyze(PAGES, "pdf")
    assert result.provider == "groq" and gemini.calls == 0


async def test_chain_falls_back_and_rests_rate_limited_provider():
    clock = Clock()
    groq, cerebras, gemini = Stub("groq", outcome="rate", retry_after=120), Stub("cerebras", outcome="fail"), Stub("gemini")
    chain = ChainClient([groq, cerebras, gemini], clock=clock)
    assert (await chain.analyze(PAGES, "pdf")).provider == "gemini"
    # Both are resting now: the next call goes straight to Gemini.
    assert (await chain.chat("t", PAGES, [], "q")).provider == "gemini"
    assert groq.calls == 1 and cerebras.calls == 1
    # After 20 s the ordinary failure is retried; the rate-limited one still rests for 120 s.
    clock.t += 30
    cerebras.outcome = "ok"
    assert (await chain.analyze(PAGES, "pdf")).provider == "cerebras"
    assert groq.calls == 1
    clock.t += 100
    groq.outcome = "ok"
    assert (await chain.analyze(PAGES, "pdf")).provider == "groq"


async def test_chain_respects_country_policy():
    groq, gemini = Stub("groq"), Stub("gemini")
    result = await ChainClient([groq, gemini]).analyze(PAGES, "pdf", allowed={"gemini"})
    assert result.provider == "gemini" and groq.calls == 0
    with pytest.raises(AiError, match="No AI service"):
        await ChainClient([groq]).analyze(PAGES, "pdf", allowed=set())


async def test_chain_prefers_providers_that_read_the_whole_document():
    small, big = Stub("groq", chars=50), Stub("gemini", chars=100_000)
    result = await ChainClient([small, big]).analyze(["x" * 500], "pdf")
    assert result.provider == "gemini" and small.calls == 0


async def test_chain_reports_when_everything_is_busy():
    chain = ChainClient([Stub("groq", outcome="rate"), Stub("gemini", outcome="fail")])
    with pytest.raises(AiError, match="busy"):
        await chain.analyze(PAGES, "pdf")


# ---------- OpenAI-compatible client, against a fake HTTP server ----------


def compat(handler, model="openai/gpt-oss-120b"):
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return OpenAICompatClient("groq", "https://x.test/v1", "key", model, 12_000, http=http)


def completion(content: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})


async def test_compat_analyze_sends_json_mode_and_parses():
    seen = {}

    def handler(request: httpx.Request):
        seen.update(json.loads(request.content))
        seen["auth"] = request.headers["authorization"]
        return completion(
            '```json\n{"title": "Airtel bill", "category": "bill", "summary": ["A bill."], '
            '"key_fields": {"Total": "1,249"}, "language": "en"}\n```'
        )

    result = await compat(handler).analyze(PAGES, "pdf")
    assert result.title == "Airtel bill" and result.key_fields == {"Total": "1,249"}
    assert result.provider == "groq"
    assert seen["response_format"] == {"type": "json_object"}
    assert seen["reasoning_effort"] == "low" and seen["auth"] == "Bearer key"
    assert "JSON" in seen["messages"][0]["content"]


async def test_compat_chat_maps_history_roles():
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content))
        return completion('{"answer": "Rs 1,249.00", "pages": [1, 7]}')

    from app.ai import ChatTurn

    answer = await compat(handler, model="llama-3.3-70b").chat(
        "Bill", PAGES, [ChatTurn("user", "hi"), ChatTurn("model", "hello")], "How much?"
    )
    assert answer.text == "Rs 1,249.00" and answer.pages == [1]
    roles = [m["role"] for m in seen["messages"]]
    assert roles == ["system", "user", "assistant", "user", "assistant", "user"]
    assert "reasoning_effort" not in seen


async def test_compat_rate_limit_and_errors():
    def limited(request):
        return httpx.Response(429, headers={"retry-after": "7"}, text="rate limit")

    with pytest.raises(ProviderError) as e:
        await compat(limited).analyze(PAGES, "pdf")
    assert e.value.rate_limited and e.value.retry_after == 7

    def daily(request):
        return httpx.Response(429, text="Rate limit reached on tokens per day (TPD)")

    with pytest.raises(ProviderError) as e:
        await compat(daily).analyze(PAGES, "pdf")
    assert e.value.rate_limited and e.value.retry_after > 0

    with pytest.raises(ProviderError) as e:
        await compat(lambda r: httpx.Response(500, text="oops")).analyze(PAGES, "pdf")
    assert not e.value.rate_limited

    with pytest.raises(ProviderError, match="unreadable"):
        await compat(lambda r: completion("not json")).analyze(PAGES, "pdf")


def test_json_from_tolerates_wrapping():
    assert _json_from('Sure! {"a": 1} Hope that helps.') == {"a": 1}
    with pytest.raises(ValueError):
        _json_from("[1, 2]")


# ---------- Rate limits, production settings, chain from settings ----------


def test_rate_limiter_windows():
    clock = Clock()
    limiter = RateLimiter(clock=clock)
    assert all(limiter.allow("a", 3) for _ in range(3))
    assert not limiter.allow("a", 3)
    assert limiter.allow("b", 3)
    clock.t += 60
    assert limiter.allow("a", 3)


def test_rate_limit_middleware(monkeypatch):
    monkeypatch.setenv("AUTH_RATE_LIMIT_PER_MINUTE", "2")
    get_settings.cache_clear()
    try:
        app = create_app(store=MemoryStore(), verifier=FakeVerifier())
    finally:
        get_settings.cache_clear()
    with TestClient(app) as c:
        codes = [c.post("/api/auth/google", json={"id_token": "good:x"}).status_code for _ in range(3)]
        assert codes == [200, 200, 429]
        assert c.get("/api/health").status_code == 200  # never limited


def test_production_refuses_unsafe_settings():
    unsafe = Settings(environment="production", _env_file=None)
    assert any("JWT_SECRET" in p for p in unsafe.production_problems())
    safe = Settings(
        environment="production",
        jwt_secret="x" * 48,
        google_client_ids="abc",
        cors_origins="https://app.fourscan.example",
        _env_file=None,
    )
    assert safe.production_problems() == []


def test_docs_hidden_in_production(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "development")
    get_settings.cache_clear()
    dev = TestClient(create_app(store=MemoryStore(), verifier=FakeVerifier()))
    assert dev.get("/docs").status_code == 200
    for k, v in {
        "ENVIRONMENT": "production",
        "STORE": "mongo",
        "JWT_SECRET": "x" * 48,
        "GOOGLE_CLIENT_IDS": "abc",
        "CORS_ORIGINS": "",
        "LOADTEST_MODE": "false",
    }.items():
        monkeypatch.setenv(k, v)
    get_settings.cache_clear()
    try:
        prod = TestClient(create_app(store=MemoryStore(), verifier=FakeVerifier()))
    finally:
        get_settings.cache_clear()
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert prod.get(path).status_code == 404


def test_chain_built_from_settings_in_order(monkeypatch):
    from app.main import build_ai

    s = Settings(
        groq_api_key="g",
        cerebras_api_key="c",
        gemini_api_key="",
        ai_providers="cerebras,groq,gemini",
        _env_file=None,
    )
    assert build_ai(s).names == ["cerebras", "groq"]
    assert build_ai(Settings(gemini_api_key="", _env_file=None)) is None
