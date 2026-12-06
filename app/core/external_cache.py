"""Небольшой слой кэша для ответов внешних API."""
from __future__ import annotations

import json
import time
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ExternalCache


async def get(session: AsyncSession, key: str) -> Any | None:
    """Возвращает значение из кэша или None, если записи нет или она истекла."""
    row = await session.get(ExternalCache, key)
    if row is None:
        return None
    if row.expires_at <= time.time():
        await session.delete(row)
        await session.commit()
        return None
    try:
        return json.loads(row.value)
    except ValueError:
        return None


async def put(session: AsyncSession, key: str, value: Any, ttl: float) -> None:
    """Сохраняет значение, перезаписывая предыдущее."""
    row = ExternalCache(
        key=key,
        value=json.dumps(value, ensure_ascii=False),
        expires_at=time.time() + ttl,
    )
    try:
        await session.merge(row)
        await session.commit()
    except Exception:
        # Кэш не должен ломать основной запрос; при гонке двух воркеров
        # достаточно откатиться и оставить запись тому, кто успел первым.
        await session.rollback()
