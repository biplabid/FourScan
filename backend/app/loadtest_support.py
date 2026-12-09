"""Stand-ins used only with LOADTEST_MODE=true (refused in production): fake Google sign-in
and a fake AI with realistic delays, so load tests cost nothing and need no Google accounts."""

import asyncio
import random

from .ai import Analysis, Answer
from .google import GoogleAuthError, GoogleProfile


class LoadtestVerifier:
    async def verify_id_token(self, token: str) -> GoogleProfile:
        return self._check(token)

    async def verify_access_token(self, token: str) -> GoogleProfile:
        return self._check(token)

    def _check(self, token: str) -> GoogleProfile:
        if not token.startswith("loadtest:"):
            raise GoogleAuthError("Load-test mode accepts only loadtest:<id> tokens.")
        sub = token.split(":", 1)[1]
        return GoogleProfile(sub=f"lt-{sub}", email=f"lt-{sub}@example.invalid", name="Load test")


class LoadtestAi:
    names = ["gemini"]  # treated as a provider with a DPA, so every test country can use it

    async def analyze(self, pages, kind, allowed=None):
        await asyncio.sleep(random.uniform(0.8, 2.5))  # typical model latency
        return Analysis("Load test bill", "bill", ["A bill."], {"Total": "1"}, "en", "fake")

    async def chat(self, title, pages, history, question, allowed=None):
        await asyncio.sleep(random.uniform(0.8, 2.0))
        return Answer("42", [1], "fake")
