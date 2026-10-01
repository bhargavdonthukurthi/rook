from __future__ import annotations

from urllib.parse import quote, unquote

import httpx

from .settings import Settings


class ObjectStorage:
    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.base_url = settings.oci_par_url.rstrip("/") + "/"
        self._client = client or httpx.AsyncClient(timeout=60.0)
        self._owns_client = client is None

    @property
    def configured(self) -> bool:
        return bool(self.base_url.strip("/") and (self.base_url.startswith("http://") or self.base_url.startswith("https://")))

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    def url_for(self, key: str) -> str:
        return self.base_url + quote(key, safe="/")

    def key_from_url(self, url: str | None) -> str | None:
        return key_from_url(self.base_url, url)

    async def upload(self, key: str, content: bytes, content_type: str = "application/pdf") -> None:
        if not self.configured:
            return
        response = await self._client.put(self.url_for(key), content=content, headers={"Content-Type": content_type})
        response.raise_for_status()

    async def download(self, key: str) -> tuple[bytes, str]:
        if not self.configured:
            raise Exception("Object storage is not configured")
        response = await self._client.get(self.url_for(key))
        response.raise_for_status()
        return response.content, response.headers.get("content-type", "application/octet-stream")

    async def delete(self, key: str) -> None:
        if not self.configured:
            return
        response = await self._client.delete(self.url_for(key))
        if response.status_code not in (200, 204, 404):
            response.raise_for_status()


def key_from_url(base_url: str, url: str | None) -> str | None:
    """The object key behind a URL this storage handed out (``url_for``), or None for anything else (an external logo link, say)."""
    if not url or not base_url.strip("/") or not url.startswith(base_url):
        return None
    key = unquote(url[len(base_url):])
    return key or None
