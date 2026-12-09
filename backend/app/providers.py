"""Free-first AI: OpenAI-compatible providers (Groq, Cerebras) and the fallback chain.

The chain tries providers in the configured order (free tiers first, paid Gemini last),
skipping any the user's country does not allow (ai_policy.py), any that cannot read the whole
document, and any that recently hit a rate limit. Free tiers are shared by every FourScan user,
so a provider that answers 429 is rested until its limit resets.
"""

import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta

import httpx

from .ai import (
    ANALYZE_SYSTEM,
    CHAT_SYSTEM,
    AiError,
    Analysis,
    Answer,
    ChatTurn,
    Provider,
    ProviderError,
    pages_block,
    parse_analysis,
    parse_answer,
    text_size,
)

log = logging.getLogger("fourscan.ai")

# Without a JSON schema, these spell out the shape the answer must have.
ANALYZE_SHAPE = (
    '\n\nReply with only one JSON object, no other text: {"title": "…", "category": "…", '
    '"summary": ["…"], "key_fields": [{"label": "…", "value": "…"}], "language": "en"}'
)
CHAT_SHAPE = '\n\nReply with only one JSON object, no other text: {"answer": "…", "pages": [1]}'

GROQ_URL = "https://api.groq.com/openai/v1"
CEREBRAS_URL = "https://api.cerebras.ai/v1"


def _json_from(text: str) -> dict:
    """Parses a JSON object, tolerating code fences or a sentence around it."""
    text = text.strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if fenced:
        text = fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object")
    value = json.loads(text[start : end + 1])
    if not isinstance(value, dict):
        raise ValueError("not an object")
    return value


def _retry_after(res: httpx.Response) -> float | None:
    value = res.headers.get("retry-after")
    try:
        return float(value) if value else None
    except ValueError:
        return None


def _seconds_to_midnight_utc() -> float:
    now = datetime.now(UTC)
    midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=5, microsecond=0)
    return (midnight - now).total_seconds()


class OpenAICompatClient:
    """Any provider with an OpenAI-style /chat/completions endpoint and JSON mode."""

    def __init__(
        self,
        name: str,
        base_url: str,
        api_key: str,
        model: str,
        max_chars: int,
        http: httpx.AsyncClient | None = None,
    ):
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.analyze_chars = max_chars
        self.chat_chars = max_chars
        self._headers = {"Authorization": f"Bearer {api_key}"}
        self._http = http or httpx.AsyncClient(timeout=httpx.Timeout(45, connect=10))

    async def _json(self, messages: list[dict], max_tokens: int) -> dict:
        body: dict = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.2,
            "max_completion_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        }
        if "gpt-oss" in self.model:
            body["reasoning_effort"] = "low"  # reasoning models: keep it quick and cheap
        try:
            res = await self._http.post(
                f"{self.base_url}/chat/completions", json=body, headers=self._headers
            )
        except httpx.HTTPError as e:
            log.warning("%s call failed: %s", self.name, e)
            raise ProviderError(f"{self.name} could not be reached.") from e

        if res.status_code == 429:
            detail = res.text[:300]
            wait = _retry_after(res)
            if wait is None and re.search(r"per day|daily|TPD|RPD", detail, re.I):
                wait = _seconds_to_midnight_utc()
            log.info("%s is rate limited (retry after %s s): %s", self.name, wait, detail)
            raise ProviderError(f"{self.name} is busy.", rate_limited=True, retry_after=wait)
        if res.status_code >= 400:
            log.warning("%s answered %s: %s", self.name, res.status_code, res.text[:300])
            raise ProviderError(f"{self.name} failed ({res.status_code}).")
        try:
            content = res.json()["choices"][0]["message"]["content"] or ""
            return _json_from(content)
        except (KeyError, IndexError, ValueError, TypeError) as e:
            raise ProviderError(f"{self.name} returned an unreadable answer.") from e

    async def analyze(self, pages: list[str], kind: str) -> Analysis:
        prompt = f"Scan type: {kind}. OCR text:\n{pages_block(pages, self.analyze_chars)}"
        raw = await self._json(
            [
                {"role": "system", "content": ANALYZE_SYSTEM + ANALYZE_SHAPE},
                {"role": "user", "content": prompt},
            ],
            2048,
        )
        result = parse_analysis(raw)
        if not result.title:
            raise ProviderError(f"{self.name} gave no title.")
        result.provider = self.name
        return result

    async def chat(
        self, title: str, pages: list[str], history: list[ChatTurn], question: str
    ) -> Answer:
        messages = [
            {"role": "system", "content": CHAT_SYSTEM + CHAT_SHAPE},
            {
                "role": "user",
                "content": f"Document: {title}\n{pages_block(pages, self.chat_chars)}",
            },
            {"role": "assistant", "content": '{"answer":"Ready.","pages":[]}'},
        ]
        for turn in history:
            role = "assistant" if turn.role == "model" else "user"
            messages.append({"role": role, "content": turn.text})
        messages.append({"role": "user", "content": question})
        answer = parse_answer(await self._json(messages, 2048), len(pages))
        if not answer.text:
            raise ProviderError(f"{self.name} gave an empty answer.")
        answer.provider = self.name
        return answer


class ChainClient:
    """Tries providers in order; implements `AiClient`."""

    FAILURE_REST = 20.0  # seconds to rest a provider after an ordinary failure
    RATE_LIMIT_REST = 60.0  # when a 429 does not say how long to wait

    def __init__(self, providers: list[Provider], clock: Callable[[], float] = time.monotonic):
        self.providers = providers
        self._clock = clock
        self._rest_until: dict[str, float] = {}

    @property
    def names(self) -> list[str]:
        return [p.name for p in self.providers]

    def _candidates(self, allowed: set[str] | None, size: int, budget: str) -> list[Provider]:
        now = self._clock()
        ready = [
            p
            for p in self.providers
            if (allowed is None or p.name in allowed) and self._rest_until.get(p.name, 0) <= now
        ]
        # Prefer providers that can read the whole document; the others would see a trimmed copy.
        whole = [p for p in ready if size <= getattr(p, budget)]
        return whole + [p for p in ready if p not in whole]

    def _rest(self, provider: Provider, error: ProviderError) -> None:
        if error.rate_limited:
            wait = error.retry_after or self.RATE_LIMIT_REST
        else:
            wait = self.FAILURE_REST
        self._rest_until[provider.name] = self._clock() + wait

    async def _run(self, candidates: list[Provider], call: Callable[[Provider], Awaitable]):
        if not candidates:
            raise AiError("No AI service is available for you right now. Try again later.")
        last: ProviderError | None = None
        for provider in candidates:
            try:
                return await call(provider)
            except ProviderError as e:
                last = e
                self._rest(provider, e)
        raise AiError("The AI services are busy right now. Try again in a few minutes.") from last

    async def analyze(
        self, pages: list[str], kind: str, allowed: set[str] | None = None
    ) -> Analysis:
        candidates = self._candidates(allowed, text_size(pages), "analyze_chars")
        return await self._run(candidates, lambda p: p.analyze(pages, kind))

    async def chat(
        self,
        title: str,
        pages: list[str],
        history: list[ChatTurn],
        question: str,
        allowed: set[str] | None = None,
    ) -> Answer:
        candidates = self._candidates(allowed, text_size(pages), "chat_chars")
        return await self._run(candidates, lambda p: p.chat(title, pages, history, question))
