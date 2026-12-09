"""FourScan API: profile, settings, document index and the AI proxy.

Files never pass through this service — the apps talk to Google Drive directly.
"""

import hashlib
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

import jwt
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator

from .ai import AiClient, AiError, ChatTurn, GeminiClient, Provider
from .ai_policy import Policy, policy_for
from .config import Settings, get_settings
from .google import GoogleAuthError, GoogleVerifier, RealGoogleVerifier
from .providers import CEREBRAS_URL, GROQ_URL, ChainClient, OpenAICompatClient
from .ratelimit import RateLimitMiddleware
from .store import MemoryStore, MongoStore, Store

# ---------- Schemas ----------


class GoogleSignIn(BaseModel):
    id_token: str | None = None
    access_token: str | None = None

    @model_validator(mode="after")
    def one_token(self):
        if not (self.id_token or self.access_token):
            raise ValueError("Send id_token or access_token.")
        return self


class DriveIn(BaseModel):
    root_id: str = Field(min_length=1)
    docs_id: str = Field(min_length=1)
    photos_id: str = Field(min_length=1)


class SettingsPatch(BaseModel):
    wifi_only: bool | None = None
    ai_enabled: bool | None = None
    category_subfolders: bool | None = None
    keep_local_days: int | None = Field(default=None, ge=0, le=365)


class DocumentIn(BaseModel):
    drive_file_id: str = Field(min_length=1)
    kind: Literal["pdf", "jpeg"]
    title: str = Field(min_length=1, max_length=300)
    category: str = Field(default="document", max_length=40)
    pages: int = Field(default=1, ge=1, le=1000)
    size: int = Field(default=0, ge=0)
    sha256: str | None = Field(default=None, max_length=64)
    summary: list[str] = Field(default_factory=list, max_length=10)
    key_fields: dict[str, str] = Field(default_factory=dict)
    ocr_excerpt: str | None = Field(default=None, max_length=2048)
    # Full recognised text, page by page. Kept only when the user has AI turned on.
    ocr_pages: list[Annotated[str, Field(max_length=20_000)]] | None = Field(
        default=None, max_length=300
    )


class AnalyzeIn(BaseModel):
    kind: Literal["pdf", "jpeg"] = "pdf"
    pages: list[Annotated[str, Field(max_length=20_000)]] = Field(min_length=1, max_length=300)


class ChatTurnIn(BaseModel):
    role: Literal["user", "model"]
    text: str = Field(min_length=1, max_length=4000)


class AskIn(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    history: list[ChatTurnIn] = Field(default_factory=list, max_length=12)


def user_out(u: dict[str, Any]) -> dict[str, Any]:
    drive = u.get("drive")
    if drive and isinstance(drive.get("connected_at"), datetime):
        drive = {**drive, "connected_at": drive["connected_at"].isoformat()}
    return {
        "id": u["_id"],
        "email": u["email"],
        "name": u.get("name"),
        "avatar": u.get("avatar"),
        "drive": drive,
        "settings": u["settings"],
    }


def document_out(d: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in d.items() if k not in ("_id", "user_id")}
    out["id"] = d["_id"]
    for key in ("created_at", "uploaded_at"):
        if isinstance(out.get(key), datetime):
            out[key] = out[key].isoformat()
    return out


# ---------- Dependencies ----------


def get_store(request: Request) -> Store:
    return request.app.state.store


def get_verifier(request: Request) -> GoogleVerifier:
    return request.app.state.verifier


def get_ai(request: Request) -> AiClient:
    ai = request.app.state.ai
    if ai is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "AI is not set up on this server.")
    return ai


def issue_session(user_id: str, settings: Settings) -> str:
    now = datetime.now(UTC)
    payload = {"sub": user_id, "iat": now, "exp": now + timedelta(hours=settings.session_hours)}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def session_user_id(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> str:
    """The signed-in user's id, from the session token alone (no database call).

    Enough for routes that only read or delete the caller's own records: every query is
    scoped to this id, so a deleted account's leftover token finds nothing.
    """
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in.")
    try:
        claims = jwt.decode(header[7:], settings.jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired. Sign in again.")
    return claims["sub"]


async def current_user(
    user_id: Annotated[str, Depends(session_user_id)],
    store: Annotated[Store, Depends(get_store)],
) -> dict[str, Any]:
    """The full user record, for routes that need the account's current settings (AI on/off)."""
    user = await store.get_user(user_id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account not found.")
    return user


StoreDep = Annotated[Store, Depends(get_store)]
UserDep = Annotated[dict[str, Any], Depends(current_user)]
UserIdDep = Annotated[str, Depends(session_user_id)]  # cheaper: no database call
SettingsDep = Annotated[Settings, Depends(get_settings)]
AiDep = Annotated[AiClient, Depends(get_ai)]


def request_country(request: Request, settings: Settings) -> str | None:
    """The client's country: from the proxy (IP-based) if one is configured, else from the app."""
    if settings.country_header:
        value = request.headers.get(settings.country_header, "")
        if value:
            return value.split(",")[0].strip()[:2] or None  # "IN" or "IN,mumbai" style
    return request.headers.get("X-FourScan-Country") or None


def user_policy(request: Request, settings: Settings) -> Policy:
    ai = request.app.state.ai
    configured = list(getattr(ai, "names", [])) if ai is not None else []
    return policy_for(request_country(request, settings), configured, settings.dpa_signed)


def require_cloud(policy: Policy) -> None:
    if not policy.cloud_allowed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, policy.describe())


def this_month() -> str:
    return datetime.now(UTC).strftime("%Y-%m")


def require_ai_on(user: dict[str, Any]) -> None:
    if not user["settings"].get("ai_enabled"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "AI is turned off in your settings.")


async def charge(store: Store, settings: Settings, user_id: str, field: str, limit: int) -> None:
    """Counts one AI use against the user's monthly quota and the server's daily cap."""
    if not await store.consume_usage(user_id, this_month(), field, limit):
        what = "document analyses" if field == "analyses" else "questions"
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"You have used this month's {limit} AI {what}. They reset on the 1st.",
        )
    day = datetime.now(UTC).strftime("%Y-%m-%d")
    if not await store.consume_usage("*", day, "calls", settings.ai_calls_per_day):
        await store.refund_usage(user_id, this_month(), field)
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "FourScan AI is busy today. Try again tomorrow."
        )


async def refund(store: Store, user_id: str, field: str) -> None:
    await store.refund_usage(user_id, this_month(), field)
    await store.refund_usage("*", datetime.now(UTC).strftime("%Y-%m-%d"), "calls")

# ---------- Routes ----------

router = APIRouter(prefix="/api")


@router.get("/health")
async def health():
    return {"status": "ok"}


@router.post("/auth/google")
async def auth_google(
    body: GoogleSignIn,
    store: StoreDep,
    settings: SettingsDep,
    verifier: Annotated[GoogleVerifier, Depends(get_verifier)],
):
    try:
        profile = (
            await verifier.verify_id_token(body.id_token)
            if body.id_token
            else await verifier.verify_access_token(body.access_token or "")
        )
    except GoogleAuthError as e:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(e))
    user = await store.login_user(profile.sub, profile.email, profile.name, profile.picture)
    return {"token": issue_session(user["_id"], settings), "user": user_out(user)}


@router.get("/me")
async def me(user: UserDep):
    return user_out(user)


@router.put("/me/drive")
async def save_drive(body: DriveIn, user: UserDep, store: StoreDep):
    drive = {**body.model_dump(), "connected_at": datetime.now(UTC)}
    return user_out(await store.update_user(user["_id"], {"drive": drive}))


@router.patch("/me/settings")
async def update_settings(body: SettingsPatch, user: UserDep, store: StoreDep):
    patch = {f"settings.{k}": v for k, v in body.model_dump(exclude_none=True).items()}
    if not patch:
        return user_out(user)
    if body.ai_enabled is False:
        await store.delete_texts(user["_id"])  # AI off: forget the stored document text
    return user_out(await store.update_user(user["_id"], patch))


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_me(user: UserDep, store: StoreDep):
    await store.delete_user(user["_id"])


@router.post("/documents", status_code=status.HTTP_201_CREATED)
async def index_document(
    body: DocumentIn, request: Request, user: UserDep, store: StoreDep, settings: SettingsDep
):
    fields = body.model_dump(exclude={"ocr_pages"})
    # Text is kept only for people with AI on, where cloud AI may process it.
    ai_on = bool(user["settings"].get("ai_enabled")) and user_policy(request, settings).cloud_allowed
    if not ai_on:
        fields["ocr_excerpt"] = None  # document text is kept only for people who turned AI on
    keep_text = bool(ai_on and body.ocr_pages and any(body.ocr_pages))
    fields["has_text"] = keep_text
    doc = await store.upsert_document(user["_id"], fields)
    if keep_text:
        await store.save_text(user["_id"], doc["_id"], body.ocr_pages or [])
    return document_out(doc)


@router.get("/documents/{doc_id}")
async def get_document(doc_id: str, user_id: UserIdDep, store: StoreDep):
    doc = await store.get_document(user_id, doc_id)
    if doc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found.")
    return document_out(doc)


@router.get("/documents")
async def list_documents(
    user_id: UserIdDep,
    store: StoreDep,
    q: str | None = Query(default=None, max_length=200),
    category: str | None = Query(default=None, max_length=40),
    limit: int = Query(default=50, ge=1, le=200),
    drive_ids: str | None = Query(default=None, max_length=20_000),
):
    ids = [i for i in drive_ids.split(",") if i][:200] if drive_ids is not None else None
    docs = await store.list_documents(user_id, q, category, limit, ids)
    return [document_out(d) for d in docs]


@router.delete("/documents/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(doc_id: str, user_id: UserIdDep, store: StoreDep):
    if not await store.delete_document(user_id, doc_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found.")


@router.post("/ai/analyze")
async def ai_analyze(
    body: AnalyzeIn,
    request: Request,
    user: UserDep,
    store: StoreDep,
    settings: SettingsDep,
    ai: AiDep,
):
    """Suggests a name, category, summary and key facts from a scan's recognised text.

    The text is not stored here; it is kept only when the scan is indexed (and AI is on).
    """
    require_ai_on(user)
    policy = user_policy(request, settings)
    require_cloud(policy)
    if sum(len(p.strip()) for p in body.pages) < 20:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Not enough text to analyse.")
    key = hashlib.sha256(json.dumps([body.kind, body.pages]).encode()).hexdigest()
    cached = await store.get_cached(user["_id"], key)
    if cached is not None:
        return cached
    await charge(store, settings, user["_id"], "analyses", settings.ai_analyses_per_month)
    try:
        result = await ai.analyze(body.pages, body.kind, allowed=set(policy.providers))
    except AiError as e:
        await refund(store, user["_id"], "analyses")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(e))
    out = {
        "title": result.title,
        "category": result.category,
        "summary": result.summary,
        "key_fields": result.key_fields,
        "language": result.language,
        "provider": result.provider,
    }
    await store.put_cached(user["_id"], key, out)
    return out


@router.post("/documents/{doc_id}/ask")
async def ask_document(
    doc_id: str,
    body: AskIn,
    request: Request,
    user: UserDep,
    store: StoreDep,
    settings: SettingsDep,
    ai: AiDep,
):
    """Answers a question about one document from its stored text ("Ask this document")."""
    require_ai_on(user)
    policy = user_policy(request, settings)
    require_cloud(policy)
    doc = await store.get_document(user["_id"], doc_id)
    if doc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found.")
    pages = await store.get_text(user["_id"], doc_id)
    if not pages:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "FourScan has no text for this document. Only scans saved with AI on can be asked about.",
        )
    await charge(store, settings, user["_id"], "chats", settings.ai_chats_per_month)
    history = [ChatTurn(role=t.role, text=t.text) for t in body.history]
    try:
        answer = await ai.chat(
            doc["title"], pages, history, body.question, allowed=set(policy.providers)
        )
    except AiError as e:
        await refund(store, user["_id"], "chats")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(e))
    return {"answer": answer.text, "pages": answer.pages, "provider": answer.provider}


@router.get("/ai/usage")
async def ai_usage(request: Request, user_id: UserIdDep, store: StoreDep, settings: SettingsDep):
    month = this_month()
    usage = await store.get_usage(user_id, month)
    policy = user_policy(request, settings)
    return {
        "month": month,
        "analyses_used": usage["analyses"],
        "analyses_limit": settings.ai_analyses_per_month,
        "chats_used": usage["chats"],
        "chats_limit": settings.ai_chats_per_month,
        "available": request.app.state.ai is not None,
        "policy": {
            "country": policy.country,
            "region": policy.region,
            "providers": list(policy.providers),
            "cloud_allowed": policy.cloud_allowed,
            "message": policy.describe(),
        },
    }


# ---------- App ----------


def build_ai(settings: Settings) -> ChainClient | None:
    """The free-first chain from settings; providers without a key are left out."""
    available: dict[str, Provider] = {}
    if settings.groq_api_key:
        available["groq"] = OpenAICompatClient(
            "groq", GROQ_URL, settings.groq_api_key, settings.groq_model, settings.groq_max_chars
        )
    if settings.cerebras_api_key:
        available["cerebras"] = OpenAICompatClient(
            "cerebras",
            CEREBRAS_URL,
            settings.cerebras_api_key,
            settings.cerebras_model,
            settings.cerebras_max_chars,
        )
    if settings.gemini_api_key:
        available["gemini"] = GeminiClient(settings.gemini_api_key, settings.gemini_model)
    chain = [available[name] for name in settings.provider_order if name in available]
    return ChainClient(chain) if chain else None


def create_app(
    store: Store | None = None,
    verifier: GoogleVerifier | None = None,
    ai: AiClient | None = None,
) -> FastAPI:
    settings = get_settings()
    if settings.environment == "production":
        problems = settings.production_problems()
        if problems:
            raise RuntimeError("Unsafe production settings: " + " ".join(problems))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        mongo: MongoStore | None = None
        if store is not None:
            app.state.store = store
        elif settings.store == "memory":
            app.state.store = MemoryStore()
        else:
            mongo = MongoStore(settings.mongo_url, settings.mongo_db, settings.mongo_max_pool)
            await mongo.init()
            app.state.store = mongo
        if settings.loadtest_mode and (verifier is None or ai is None):
            from .loadtest_support import LoadtestAi, LoadtestVerifier

            verifier_ = verifier or LoadtestVerifier()
            ai_ = ai or LoadtestAi()
        else:
            verifier_, ai_ = verifier, ai
        app.state.verifier = verifier_ or RealGoogleVerifier(settings.client_ids)
        app.state.ai = ai_ if ai_ is not None else build_ai(settings)
        yield
        if mongo is not None:
            await mongo.close()

    # No interactive docs or OpenAPI schema in production: they only map the API for strangers.
    public_docs = settings.environment != "production"
    app = FastAPI(
        title="FourScan API",
        version="0.5.0",
        lifespan=lifespan,
        docs_url="/docs" if public_docs else None,
        redoc_url="/redoc" if public_docs else None,
        openapi_url="/openapi.json" if public_docs else None,
    )
    app.add_middleware(
        RateLimitMiddleware,
        per_minute=settings.rate_limit_per_minute,
        auth_per_minute=settings.auth_rate_limit_per_minute,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type", "X-FourScan-Country"],
    )
    app.include_router(router)
    return app


app = create_app()
