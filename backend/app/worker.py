"""The automation worker: ``python -m app.worker`` (ARCHITECTURE.md §10.6).

Runs as its own process from the same image. A lease row in the database keeps a
single instance active; a second one simply waits. It writes a heartbeat file
after every pass so the container healthcheck can tell a hung worker from a quiet one.
The worker never sends anything outside the system.
"""
from __future__ import annotations

import asyncio
import logging
import os
import signal
import socket
import sys
from datetime import datetime, timezone
from pathlib import Path

from . import automation, backup
from .settings import Settings, get_settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient

log = logging.getLogger("rook.worker")
HEARTBEAT_FILE = Path(os.environ.get("WORKER_HEARTBEAT_FILE", "/tmp/rook-worker-heartbeat"))


def holder_id() -> str:
    return f"{socket.gethostname()}:{os.getpid()}"


def touch_heartbeat(path: Path | None = None) -> None:
    path = path or HEARTBEAT_FILE
    try:
        path.write_text(datetime.now(timezone.utc).isoformat(), encoding="utf-8")
    except OSError:
        log.warning("could not write the heartbeat file %s", path)


async def run_forever(settings: Settings, db: TursoPipelineClient, stop: asyncio.Event, storage: ObjectStorage | None = None) -> None:
    holder = holder_id()
    while not stop.is_set():
        try:
            summary = await automation.run_once(db, settings, holder, datetime.now(timezone.utc), storage)
            log.info("worker pass: %s", summary)
        except Exception:    # one bad pass must not kill the worker
            log.exception("worker pass failed")
        touch_heartbeat()
        try:
            await asyncio.wait_for(stop.wait(), timeout=settings.worker_poll_seconds)
        except asyncio.TimeoutError:
            pass
    await automation.release_lease(db, holder)


async def main() -> None:
    settings = get_settings()
    db = TursoPipelineClient(settings)
    if not db.configured:
        log.error("TURSO_URL / TURSO_AUTH_TOKEN are not set; the worker has nothing to watch")
        sys.exit(1)
    storage = ObjectStorage(settings)
    if not backup.backup_enabled(settings, storage):
        log.warning("Nightly backups are off: set BACKUP_ENCRYPTION_KEY and OCI_PAR_URL to enable them")
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:    # Windows
            pass
    try:
        await run_forever(settings, db, stop, storage)
    finally:
        await storage.close()
        await db.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    asyncio.run(main())
