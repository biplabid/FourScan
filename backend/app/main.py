"""FourScan API: profile, settings, document index and (later) the AI proxy.

Files never pass through this service — the apps talk to Google Drive directly.
"""

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

import jwt
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator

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
    return user_out(await store.update_user(user["_id"], patch))


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_me(user: UserDep, store: StoreDep):
    await store.delete_user(user["_id"])


@router.post("/documents", status_code=status.HTTP_201_CREATED)
async def index_document(body: DocumentIn, user: UserDep, store: StoreDep):
    return document_out(await store.upsert_document(user["_id"], body.model_dump()))


@router.get("/documents")
async def list_documents(
    user: UserDep,
    store: StoreDep,
    q: str | None = Query(default=None, max_length=200),
    category: str | None = Query(default=None, max_length=40),
    limit: int = Query(default=50, ge=1, le=200),
):
    docs = await store.list_documents(user["_id"], q, category, limit)
    return [document_out(d) for d in docs]


@router.delete("/documents/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(doc_id: str, user: UserDep, store: StoreDep):
    if not await store.delete_document(user["_id"], doc_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Document not found.")


@router.get("/ai/usage")
async def ai_usage(user: UserDep, store: StoreDep, settings: SettingsDep):
    month = datetime.now(UTC).strftime("%Y-%m")
    usage = await store.get_usage(user["_id"], month)
    return {
        "month": month,
        "analyses_used": usage["analyses"],
        "analyses_limit": settings.ai_analyses_per_month,
        "chats_used": usage["chats"],
        "chats_limit": settings.ai_chats_per_month,
    }


# ---------- App ----------


def create_app(store: Store | None = None, verifier: GoogleVerifier | None = None) -> FastAPI:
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
        yield
        if mongo is not None:
            await mongo.close()

    app = FastAPI(title="FourScan API", version="0.1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.include_router(router)
    return app


app = create_app()
