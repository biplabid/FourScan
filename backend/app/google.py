"""Verifies Google sign-in tokens.

The phone sends a Google ID token (audience = FourScan Web client ID).
FourScan Web uses Google Identity Services' token model and sends an access token,
which is checked with Google's tokeninfo endpoint (its audience must be a FourScan client).
"""

import asyncio
import threading
import time
from dataclasses import dataclass
from typing import Protocol

import httpx
from google.auth import transport
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token

TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}


class GoogleAuthError(Exception):
    pass


@dataclass
class GoogleProfile:
    sub: str
    email: str
    name: str | None = None
    picture: str | None = None


class CachingRequest(transport.Request):
    """Reuses Google's public signing certificates instead of downloading them per sign-in.

    Google rotates them about daily and serves them with a cache lifetime of hours; an hour
    here is safe. Only successful plain GETs are cached.
    """

    def __init__(self, inner: transport.Request, ttl: float = 3600):
        self._inner = inner
        self._ttl = ttl
        self._cache: dict[str, tuple[float, object]] = {}
        self._lock = threading.Lock()

    def __call__(self, url, method="GET", body=None, headers=None, timeout=None, **kwargs):
        cacheable = method == "GET" and body is None
        if cacheable:
            with self._lock:
                hit = self._cache.get(url)
            if hit and hit[0] > time.monotonic():
                return hit[1]
        res = self._inner(url, method=method, body=body, headers=headers, timeout=timeout, **kwargs)
        if cacheable and getattr(res, "status", None) == 200:
            with self._lock:
                self._cache[url] = (time.monotonic() + self._ttl, res)
        return res


class GoogleVerifier(Protocol):
    async def verify_id_token(self, token: str) -> GoogleProfile: ...

    async def verify_access_token(self, token: str) -> GoogleProfile: ...


class RealGoogleVerifier:
    def __init__(self, client_ids: list[str]):
        if not client_ids:
            raise GoogleAuthError("GOOGLE_CLIENT_IDS is not configured on the server.")
        self.client_ids = client_ids
        self._request = CachingRequest(google_requests.Request())
        self._http: httpx.AsyncClient | None = None

    async def verify_id_token(self, token: str) -> GoogleProfile:
        try:
            # Checks signature, expiry and issuer; audience is checked below against all clients.
            # Blocking call (fetches Google's cached certs) — keep it off the event loop.
            claims = await asyncio.to_thread(
                google_id_token.verify_oauth2_token, token, self._request, None
            )
        except ValueError as e:
            raise GoogleAuthError(f"Invalid Google ID token: {e}") from e
        if claims.get("iss") not in GOOGLE_ISSUERS:
            raise GoogleAuthError("Unexpected token issuer.")
        if claims.get("aud") not in self.client_ids:
            raise GoogleAuthError("Token was issued for a different app.")
        if not claims.get("email_verified"):
            raise GoogleAuthError("Google account email is not verified.")
        return GoogleProfile(
            sub=claims["sub"],
            email=claims["email"],
            name=claims.get("name"),
            picture=claims.get("picture"),
        )

    async def verify_access_token(self, token: str) -> GoogleProfile:
        # One shared connection pool for all sign-ins.
        self._http = self._http or httpx.AsyncClient(timeout=10)
        info = await self._http.get(TOKENINFO_URL, params={"access_token": token})
        if info.status_code != 200:
            raise GoogleAuthError("Invalid or expired Google access token.")
        data = info.json()
        if data.get("aud") not in self.client_ids and data.get("azp") not in self.client_ids:
            raise GoogleAuthError("Token was issued for a different app.")
        if str(data.get("email_verified")).lower() != "true":
            raise GoogleAuthError("Google account email is not verified.")
        profile = await self._http.get(USERINFO_URL, headers={"Authorization": f"Bearer {token}"})
        extra = profile.json() if profile.status_code == 200 else {}
        return GoogleProfile(
            sub=data["sub"],
            email=data["email"],
            name=extra.get("name"),
            picture=extra.get("picture"),
        )
