"""Persistence for the FourScan API.

Holds only profiles, settings, the document index and AI usage — never file contents.
`MongoStore` is the real store; `MemoryStore` backs the tests.
"""

import re
import uuid
from datetime import UTC, datetime
from typing import Any, Protocol

from pymongo import ASCENDING, DESCENDING, AsyncMongoClient, ReturnDocument

DEFAULT_SETTINGS = {
    "wifi_only": False,
    "ai_enabled": False,
    "category_subfolders": False,
    "keep_local_days": 7,
}

Doc = dict[str, Any]


def now() -> datetime:
    return datetime.now(UTC)


def new_id() -> str:
    return uuid.uuid4().hex


class Store(Protocol):
    async def login_user(self, sub: str, email: str, name: str | None, avatar: str | None) -> Doc: ...
    async def get_user(self, user_id: str) -> Doc | None: ...
    async def update_user(self, user_id: str, fields: Doc) -> Doc | None: ...
    async def delete_user(self, user_id: str) -> None: ...
    async def upsert_document(self, user_id: str, doc: Doc) -> Doc: ...
    async def list_documents(
        self, user_id: str, q: str | None, category: str | None, limit: int
    ) -> list[Doc]: ...
    async def delete_document(self, user_id: str, doc_id: str) -> bool: ...
    async def get_usage(self, user_id: str, month: str) -> Doc: ...


class MongoStore:
    def __init__(self, url: str, db_name: str):
        self.client: AsyncMongoClient = AsyncMongoClient(url, tz_aware=True)
        db = self.client[db_name]
        self.users = db["users"]
        self.documents = db["documents"]
        self.ai_usage = db["ai_usage"]
        self.chat_sessions = db["chat_sessions"]

    async def init(self) -> None:
        await self.users.create_index("google_sub", unique=True)
        await self.documents.create_index(
            [("user_id", ASCENDING), ("drive_file_id", ASCENDING)], unique=True
        )
        await self.documents.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
        await self.ai_usage.create_index([("user_id", ASCENDING), ("month", ASCENDING)], unique=True)

    async def close(self) -> None:
        await self.client.close()

    async def login_user(self, sub: str, email: str, name: str | None, avatar: str | None) -> Doc:
        return await self.users.find_one_and_update(
            {"google_sub": sub},
            {
                "$set": {"email": email, "name": name, "avatar": avatar, "last_seen_at": now()},
                "$setOnInsert": {
                    "_id": new_id(),
                    "drive": None,
                    "settings": dict(DEFAULT_SETTINGS),
                    "created_at": now(),
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )

    async def get_user(self, user_id: str) -> Doc | None:
        return await self.users.find_one({"_id": user_id})

    async def update_user(self, user_id: str, fields: Doc) -> Doc | None:
        return await self.users.find_one_and_update(
            {"_id": user_id}, {"$set": fields}, return_document=ReturnDocument.AFTER
        )

    async def delete_user(self, user_id: str) -> None:
        for coll in (self.documents, self.ai_usage, self.chat_sessions):
            await coll.delete_many({"user_id": user_id})
        await self.users.delete_one({"_id": user_id})

    async def upsert_document(self, user_id: str, doc: Doc) -> Doc:
        fields = {k: v for k, v in doc.items() if k != "drive_file_id"}
        return await self.documents.find_one_and_update(
            {"user_id": user_id, "drive_file_id": doc["drive_file_id"]},
            {
                "$set": {**fields, "uploaded_at": now()},
                "$setOnInsert": {"_id": new_id(), "created_at": now()},
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )

    async def list_documents(
        self, user_id: str, q: str | None, category: str | None, limit: int
    ) -> list[Doc]:
        query: Doc = {"user_id": user_id}
        if category:
            query["category"] = category
        if q:
            pattern = re.compile(re.escape(q), re.IGNORECASE)
            query["$or"] = [{"title": pattern}, {"ocr_excerpt": pattern}]
        cursor = self.documents.find(query).sort("created_at", DESCENDING).limit(limit)
        return await cursor.to_list(length=limit)

    async def delete_document(self, user_id: str, doc_id: str) -> bool:
        res = await self.documents.delete_one({"_id": doc_id, "user_id": user_id})
        return res.deleted_count == 1

    async def get_usage(self, user_id: str, month: str) -> Doc:
        found = await self.ai_usage.find_one({"user_id": user_id, "month": month})
        return found or {"user_id": user_id, "month": month, "analyses": 0, "chats": 0}


class MemoryStore:
    """In-memory Store with the same behaviour, for tests and offline development."""

    def __init__(self) -> None:
        self.users: dict[str, Doc] = {}
        self.documents: dict[str, Doc] = {}
        self.usage: dict[tuple[str, str], Doc] = {}

    async def login_user(self, sub: str, email: str, name: str | None, avatar: str | None) -> Doc:
        user = next((u for u in self.users.values() if u["google_sub"] == sub), None)
        if user is None:
            user = {
                "_id": new_id(),
                "google_sub": sub,
                "drive": None,
                "settings": dict(DEFAULT_SETTINGS),
                "created_at": now(),
            }
            self.users[user["_id"]] = user
        user.update(email=email, name=name, avatar=avatar, last_seen_at=now())
        return dict(user)

    async def get_user(self, user_id: str) -> Doc | None:
        u = self.users.get(user_id)
        return dict(u) if u else None

    async def update_user(self, user_id: str, fields: Doc) -> Doc | None:
        u = self.users.get(user_id)
        if u is None:
            return None
        for key, value in fields.items():
            target = u
            *path, last = key.split(".")
            for p in path:
                target = target.setdefault(p, {})
            target[last] = value
        return dict(u)

    async def delete_user(self, user_id: str) -> None:
        self.users.pop(user_id, None)
        self.documents = {k: d for k, d in self.documents.items() if d["user_id"] != user_id}
        self.usage = {k: v for k, v in self.usage.items() if k[0] != user_id}

    async def upsert_document(self, user_id: str, doc: Doc) -> Doc:
        existing = next(
            (
                d
                for d in self.documents.values()
                if d["user_id"] == user_id and d["drive_file_id"] == doc["drive_file_id"]
            ),
            None,
        )
        if existing is None:
            existing = {"_id": new_id(), "user_id": user_id, "created_at": now()}
            self.documents[existing["_id"]] = existing
        existing.update(doc, uploaded_at=now())
        return dict(existing)

    async def list_documents(
        self, user_id: str, q: str | None, category: str | None, limit: int
    ) -> list[Doc]:
        def match(d: Doc) -> bool:
            if d["user_id"] != user_id or (category and d.get("category") != category):
                return False
            if q:
                needle = q.lower()
                return needle in d.get("title", "").lower() or needle in (
                    d.get("ocr_excerpt") or ""
                ).lower()
            return True

        found = sorted(
            (d for d in self.documents.values() if match(d)),
            key=lambda d: d["created_at"],
            reverse=True,
        )
        return [dict(d) for d in found[:limit]]

    async def delete_document(self, user_id: str, doc_id: str) -> bool:
        d = self.documents.get(doc_id)
        if d is None or d["user_id"] != user_id:
            return False
        del self.documents[doc_id]
        return True

    async def get_usage(self, user_id: str, month: str) -> Doc:
        return self.usage.get(
            (user_id, month), {"user_id": user_id, "month": month, "analyses": 0, "chats": 0}
        )
