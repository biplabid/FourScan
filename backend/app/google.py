"""Verifies Google sign-in tokens.

The phone sends a Google ID token (audience = FourScan Web client ID).
FourScan Web uses Google Identity Services' token model and sends an access token,
which is checked with Google's tokeninfo endpoint (its audience must be a FourScan client).
"""

import asyncio
from dataclasses import dataclass
from typing import Protocol

import httpx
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


class GoogleVerifier(Protocol):
    async def verify_id_token(self, token: str) -> GoogleProfile: ...

    async def verify_access_token(self, token: str) -> GoogleProfile: ...


class RealGoogleVerifier:
    def __init__(self, client_ids: list[str]):
        if not client_ids:
            raise GoogleAuthError("GOOGLE_CLIENT_IDS is not configured on the server.")
        self.client_ids = client_ids
        self._request = google_requests.Request()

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
        async with httpx.AsyncClient(timeout=10) as client:
            info = await client.get(TOKENINFO_URL, params={"access_token": token})
            if info.status_code != 200:
                raise GoogleAuthError("Invalid or expired Google access token.")
            data = info.json()
            if data.get("aud") not in self.client_ids and data.get("azp") not in self.client_ids:
                raise GoogleAuthError("Token was issued for a different app.")
            if str(data.get("email_verified")).lower() != "true":
                raise GoogleAuthError("Google account email is not verified.")
            profile = await client.get(USERINFO_URL, headers={"Authorization": f"Bearer {token}"})
            extra = profile.json() if profile.status_code == 200 else {}
        return GoogleProfile(
            sub=data["sub"],
            email=data["email"],
            name=extra.get("name"),
            picture=extra.get("picture"),
        )
