"""Gestión administrativa de credenciales OAuth2 de Google Drive cifradas en BD."""

from __future__ import annotations

import secrets
import time
from urllib.parse import urlencode
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, select

from shared.db import UnitOfWork
from shared.models import (
    DriveConfig,
    DriveFolder,
)
from shared.utils import decrypt, encrypt, getLogger

from application._access import is_admin
from infrastructure.google_drive import (
    DriveOAuthCredentials,
    drive_client,
)
from schemas.files import (
    RequestDriveAllowedOrigins,
    RequestDriveManualConfig,
    RequestDriveOAuthCallback,
    RequestDriveOAuthStart,
    ResponseDriveConfigStatus,
    ResponseDriveOAuthStart,
    ResponseDriveTest,
)

logger = getLogger(__name__)

GOOGLE_OAUTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file"
_OAUTH_STATE_TTL_SECONDS = 600
_PENDING_OAUTH: dict[str, tuple[float, dict]] = {}


def _mask_client_id(cid: str | None) -> str | None:
    raw = (cid or "").strip()
    if len(raw) <= 12:
        return "***" if raw else None
    return f"{raw[:8]}…{raw[-12:]}"


async def _require_admin(session, user_id: UUID) -> None:
    if not await is_admin(session, user_id):
        raise HTTPException(status_code=403, detail="Solo administradores pueden configurar Google Drive.")


def _prune_pending_oauth() -> None:
    now = time.monotonic()
    expired = [k for k, (exp, _) in _PENDING_OAUTH.items() if exp <= now]
    for k in expired:
        _PENDING_OAUTH.pop(k, None)
    if len(_PENDING_OAUTH) > 100:
        oldest = sorted(_PENDING_OAUTH.items(), key=lambda item: item[1][0])[: len(_PENDING_OAUTH) - 100]
        for k, _ in oldest:
            _PENDING_OAUTH.pop(k, None)


class DriveAdminAppService:
    """Flujo OAuth2 y almacenamiento cifrado con Fernet de Google Drive en BD."""

    async def get_status(self, user_id: UUID) -> ResponseDriveConfigStatus:
        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_admin(session, user_id)

            row = await session.scalar(
                select(DriveConfig).order_by(DriveConfig.updated_at.desc())
            )
            if row is not None:
                try:
                    cid = decrypt(row.client_id_enc)
                except Exception:
                    cid = ""
                return ResponseDriveConfigStatus(
                    configured=True,
                    source="database",
                    connected_email=row.connected_email,
                    root_folder_id=row.root_folder_id,
                    root_folder_name=row.root_folder_name,
                    allowed_origins=row.allowed_origins,
                    client_id_masked=_mask_client_id(cid),
                    updated_at=row.updated_at,
                )

            if drive_client.is_configured():
                creds = drive_client._load_credentials()
                source = "secret" if drive_client._secret_path() else "env"
                return ResponseDriveConfigStatus(
                    configured=True,
                    source=source,  # type: ignore[arg-type]
                    connected_email=None,
                    root_folder_id=drive_client.get_root_folder_id(),
                    root_folder_name=None,
                    client_id_masked=_mask_client_id(creds.client_id),
                    updated_at=None,
                )

            return ResponseDriveConfigStatus(configured=False)

    async def start_oauth(
        self, user_id: UUID, payload: RequestDriveOAuthStart
    ) -> ResponseDriveOAuthStart:
        async with UnitOfWork() as uow:
            assert uow.session is not None
            await _require_admin(uow.session, user_id)

        _prune_pending_oauth()
        state = secrets.token_urlsafe(24)
        _PENDING_OAUTH[state] = (
            time.monotonic() + _OAUTH_STATE_TTL_SECONDS,
            {
                "user_id": str(user_id),
                "client_id": payload.client_id.strip(),
                "client_secret": payload.client_secret.strip(),
                "redirect_uri": payload.redirect_uri.strip(),
                "root_folder_name": payload.root_folder_name.strip() or "IIP_2027_Soportes",
                "root_folder_id": (payload.root_folder_id or "").strip() or None,
                "allowed_origins": (payload.allowed_origins or "").strip() or None,
            },
        )
        params = urlencode(
            {
                "client_id": payload.client_id.strip(),
                "redirect_uri": payload.redirect_uri.strip(),
                "response_type": "code",
                "scope": DRIVE_FILE_SCOPE,
                "access_type": "offline",
                "prompt": "consent",
                "include_granted_scopes": "true",
                "state": state,
            }
        )
        return ResponseDriveOAuthStart(auth_url=f"{GOOGLE_OAUTH_AUTH_URL}?{params}")

    async def complete_oauth(
        self, user_id: UUID, payload: RequestDriveOAuthCallback
    ) -> ResponseDriveConfigStatus:
        async with UnitOfWork() as uow:
            assert uow.session is not None
            await _require_admin(uow.session, user_id)

        _prune_pending_oauth()
        entry = _PENDING_OAUTH.pop(payload.state, None)
        if entry is None:
            raise HTTPException(
                status_code=400,
                detail="La sesión de autorización OAuth expiró o no es válida. Intenta conectar de nuevo.",
            )
        exp, data = entry
        if exp <= time.monotonic() or data["user_id"] != str(user_id):
            raise HTTPException(
                status_code=400,
                detail="La sesión de autorización OAuth no corresponde al usuario o expiró.",
            )

        access_token, refresh_token = await drive_client.exchange_authorization_code(
            code=payload.code.strip(),
            client_id=data["client_id"],
            client_secret=data["client_secret"],
            redirect_uri=data["redirect_uri"],
        )
        return await self._persist_drive_config(
            user_id=user_id,
            client_id=data["client_id"],
            client_secret=data["client_secret"],
            refresh_token=refresh_token,
            access_token=access_token,
            root_folder_id=data["root_folder_id"],
            root_folder_name=data["root_folder_name"],
            allowed_origins=data.get("allowed_origins"),
        )

    async def save_manual_config(
        self, user_id: UUID, payload: RequestDriveManualConfig
    ) -> ResponseDriveConfigStatus:
        async with UnitOfWork() as uow:
            assert uow.session is not None
            await _require_admin(uow.session, user_id)

        creds = DriveOAuthCredentials(
            client_id=payload.client_id.strip(),
            client_secret=payload.client_secret.strip(),
            refresh_token=payload.refresh_token.strip(),
        )
        access_token = await drive_client.fetch_access_token_for_creds(creds)
        return await self._persist_drive_config(
            user_id=user_id,
            client_id=creds.client_id,
            client_secret=creds.client_secret,
            refresh_token=creds.refresh_token,
            access_token=access_token,
            root_folder_id=(payload.root_folder_id or "").strip() or None,
            root_folder_name=payload.root_folder_name.strip() or "IIP_2027_Soportes",
            allowed_origins=(payload.allowed_origins or "").strip() or None,
        )

    async def _persist_drive_config(
        self,
        *,
        user_id: UUID,
        client_id: str,
        client_secret: str,
        refresh_token: str,
        access_token: str,
        root_folder_id: str | None,
        root_folder_name: str,
        allowed_origins: str | None = None,
    ) -> ResponseDriveConfigStatus:
        email = await drive_client.get_account_email(access_token)
        resolved_id, resolved_name = await drive_client.verify_or_create_root_folder(
            access_token,
            root_folder_id=root_folder_id,
            root_folder_name=root_folder_name,
        )

        clean_origins = ", ".join(
            dict.fromkeys(
                o.strip().rstrip("/")
                for o in (allowed_origins or "").split(",")
                if o.strip() and o.strip() != "*"
            )
        ) or None

        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            prev = await session.scalar(
                select(DriveConfig).order_by(DriveConfig.updated_at.desc())
            )
            prev_root = prev.root_folder_id if prev else None
            if clean_origins is None and prev and prev.allowed_origins:
                clean_origins = prev.allowed_origins
            await session.execute(delete(DriveConfig))
            if prev_root != resolved_id:
                await session.execute(delete(DriveFolder))

            row = DriveConfig(
                client_id_enc=encrypt(client_id),
                client_secret_enc=encrypt(client_secret),
                refresh_token_enc=encrypt(refresh_token),
                root_folder_id=resolved_id,
                root_folder_name=resolved_name,
                connected_email=email,
                allowed_origins=clean_origins,
                configured_by_user_id=user_id,
            )
            session.add(row)
            await session.flush()
            updated_at = row.updated_at

        drive_client.set_runtime_config(
            DriveOAuthCredentials(client_id, client_secret, refresh_token),
            resolved_id,
            clean_origins,
        )
        logger.info(
            "Google Drive configurado en BD (cuenta=%s, root_folder_id=%s)",
            email or "desconocida",
            resolved_id,
        )
        return ResponseDriveConfigStatus(
            configured=True,
            source="database",
            connected_email=email,
            root_folder_id=resolved_id,
            root_folder_name=resolved_name,
            allowed_origins=clean_origins,
            client_id_masked=_mask_client_id(client_id),
            updated_at=updated_at,
        )

    async def update_allowed_origins(
        self, user_id: UUID, payload: RequestDriveAllowedOrigins
    ) -> ResponseDriveConfigStatus:
        clean_origins = ", ".join(
            dict.fromkeys(
                o.strip().rstrip("/")
                for o in (payload.allowed_origins or "").split(",")
                if o.strip() and o.strip() != "*"
            )
        ) or None

        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_admin(session, user_id)
            row = await session.scalar(
                select(DriveConfig).order_by(DriveConfig.updated_at.desc())
            )
            if row is None:
                raise HTTPException(
                    status_code=400,
                    detail="Primero conecta una cuenta de Google Drive antes de guardar orígenes.",
                )
            row.allowed_origins = clean_origins
            await session.flush()

        drive_client.set_runtime_allowed_origins(clean_origins)
        return await self.get_status(user_id)

    async def test_connection(self, user_id: UUID) -> ResponseDriveTest:
        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_admin(session, user_id)
            row = await session.scalar(
                select(DriveConfig).order_by(DriveConfig.updated_at.desc())
            )

        creds = drive_client._load_credentials()
        root_id = drive_client.get_root_folder_id()
        token = await drive_client.fetch_access_token_for_creds(creds)
        email = await drive_client.get_account_email(token)
        resolved_id, resolved_name = await drive_client.verify_or_create_root_folder(
            token,
            root_folder_id=root_id,
            root_folder_name=(row.root_folder_name if row else "IIP_2027_Soportes"),
        )
        return ResponseDriveTest(
            ok=True,
            connected_email=email,
            root_folder_id=resolved_id,
            root_folder_name=resolved_name,
        )

    async def disconnect(self, user_id: UUID) -> None:
        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_admin(session, user_id)
            await session.execute(delete(DriveConfig))
            await session.execute(delete(DriveFolder))
        drive_client.clear_runtime_config()
