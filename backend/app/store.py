"""Persistence for the FourScan API.

Holds profiles, settings, the document index and AI usage — never files. For users who turn
AI on, it also keeps each document's recognised text (for "Ask this document"); that text is
deleted with the document, when AI is turned off, and with the account.
`MongoStore` is the real store; `MemoryStore` backs the tests.
"""

import re
import uuid
from datetime import UTC, datetime
from typing import Any, Protocol

from pymongo import ASCENDING, DESCENDING, AsyncMongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError

DEFAULT_SETTINGS = {
    "wifi_only": False,
    "ai_enabled": False,
    "category_subfolders": False,
    "keep_local_days": 7,
}

Doc = dict[str, Any]


# Cached AI analyses (so a retried save is not charged twice) are kept this long.
CACHE_SECONDS = 7 * 24 * 3600


def empty_usage(user_id: str, period: str) -> Doc:
    return {"user_id": user_id, "month": period, "analyses": 0, "chats": 0}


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
        self,
        user_id: str,
        q: str | None,
        category: str | None,
        limit: int,
        drive_ids: list[str] | None = None,
    ) -> list[Doc]: ...
    async def delete_document(self, user_id: str, doc_id: str) -> bool: ...
    async def get_usage(self, user_id: str, month: str) -> Doc: ...
    async def consume_usage(self, user_id: str, period: str, field: str, limit: int) -> bool: ...
    async def refund_usage(self, user_id: str, period: str, field: str) -> None: ...
    async def get_document(self, user_id: str, doc_id: str) -> Doc | None: ...
    async def save_text(self, user_id: str, doc_id: str, pages: list[str]) -> None: ...
    async def get_text(self, user_id: str, doc_id: str) -> list[str] | None: ...
    async def delete_texts(self, user_id: str) -> None: ...
    async def get_cached(self, user_id: str, key: str) -> Doc | None: ...
    async def put_cached(self, user_id: str, key: str, value: Doc) -> None: ...


class MongoStore:
    def __init__(self, url: str, db_name: str, max_pool: int = 50):
        self.client: AsyncMongoClient = AsyncMongoClient(url, tz_aware=True, maxPoolSize=max_pool)
        db = self.client[db_name]
        self.users = db["users"]
        self.documents = db["documents"]
        self.ai_usage = db["ai_usage"]
        self.chat_sessions = db["chat_sessions"]
        self.texts = db["document_texts"]
        self.ai_cache = db["ai_cache"]

    async def init(self) -> None:
        await self.users.create_index("google_sub", unique=True)
        await self.documents.create_index(
            [("user_id", ASCENDING), ("drive_file_id", ASCENDING)], unique=True
        )
        await self.documents.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
        await self.ai_usage.create_index([("user_id", ASCENDING), ("month", ASCENDING)], unique=True)
        await self.texts.create_index([("user_id", ASCENDING), ("doc_id", ASCENDING)], unique=True)
        await self.ai_cache.create_index([("user_id", ASCENDING), ("key", ASCENDING)], unique=True)
        await self.ai_cache.create_index("created_at", expireAfterSeconds=CACHE_SECONDS)

    async def close(self) -> None:
        await self.client.close()

    async def login_user(self, sub: str, email: str, name: str | None, avatar: str | None) -> Doc:
        try:
            return await self._login(sub, email, name, avatar)
        except DuplicateKeyError:
            # A first sign-in from two devices at once: the other request created the user.
            return await self._login(sub, email, name, avatar)

    async def _login(self, sub: str, email: str, name: str | None, avatar: str | None) -> Doc:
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
        for coll in (self.documents, self.ai_usage, self.chat_sessions, self.texts, self.ai_cache):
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
        self,
        user_id: str,
        q: str | None,
        category: str | None,
        limit: int,
        drive_ids: list[str] | None = None,
    ) -> list[Doc]:
        query: Doc = {"user_id": user_id}
        if drive_ids is not None:
            query["drive_file_id"] = {"$in": drive_ids}
        if category:
            query["category"] = category
        if q:
            pattern = re.compile(re.escape(q), re.IGNORECASE)
            query["$or"] = [{"title": pattern}, {"ocr_excerpt": pattern}, {"summary": pattern}]
        cursor = self.documents.find(query).sort("created_at", DESCENDING).limit(limit)
        return await cursor.to_list(length=limit)

    async def delete_document(self, user_id: str, doc_id: str) -> bool:
        res = await self.documents.delete_one({"_id": doc_id, "user_id": user_id})
        await self.texts.delete_one({"user_id": user_id, "doc_id": doc_id})
        return res.deleted_count == 1

    async def get_usage(self, user_id: str, month: str) -> Doc:
        found = await self.ai_usage.find_one({"user_id": user_id, "month": month})
        return {**empty_usage(user_id, month), **(found or {})}

    async def consume_usage(self, user_id: str, period: str, field: str, limit: int) -> bool:
        """Adds one use if the count is still below `limit`; atomic, so parallel calls can't overshoot."""
        if limit <= 0:
            return False
        for _ in range(2):
            res = await self.ai_usage.update_one(
                {"user_id": user_id, "month": period, field: {"$lt": limit}}, {"$inc": {field: 1}}
            )
            if res.modified_count:
                return True
            if await self.ai_usage.find_one({"user_id": user_id, "month": period}):
                return False
            try:
                await self.ai_usage.insert_one(
                    {"_id": new_id(), **empty_usage(user_id, period), field: 1}
                )
                return True
            except DuplicateKeyError:
                continue  # created by a parallel call: try the update again
        return False

    async def refund_usage(self, user_id: str, period: str, field: str) -> None:
        await self.ai_usage.update_one(
            {"user_id": user_id, "month": period, field: {"$gt": 0}}, {"$inc": {field: -1}}
        )

    async def get_document(self, user_id: str, doc_id: str) -> Doc | None:
        return await self.documents.find_one({"_id": doc_id, "user_id": user_id})

    async def save_text(self, user_id: str, doc_id: str, pages: list[str]) -> None:
        await self.texts.update_one(
            {"user_id": user_id, "doc_id": doc_id},
            {"$set": {"pages": pages, "saved_at": now()}, "$setOnInsert": {"_id": new_id()}},
            upsert=True,
        )

    async def get_text(self, user_id: str, doc_id: str) -> list[str] | None:
        found = await self.texts.find_one({"user_id": user_id, "doc_id": doc_id})
        return found["pages"] if found else None

    async def delete_texts(self, user_id: str) -> None:
        await self.texts.delete_many({"user_id": user_id})
        await self.ai_cache.delete_many({"user_id": user_id})

    async def get_cached(self, user_id: str, key: str) -> Doc | None:
        found = await self.ai_cache.find_one({"user_id": user_id, "key": key})
        return found["value"] if found else None

    async def put_cached(self, user_id: str, key: str, value: Doc) -> None:
        await self.ai_cache.update_one(
            {"user_id": user_id, "key": key},
            {"$set": {"value": value, "created_at": now()}, "$setOnInsert": {"_id": new_id()}},
            upsert=True,
        )


class MemoryStore:
    """In-memory Store with the same behaviour, for tests and offline development."""

    def __init__(self) -> None:
        self.users: dict[str, Doc] = {}
        self.documents: dict[str, Doc] = {}
        self.usage: dict[tuple[str, str], Doc] = {}
        self.texts: dict[tuple[str, str], list[str]] = {}
        self.cache: dict[tuple[str, str], Doc] = {}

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
        await self.delete_texts(user_id)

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
        self,
        user_id: str,
        q: str | None,
        category: str | None,
        limit: int,
        drive_ids: list[str] | None = None,
    ) -> list[Doc]:
        def match(d: Doc) -> bool:
            if d["user_id"] != user_id or (category and d.get("category") != category):
                return False
            if drive_ids is not None and d["drive_file_id"] not in drive_ids:
                return False
            if q:
                needle = q.lower()
                haystack = [d.get("title", ""), d.get("ocr_excerpt") or "", *d.get("summary", [])]
                return any(needle in h.lower() for h in haystack)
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
        self.texts.pop((user_id, doc_id), None)
        return True

    async def get_usage(self, user_id: str, month: str) -> Doc:
        return {**empty_usage(user_id, month), **self.usage.get((user_id, month), {})}

    async def consume_usage(self, user_id: str, period: str, field: str, limit: int) -> bool:
        row = self.usage.setdefault((user_id, period), empty_usage(user_id, period))
        if row.get(field, 0) >= limit:
            return False
        row[field] = row.get(field, 0) + 1
        return True

    async def refund_usage(self, user_id: str, period: str, field: str) -> None:
        row = self.usage.get((user_id, period))
        if row and row.get(field, 0) > 0:
            row[field] -= 1

    async def get_document(self, user_id: str, doc_id: str) -> Doc | None:
        d = self.documents.get(doc_id)
        return dict(d) if d and d["user_id"] == user_id else None

    async def save_text(self, user_id: str, doc_id: str, pages: list[str]) -> None:
        self.texts[(user_id, doc_id)] = list(pages)

    async def get_text(self, user_id: str, doc_id: str) -> list[str] | None:
        return self.texts.get((user_id, doc_id))

    async def delete_texts(self, user_id: str) -> None:
        self.texts = {k: v for k, v in self.texts.items() if k[0] != user_id}
        self.cache = {k: v for k, v in self.cache.items() if k[0] != user_id}

    async def get_cached(self, user_id: str, key: str) -> Doc | None:
        return self.cache.get((user_id, key))

    async def put_cached(self, user_id: str, key: str, value: Doc) -> None:
        self.cache[(user_id, key)] = value
