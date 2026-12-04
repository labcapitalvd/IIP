"""Cliente asíncrono para Google Drive API v3 (OAuth2 backend + subida resumible directa)."""

from __future__ import annotations

import asyncio
import json
import os
import random
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx

from shared.utils import decrypt, getLogger

from domain.services.errors import (
    DriveIntegrationError,
    DriveNotFoundError,
    DriveQuotaError,
)

logger = getLogger(__name__)

OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable"

_DEV_DEFAULT_ORIGINS = [
    "http://localhost:4287",
    "http://127.0.0.1:4287",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://localhost:4290",
    "https://127.0.0.1:4290",
]


def _normalize_origin(raw: str | None) -> str:
    return (raw or "").strip().rstrip("/")


def get_public_cors_origins() -> list[str]:
    production_mode = os.getenv("PRODUCTION_MODE", "false").lower() in ("1", "true", "yes")
    if not production_mode:
        return list(_DEV_DEFAULT_ORIGINS)
    raw = os.getenv("PUBLIC_ORIGINS", "")
    return [_normalize_origin(item) for item in raw.split(",") if _normalize_origin(item) and item.strip() != "*"]


def _parse_origins_csv(raw: str | None) -> set[str]:
    out: set[str] = set()
    for item in (raw or "").split(","):
        norm = _normalize_origin(item)
        if norm and norm != "*":
            out.add(norm)
    return out


def get_drive_allowed_origins() -> set[str]:
    allowed: set[str] = set(get_public_cors_origins())
    allowed.update(_parse_origins_csv(os.getenv("PUBLIC_ORIGINS", "")))
    frontend_origin = _normalize_origin(os.getenv("FRONTEND_ORIGIN"))
    if frontend_origin:
        allowed.add(frontend_origin)
    allowed.update(drive_client.get_runtime_allowed_origins())
    return allowed


@dataclass(frozen=True)
class DriveOAuthCredentials:
    client_id: str
    client_secret: str
    refresh_token: str


def _escape_drive_query(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


class GoogleDriveClient:
    """Cliente async reutilizable con renovación automática de access_token y backoff."""

    def __init__(self) -> None:
        self._http: httpx.AsyncClient | None = None
        self._access_token: str | None = None
        self._token_expires_at: float = 0.0
        self._token_lock = asyncio.Lock()
        self._runtime_creds: DriveOAuthCredentials | None = None
        self._runtime_root_folder_id: str | None = None
        self._runtime_allowed_origins: set[str] = set()

    def set_runtime_config(
        self,
        creds: DriveOAuthCredentials,
        root_folder_id: str,
        allowed_origins: str | None = None,
    ) -> None:
        self._runtime_creds = creds
        self._runtime_root_folder_id = root_folder_id.strip()
        self._runtime_allowed_origins = _parse_origins_csv(allowed_origins)
        self._access_token = None
        self._token_expires_at = 0.0

    def set_runtime_allowed_origins(self, allowed_origins: str | None) -> None:
        self._runtime_allowed_origins = _parse_origins_csv(allowed_origins)

    def get_runtime_allowed_origins(self) -> set[str]:
        return set(self._runtime_allowed_origins)

    def clear_runtime_config(self) -> None:
        self._runtime_creds = None
        self._runtime_root_folder_id = None
        self._runtime_allowed_origins = set()
        self._access_token = None
        self._token_expires_at = 0.0

    async def reload_from_db(self, session) -> bool:
        from sqlalchemy import select
        from shared.models import DriveConfig

        row = await session.scalar(
            select(DriveConfig).order_by(DriveConfig.updated_at.desc())
        )
        if row is None:
            self.clear_runtime_config()
            return False
        creds = DriveOAuthCredentials(
            client_id=decrypt(row.client_id_enc),
            client_secret=decrypt(row.client_secret_enc),
            refresh_token=decrypt(row.refresh_token_enc),
        )
        self.set_runtime_config(creds, row.root_folder_id, row.allowed_origins)
        return True

    async def start(self) -> None:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0))
        if not self.is_configured():
            logger.warning(
                "Google Drive OAuth no configurado aún; configúralo desde Administración -> Google Drive."
            )

    async def close(self) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None
        self._access_token = None
        self._token_expires_at = 0.0

    def _ensure_http(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0))
        return self._http

    @staticmethod
    def _secret_path() -> str:
        return os.getenv("GOOGLE_DRIVE_OAUTH_SECRET_PATH", "/run/secrets/google_drive_oauth")

    def _load_credentials(self) -> DriveOAuthCredentials:
        if self._runtime_creds is not None:
            return self._runtime_creds

        secret_path = self._secret_path()
        if os.path.exists(secret_path):
            try:
                raw = json.loads(open(secret_path, "r", encoding="utf-8").read())
                cid = str(raw.get("client_id") or "").strip()
                csec = str(raw.get("client_secret") or "").strip()
                rtok = str(raw.get("refresh_token") or "").strip()
                if cid and csec and rtok:
                    return DriveOAuthCredentials(cid, csec, rtok)
            except Exception as exc:
                raise DriveIntegrationError(
                    f"No se pudo leer el secreto de Google Drive ({secret_path})."
                ) from exc

        cid = os.getenv("GOOGLE_DRIVE_CLIENT_ID", "").strip()
        csec = os.getenv("GOOGLE_DRIVE_CLIENT_SECRET", "").strip()
        rtok = os.getenv("GOOGLE_DRIVE_REFRESH_TOKEN", "").strip()
        if cid and csec and rtok:
            return DriveOAuthCredentials(cid, csec, rtok)

        raise DriveIntegrationError(
            "Google Drive OAuth no está configurado en el servidor."
        )

    def is_configured(self) -> bool:
        try:
            self._load_credentials()
            return bool(self._runtime_root_folder_id or os.getenv("GOOGLE_DRIVE_ROOT_FOLDER_ID", "").strip())
        except DriveIntegrationError:
            return False

    def get_root_folder_id(self) -> str:
        root_id = self._runtime_root_folder_id or os.getenv("GOOGLE_DRIVE_ROOT_FOLDER_ID", "").strip()
        if not root_id:
            raise DriveIntegrationError(
                "Falta configurar la carpeta raíz de Google Drive en el servidor."
            )
        return root_id

    async def exchange_authorization_code(
        self,
        *,
        code: str,
        client_id: str,
        client_secret: str,
        redirect_uri: str,
    ) -> tuple[str, str]:
        client = self._ensure_http()
        try:
            resp = await client.post(
                OAUTH_TOKEN_URL,
                data={
                    "code": code,
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "redirect_uri": redirect_uri,
                    "grant_type": "authorization_code",
                },
            )
        except httpx.HTTPError as exc:
            raise DriveIntegrationError(
                f"Error de red al intercambiar código OAuth de Google: {exc}"
            ) from exc
        if resp.status_code != 200:
            raise DriveIntegrationError(
                f"Google OAuth rechazó la autorización ({resp.status_code}): {resp.text[:300]}"
            )
        data = resp.json()
        access_token = str(data.get("access_token") or "").strip()
        refresh_token = str(data.get("refresh_token") or "").strip()
        if not access_token or not refresh_token:
            raise DriveIntegrationError(
                "Google no devolvió refresh_token. Revoca el acceso previo de la app en tu cuenta Google e inténtalo de nuevo."
            )
        return access_token, refresh_token

    async def fetch_access_token_for_creds(
        self, creds: DriveOAuthCredentials
    ) -> str:
        client = self._ensure_http()
        try:
            resp = await client.post(
                OAUTH_TOKEN_URL,
                data={
                    "client_id": creds.client_id,
                    "client_secret": creds.client_secret,
                    "refresh_token": creds.refresh_token,
                    "grant_type": "refresh_token",
                },
            )
        except httpx.HTTPError as exc:
            raise DriveIntegrationError(
                f"Error de red al validar token de Google Drive: {exc}"
            ) from exc
        if resp.status_code != 200:
            raise DriveIntegrationError(
                f"Credenciales de Google Drive inválidas o revocadas ({resp.status_code})."
            )
        token = str(resp.json().get("access_token") or "").strip()
        if not token:
            raise DriveIntegrationError("Google OAuth no devolvió access_token.")
        return token

    async def get_account_email(self, access_token: str) -> str | None:
        client = self._ensure_http()
        try:
            resp = await client.get(
                f"{DRIVE_API_BASE}/about",
                params={"fields": "user(emailAddress)"},
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if resp.status_code == 200:
                return resp.json().get("user", {}).get("emailAddress")
        except httpx.HTTPError:
            pass
        return None

    async def verify_or_create_root_folder(
        self,
        access_token: str,
        *,
        root_folder_id: str | None,
        root_folder_name: str,
    ) -> tuple[str, str]:
        client = self._ensure_http()
        headers = {"Authorization": f"Bearer {access_token}"}
        if root_folder_id and root_folder_id.strip():
            fid = root_folder_id.strip()
            resp = await client.get(
                f"{DRIVE_API_BASE}/files/{quote(fid, safe='')}",
                params={"fields": "id,name,mimeType,trashed", "supportsAllDrives": "true"},
                headers=headers,
            )
            if resp.status_code != 200:
                raise DriveIntegrationError(
                    f"No se encontró la carpeta raíz '{fid}' en Google Drive ({resp.status_code})."
                )
            info = resp.json()
            if info.get("trashed"):
                raise DriveIntegrationError("La carpeta raíz indicada está en la papelera.")
            if info.get("mimeType") != "application/vnd.google-apps.folder":
                raise DriveIntegrationError("El ID indicado no corresponde a una carpeta de Google Drive.")
            return str(info["id"]), str(info.get("name") or root_folder_name)

        fname = root_folder_name.strip() or "IIP_2027_Soportes"
        escaped = _escape_drive_query(fname)
        q = (
            f"name = '{escaped}' and "
            "mimeType = 'application/vnd.google-apps.folder' and "
            "'root' in parents and trashed = false"
        )
        listed = await client.get(
            f"{DRIVE_API_BASE}/files",
            params={"q": q, "fields": "files(id,name)", "spaces": "drive", "pageSize": "5"},
            headers=headers,
        )
        if listed.status_code == 200:
            files = listed.json().get("files") or []
            if files:
                return str(files[0]["id"]), str(files[0].get("name") or fname)

        created = await client.post(
            f"{DRIVE_API_BASE}/files",
            params={"fields": "id,name"},
            headers={**headers, "Content-Type": "application/json; charset=UTF-8"},
            json={"name": fname, "mimeType": "application/vnd.google-apps.folder"},
        )
        if created.status_code not in (200, 201):
            raise DriveIntegrationError(
                f"No se pudo crear la carpeta raíz '{fname}' en Drive ({created.status_code})."
            )
        info = created.json()
        return str(info["id"]), str(info.get("name") or fname)

    async def _get_access_token(self, *, force_refresh: bool = False) -> str:
        now = time.monotonic()
        if (
            not force_refresh
            and self._access_token
            and now < (self._token_expires_at - 120.0)
        ):
            return self._access_token

        async with self._token_lock:
            now = time.monotonic()
            if (
                not force_refresh
                and self._access_token
                and now < (self._token_expires_at - 120.0)
            ):
                return self._access_token

            creds = self._load_credentials()
            client = self._ensure_http()
            try:
                resp = await client.post(
                    OAUTH_TOKEN_URL,
                    data={
                        "client_id": creds.client_id,
                        "client_secret": creds.client_secret,
                        "refresh_token": creds.refresh_token,
                        "grant_type": "refresh_token",
                    },
                )
            except httpx.HTTPError as exc:
                raise DriveIntegrationError(
                    "Error de red al renovar el token de Google Drive."
                ) from exc

            if resp.status_code != 200:
                logger.error(
                    "Google OAuth refresh failed (%s): %s",
                    resp.status_code,
                    resp.text[:300],
                )
                raise DriveIntegrationError(
                    "Las credenciales OAuth2 de Google Drive son inválidas o expiraron."
                )

            payload = resp.json()
            token = payload.get("access_token")
            if not token:
                raise DriveIntegrationError(
                    "Google OAuth no devolvió access_token."
                )
            expires_in = int(payload.get("expires_in") or 3600)
            self._access_token = str(token)
            self._token_expires_at = time.monotonic() + max(180, expires_in)
            return self._access_token

    @staticmethod
    def _extract_error_reason(resp: httpx.Response) -> str:
        try:
            body = resp.json()
            errors = (body.get("error") or {}).get("errors") or []
            if errors and isinstance(errors[0], dict):
                return str(errors[0].get("reason") or "")
        except Exception:
            pass
        return ""

    async def _request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        expected_statuses: tuple[int, ...] = (200,),
        raise_not_found: bool = False,
        use_auth: bool = True,
    ) -> httpx.Response:
        client = self._ensure_http()
        refreshed_once = False
        max_attempts = 3

        for attempt in range(max_attempts):
            req_headers = dict(headers or {})
            if use_auth:
                token = await self._get_access_token(force_refresh=refreshed_once)
                req_headers["Authorization"] = f"Bearer {token}"

            try:
                resp = await client.request(
                    method,
                    url,
                    headers=req_headers,
                    params=params,
                    json=json_body,
                )
            except httpx.HTTPError as exc:
                if attempt < max_attempts - 1:
                    await asyncio.sleep((0.5 * (2**attempt)) + random.uniform(0.05, 0.25))
                    continue
                raise DriveIntegrationError(
                    f"Error de red comunicando con Google Drive: {exc}"
                ) from exc

            if resp.status_code == 401 and use_auth and not refreshed_once:
                refreshed_once = True
                continue

            if resp.status_code in expected_statuses:
                return resp

            if resp.status_code == 404 and raise_not_found:
                raise DriveNotFoundError()

            reason = self._extract_error_reason(resp)
            if resp.status_code == 403 and reason in (
                "sharingRateLimitExceeded",
                "storageQuotaExceeded",
            ):
                raise DriveQuotaError()

            transient = resp.status_code in (429, 500, 502, 503, 504) or (
                resp.status_code == 403
                and reason in ("rateLimitExceeded", "userRateLimitExceeded")
            )
            if transient and attempt < max_attempts - 1:
                await asyncio.sleep((0.6 * (2**attempt)) + random.uniform(0.05, 0.3))
                continue

            if resp.status_code == 429 or (
                resp.status_code == 403
                and reason in ("rateLimitExceeded", "userRateLimitExceeded")
            ):
                raise DriveQuotaError()

            logger.error(
                "Google Drive API error %s %s -> %s: %s",
                method,
                url,
                resp.status_code,
                resp.text[:400],
            )
            raise DriveIntegrationError(
                f"Error al operar con Google Drive (HTTP {resp.status_code})."
            )

        raise DriveIntegrationError("Se agotaron los reintentos con Google Drive.")

    async def find_or_create_folder(self, parent_id: str, name: str) -> str:
        escaped_name = _escape_drive_query(name)
        escaped_parent = _escape_drive_query(parent_id)
        query = (
            f"name = '{escaped_name}' and "
            f"'{escaped_parent}' in parents and "
            "mimeType = 'application/vnd.google-apps.folder' and "
            "trashed = false"
        )
        resp = await self._request(
            "GET",
            f"{DRIVE_API_BASE}/files",
            params={
                "q": query,
                "fields": "files(id, name)",
                "spaces": "drive",
                "pageSize": 5,
            },
        )
        files = resp.json().get("files") or []
        if files:
            return str(files[0]["id"])

        created = await self._request(
            "POST",
            f"{DRIVE_API_BASE}/files",
            params={"fields": "id"},
            json_body={
                "name": name,
                "mimeType": "application/vnd.google-apps.folder",
                "parents": [parent_id],
            },
            raise_not_found=True,
        )
        folder_id = created.json().get("id")
        if not folder_id:
            raise DriveIntegrationError("Google Drive no devolvió el ID de la carpeta.")
        return str(folder_id)

    async def generate_file_id(self) -> str:
        resp = await self._request(
            "GET",
            f"{DRIVE_API_BASE}/files/generateIds",
            params={"count": 1, "space": "drive"},
        )
        ids = resp.json().get("ids") or []
        if not ids:
            raise DriveIntegrationError(
                "Google Drive no devolvió un identificador pre-generado."
            )
        return str(ids[0])

    async def init_resumable_upload(
        self,
        *,
        file_id: str,
        name: str,
        parent_id: str,
        mime_type: str,
        size: int,
        origin: str,
    ) -> str:
        resp = await self._request(
            "POST",
            DRIVE_UPLOAD_URL,
            headers={
                "Origin": origin,
                "X-Upload-Content-Type": mime_type,
                "X-Upload-Content-Length": str(size),
            },
            json_body={
                "id": file_id,
                "name": name,
                "parents": [parent_id],
            },
            expected_statuses=(200, 201),
            raise_not_found=True,
        )
        location = resp.headers.get("Location") or resp.headers.get("location")
        if not location:
            raise DriveIntegrationError(
                "Google Drive no devolvió la URL de sesión resumible."
            )
        return location

    async def cancel_resumable_upload(self, session_uri: str) -> None:
        if not session_uri:
            return
        try:
            await self._request(
                "DELETE",
                session_uri,
                expected_statuses=(200, 204, 404, 410, 499),
                use_auth=False,
            )
        except DriveIntegrationError as exc:
            logger.warning("No se pudo cancelar sesión resumible en Drive: %s", exc)

    async def get_file_metadata(self, file_id: str) -> dict[str, Any] | None:
        try:
            resp = await self._request(
                "GET",
                f"{DRIVE_API_BASE}/files/{quote(file_id, safe='')}",
                params={
                    "fields": "id,name,size,mimeType,sha256Checksum,parents,trashed,webViewLink,webContentLink"
                },
                raise_not_found=True,
            )
            return resp.json()
        except DriveNotFoundError:
            return None

    async def delete_file(self, file_id: str) -> None:
        if not file_id:
            return
        await self._request(
            "DELETE",
            f"{DRIVE_API_BASE}/files/{quote(file_id, safe='')}",
            expected_statuses=(200, 204, 404),
        )

    async def grant_anyone_reader(self, file_id: str) -> str:
        resp = await self._request(
            "POST",
            f"{DRIVE_API_BASE}/files/{quote(file_id, safe='')}/permissions",
            params={"fields": "id"},
            json_body={
                "type": "anyone",
                "role": "reader",
                "allowFileDiscovery": False,
            },
            expected_statuses=(200, 201),
            raise_not_found=True,
        )
        perm_id = resp.json().get("id")
        if not perm_id:
            raise DriveIntegrationError(
                "Google Drive no devolvió el identificador del permiso."
            )
        return str(perm_id)

    async def revoke_anyone_reader(self, file_id: str, permission_id: str) -> None:
        encoded_id = quote(file_id, safe="")
        try:
            await self._request(
                "DELETE",
                f"{DRIVE_API_BASE}/files/{encoded_id}/permissions/{quote(permission_id, safe='')}",
                expected_statuses=(200, 204),
                raise_not_found=True,
            )
            return
        except DriveNotFoundError:
            # Puede haber expirado ese permission_id o haberse borrado el archivo;
            # verificamos permisos residuales `type == "anyone"` antes de dar por cerrado.
            pass

        try:
            listed = await self._request(
                "GET",
                f"{DRIVE_API_BASE}/files/{encoded_id}/permissions",
                params={"fields": "permissions(id,type)"},
                raise_not_found=True,
            )
        except DriveNotFoundError:
            return

        for perm in listed.json().get("permissions") or []:
            if perm.get("type") == "anyone" and perm.get("id"):
                await self._request(
                    "DELETE",
                    f"{DRIVE_API_BASE}/files/{encoded_id}/permissions/{quote(str(perm['id']), safe='')}",
                    expected_statuses=(200, 204, 404),
                )


drive_client = GoogleDriveClient()
