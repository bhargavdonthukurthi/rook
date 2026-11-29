"""One timezone per organization: the clock behind every retail "today".

An organization stores an IANA zone name (`orgs.timezone`, default "UTC"). Retail dates (an entry's date, "overdue", today's /
this month's sales, default movement dates, ...) are calendar days, so "today" must be the organization's local day, not the server's:
at 01:00 in Asia/Kolkata it is still the previous day in UTC. This module is the only place that reads the clock for those dates.
Invoice / payroll date logic is not part of this and is left alone.

`utc_now` is the single clock; tests patch it. A stored zone name that cannot be loaded (corrupt row, missing tz database) falls
back to UTC instead of failing the request.
"""
from __future__ import annotations

from datetime import UTC, date, datetime
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException

from .turso import TursoPipelineClient

DEFAULT_TIMEZONE = "UTC"
INVALID_TIMEZONE = "Unknown timezone; use an IANA name such as Asia/Kolkata or America/New_York"
_MAX_NAME = 64


def utc_now() -> datetime:
    """The clock for every organization date (patched in tests)."""
    return datetime.now(UTC)


@lru_cache(maxsize=512)
def _zone(name: str) -> ZoneInfo:
    return ZoneInfo(name)


def is_valid_timezone(name: str | None) -> bool:
    text = (name or "").strip()
    if not text or len(text) > _MAX_NAME or text != name:
        return False
    try:
        _zone(text)
    except (ZoneInfoNotFoundError, ValueError, OSError):    # ValueError: malformed key ("../x"), OSError: unreadable data file
        return False
    return True


def validate_timezone(name: str | None) -> str:
    """The name itself when it is a real IANA zone, else a plain 422 (IANA names only: no abbreviations like IST or offsets)."""
    if not isinstance(name, str) or not is_valid_timezone(name):
        raise HTTPException(status_code=422, detail=INVALID_TIMEZONE)
    return name


def org_now(timezone: str | None = None) -> datetime:
    """The current moment in the organization's zone (UTC when the zone is missing or unusable)."""
    name = (timezone or DEFAULT_TIMEZONE).strip()
    try:
        zone = _zone(name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        zone = _zone(DEFAULT_TIMEZONE)
    return utc_now().astimezone(zone)


def org_today(timezone: str | None = None) -> date:
    return org_now(timezone).date()


async def org_timezone(db: TursoPipelineClient, org_id: int) -> str:
    """The stored zone name of an organization (UTC for an unknown organization or an empty value)."""
    row = await db.one("SELECT timezone FROM orgs WHERE id = ?", [org_id])
    return str((row or {}).get("timezone") or DEFAULT_TIMEZONE)


async def today_for_org(db: TursoPipelineClient, org_id: int) -> str:
    """Today's date (YYYY-MM-DD) in the organization's zone."""
    return org_today(await org_timezone(db, org_id)).isoformat()
