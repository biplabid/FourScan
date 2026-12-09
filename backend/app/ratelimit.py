"""Per-user / per-IP request limits, kept in memory on each server instance.

This is abuse protection, not billing: with N instances a client can get up to N times the
limit. The AI quotas (store.consume_usage) are exact and shared across instances.
"""

import hashlib
import time

from starlette.types import ASGIApp, Receive, Scope, Send


class RateLimiter:
    """Fixed one-minute windows."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._windows: dict[str, tuple[int, int]] = {}  # key -> (window, count)
        self._last_prune = 0

    def allow(self, key: str, limit: int) -> bool:
        window = int(self._clock() // 60)
        if window != self._last_prune:
            self._windows = {k: v for k, v in self._windows.items() if v[0] == window}
            self._last_prune = window
        current, count = self._windows.get(key, (window, 0))
        if current != window:
            count = 0
        if count >= limit:
            return False
        self._windows[key] = (window, count + 1)
        return True


def client_ip(scope: Scope) -> str:
    headers = dict(scope.get("headers") or [])
    forwarded = headers.get(b"x-forwarded-for", b"").decode(errors="ignore")
    if forwarded:  # Cloud Run and most proxies put the original client first
        return forwarded.split(",")[0].strip()
    client = scope.get("client")
    return client[0] if client else "unknown"


class RateLimitMiddleware:
    def __init__(self, app: ASGIApp, per_minute: int, auth_per_minute: int):
        self.app = app
        self.per_minute = per_minute
        self.auth_per_minute = auth_per_minute
        self.limiter = RateLimiter()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") == "OPTIONS":
            await self.app(scope, receive, send)
            return
        path: str = scope.get("path", "")
        headers = dict(scope.get("headers") or [])
        auth = headers.get(b"authorization", b"")
        if path.startswith("/api/auth"):
            key, limit = f"auth:{client_ip(scope)}", self.auth_per_minute
        elif auth.startswith(b"Bearer "):
            key, limit = "tok:" + hashlib.sha256(auth).hexdigest()[:32], self.per_minute
        else:
            key, limit = f"ip:{client_ip(scope)}", self.per_minute
        if path == "/api/health" or self.limiter.allow(key, limit):
            await self.app(scope, receive, send)
            return
        body = b'{"detail":"Too many requests. Wait a minute and try again."}'
        await send(
            {
                "type": "http.response.start",
                "status": 429,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"retry-after", b"60"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
