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

from .ai import AiClient, AiError, ChatTurn, GeminiClient
from .config import Settings, get_settings
from .google import GoogleAuthError, GoogleVerifier, RealGoogleVerifier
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


async def current_user(
    request: Request,
    store: Annotated[Store, Depends(get_store)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in.")
    try:
        claims = jwt.decode(header[7:], settings.jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired. Sign in again.")
    user = await store.get_user(claims["sub"])
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account not found.")
    return user


StoreDep = Annotated[Store, Depends(get_store)]
UserDep = Annotated[dict[str, Any], Depends(current_user)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
AiDep = Annotated[AiClient, Depends(get_ai)]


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
async def index_document(body: DocumentIn, user: UserDep, store: StoreDep):
    fields = body.model_dump(exclude={"ocr_pages"})
    ai_on = bool(user["settings"].get("ai_enabled"))
    if not ai_on:
        fields["ocr_excerpt"] = None  # document text is kept only for people who turned AI on
    keep_text = bool(ai_on and body.ocr_pages and any(body.ocr_pages))
    fields["has_text"] = keep_text
    doc = await store.upsert_document(user["_id"], fields)
    if keep_text:
        await store.save_text(user["_id"], doc["_id"], body.ocr_pages or [])
    return document_out(doc)


@router.get("/documents/{doc_id}")
async def get_document(doc_id: str, user: UserDep, store: StoreDep):
    doc = await store.get_document(user["_id"], doc_id)
    if doc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found.")
    return document_out(doc)


@router.get("/documents")
async def list_documents(
    user: UserDep,
    store: StoreDep,
    q: str | None = Query(default=None, max_length=200),
    category: str | None = Query(default=None, max_length=40),
    limit: int = Query(default=50, ge=1, le=200),
    drive_ids: str | None = Query(default=None, max_length=20_000),
):
    ids = [i for i in drive_ids.split(",") if i][:200] if drive_ids is not None else None
    docs = await store.list_documents(user["_id"], q, category, limit, ids)
    return [document_out(d) for d in docs]


@router.delete("/documents/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(doc_id: str, user: UserDep, store: StoreDep):
    if not await store.delete_document(user["_id"], doc_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found.")


@router.post("/ai/analyze")
async def ai_analyze(body: AnalyzeIn, user: UserDep, store: StoreDep, settings: SettingsDep, ai: AiDep):
    """Suggests a name, category, summary and key facts from a scan's recognised text.

    The text is not stored here; it is kept only when the scan is indexed (and AI is on).
    """
    require_ai_on(user)
    if sum(len(p.strip()) for p in body.pages) < 20:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Not enough text to analyse.")
    key = hashlib.sha256(json.dumps([body.kind, body.pages]).encode()).hexdigest()
    cached = await store.get_cached(user["_id"], key)
    if cached is not None:
        return cached
    await charge(store, settings, user["_id"], "analyses", settings.ai_analyses_per_month)
    try:
        result = await ai.analyze(body.pages, body.kind)
    except AiError as e:
        await refund(store, user["_id"], "analyses")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(e))
    out = {
        "title": result.title,
        "category": result.category,
        "summary": result.summary,
        "key_fields": result.key_fields,
        "language": result.language,
    }
    await store.put_cached(user["_id"], key, out)
    return out


@router.post("/documents/{doc_id}/ask")
async def ask_document(
    doc_id: str, body: AskIn, user: UserDep, store: StoreDep, settings: SettingsDep, ai: AiDep
):
    """Answers a question about one document from its stored text ("Ask this document")."""
    require_ai_on(user)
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
        answer = await ai.chat(doc["title"], pages, history, body.question)
    except AiError as e:
        await refund(store, user["_id"], "chats")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(e))
    return {"answer": answer.text, "pages": answer.pages}


@router.get("/ai/usage")
async def ai_usage(request: Request, user: UserDep, store: StoreDep, settings: SettingsDep):
    month = this_month()
    usage = await store.get_usage(user["_id"], month)
    return {
        "month": month,
        "analyses_used": usage["analyses"],
        "analyses_limit": settings.ai_analyses_per_month,
        "chats_used": usage["chats"],
        "chats_limit": settings.ai_chats_per_month,
        "available": request.app.state.ai is not None,
    }


# ---------- App ----------


def create_app(
    store: Store | None = None,
    verifier: GoogleVerifier | None = None,
    ai: AiClient | None = None,
) -> FastAPI:
    settings = get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        mongo: MongoStore | None = None
        if store is not None:
            app.state.store = store
        elif settings.store == "memory":
            app.state.store = MemoryStore()
        else:
            mongo = MongoStore(settings.mongo_url, settings.mongo_db)
            await mongo.init()
            app.state.store = mongo
        app.state.verifier = verifier or RealGoogleVerifier(settings.client_ids)
        if ai is not None:
            app.state.ai = ai
        elif settings.gemini_api_key:
            app.state.ai = GeminiClient(settings.gemini_api_key, settings.gemini_model)
        else:
            app.state.ai = None
        yield
        if mongo is not None:
            await mongo.close()

    app = FastAPI(title="FourScan API", version="0.4.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.include_router(router)
    return app


app = create_app()
