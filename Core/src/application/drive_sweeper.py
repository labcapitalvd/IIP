"""Revocación por conteo de referencias y limpieza periódica (sweeper) de permisos y subidas Drive."""

from __future__ import annotations

import asyncio
import os
from collections import defaultdict
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import and_, exists, func, or_, select, text

from shared.db import UnitOfWork
from shared.infrastructure import async_engine
from shared.models import DriveAccessGrant, DriveUploadSession, RefreshSession, User
from shared.utils import decrypt, getLogger

from infrastructure.google_drive import GoogleDriveClient, drive_client

logger = getLogger(__name__)


def _sweeper_interval_seconds() -> int:
    raw = os.getenv("DRIVE_SWEEPER_INTERVAL_SECONDS", "").strip()
    if raw.isdigit() and int(raw) > 0:
        return int(raw)
    return 60


async def _revoke_for_drive_file(
    *,
    drive_file_id: str,
    grant_ids: list[UUID],
    drive: GoogleDriveClient,
) -> int:
    """
    Revoca los grants indicados para un `drive_file_id` bajo lock transaccional.
    Solo revoca el permiso `anyone` en Google Drive cuando el conteo restante
    de grants vigentes llega a cero.
    """
    if not grant_ids:
        return 0

    now = datetime.now(timezone.utc)
    async with UnitOfWork() as uow:
        session = uow.session
        assert session is not None
        is_pg = bool(session.bind and session.bind.dialect.name == "postgresql")
        if is_pg:
            await session.execute(
                text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
                {"k": f"drive_perm:{drive_file_id}"},
            )

        targets = (
            await session.execute(
                select(DriveAccessGrant).where(
                    DriveAccessGrant.id.in_(grant_ids),
                    DriveAccessGrant.drive_file_id == drive_file_id,
                    DriveAccessGrant.revoked_at.is_(None),
                )
            )
        ).scalars().all()
        if not targets:
            return 0

        permission_id = targets[0].drive_permission_id
        for grant in targets:
            grant.revoked_at = now
        await session.flush()

        remaining = await session.scalar(
            select(func.count(DriveAccessGrant.id)).where(
                DriveAccessGrant.drive_file_id == drive_file_id,
                DriveAccessGrant.revoked_at.is_(None),
                DriveAccessGrant.expires_at > now,
                DriveAccessGrant.user_id.is_not(None),
                exists().where(
                    User.id == DriveAccessGrant.user_id,
                    User.is_active.is_(True),
                ),
                exists().where(
                    RefreshSession.session_id == DriveAccessGrant.session_id,
                    RefreshSession.is_active.is_(True),
                    RefreshSession.expires_at > now,
                ),
            )
        )

        if (remaining or 0) == 0:
            # Si Drive falla de forma transitoria, la excepción hace rollback en UoW
            # para que el siguiente ciclo del sweeper vuelva a intentar la revocación.
            await drive.revoke_anyone_reader(drive_file_id, permission_id)

        return len(targets)


async def _revoke_grouped_grants(
    rows: list[tuple[UUID, str]],
    drive: GoogleDriveClient,
) -> int:
    grouped: dict[str, list[UUID]] = defaultdict(list)
    for grant_id, drive_file_id in rows:
        grouped[drive_file_id].append(grant_id)

    total = 0
    for drive_file_id, gids in grouped.items():
        try:
            total += await _revoke_for_drive_file(
                drive_file_id=drive_file_id,
                grant_ids=gids,
                drive=drive,
            )
        except Exception as exc:
            logger.warning(
                "Error revocando permiso Drive para file=%s: %s",
                drive_file_id,
                exc,
            )
    return total


async def revoke_grants_for_session(
    session_id: UUID,
    drive: GoogleDriveClient | None = None,
) -> int:
    active_drive = drive or drive_client
    async with UnitOfWork() as uow:
        session = uow.session
        assert session is not None
        rows = (
            await session.execute(
                select(DriveAccessGrant.id, DriveAccessGrant.drive_file_id).where(
                    DriveAccessGrant.session_id == session_id,
                    DriveAccessGrant.revoked_at.is_(None),
                )
            )
        ).all()
    return await _revoke_grouped_grants(list(rows), active_drive)


async def revoke_grants_for_user(
    user_id: UUID,
    drive: GoogleDriveClient | None = None,
) -> int:
    active_drive = drive or drive_client
    async with UnitOfWork() as uow:
        session = uow.session
        assert session is not None
        rows = (
            await session.execute(
                select(DriveAccessGrant.id, DriveAccessGrant.drive_file_id).where(
                    DriveAccessGrant.user_id == user_id,
                    DriveAccessGrant.revoked_at.is_(None),
                )
            )
        ).all()
    return await _revoke_grouped_grants(list(rows), active_drive)


async def sweep_expired_grants_and_uploads(
    drive: GoogleDriveClient | None = None,
) -> dict[str, int]:
    """
    Revoca grants vencidos o cuya familia de sesión/usuario dejó de estar activa,
    y limpia sesiones de subida directa expiradas sin completar.
    """
    active_drive = drive or drive_client
    now = datetime.now(timezone.utc)

    async with UnitOfWork() as uow:
        session = uow.session
        assert session is not None
        stale_grants = (
            await session.execute(
                select(DriveAccessGrant.id, DriveAccessGrant.drive_file_id).where(
                    DriveAccessGrant.revoked_at.is_(None),
                    or_(
                        DriveAccessGrant.expires_at <= now,
                        DriveAccessGrant.user_id.is_(None),
                        ~exists().where(
                            User.id == DriveAccessGrant.user_id,
                            User.is_active.is_(True),
                        ),
                        ~exists().where(
                            and_(
                                RefreshSession.session_id == DriveAccessGrant.session_id,
                                RefreshSession.is_active.is_(True),
                                RefreshSession.expires_at > now,
                            )
                        ),
                    ),
                )
            )
        ).all()

        expired_uploads = (
            await session.execute(
                select(DriveUploadSession).where(
                    DriveUploadSession.completed_at.is_(None),
                    DriveUploadSession.cancelled_at.is_(None),
                    DriveUploadSession.expires_at <= now,
                )
            )
        ).scalars().all()
        upload_payloads = [
            (u.id, u.drive_file_id, u.drive_session_uri_enc)
            for u in expired_uploads
        ]

    revoked_count = await _revoke_grouped_grants(list(stale_grants), active_drive)

    cleaned_uploads = 0
    for upload_id, drive_file_id, uri_enc in upload_payloads:
        try:
            try:
                uri = decrypt(uri_enc)
            except Exception:
                uri = ""
            if uri:
                await active_drive.cancel_resumable_upload(uri)
            await active_drive.delete_file(drive_file_id)

            async with UnitOfWork() as uow:
                session = uow.session
                assert session is not None
                row = await session.scalar(
                    select(DriveUploadSession).where(
                        DriveUploadSession.id == upload_id,
                        DriveUploadSession.completed_at.is_(None),
                        DriveUploadSession.cancelled_at.is_(None),
                    )
                )
                if row is not None:
                    row.cancelled_at = now
                    cleaned_uploads += 1
        except Exception as exc:
            logger.warning(
                "Error limpiando upload expirado %s (%s): %s",
                upload_id,
                drive_file_id,
                exc,
            )

    return {"revoked_grants": revoked_count, "cleaned_uploads": cleaned_uploads}


async def run_drive_sweeper_loop() -> None:
    """Loop periódico en segundo plano protegido por advisory lock de PostgreSQL."""
    interval = _sweeper_interval_seconds()
    logger.info("Drive sweeper iniciado (intervalo=%ss).", interval)
    while True:
        try:
            await asyncio.sleep(interval)
            async with async_engine.connect() as conn:
                acquired = await conn.scalar(
                    text("SELECT pg_try_advisory_lock(hashtext('iip_drive_sweeper'))")
                )
                if not acquired:
                    continue
                try:
                    stats = await sweep_expired_grants_and_uploads()
                    if stats["revoked_grants"] or stats["cleaned_uploads"]:
                        logger.info("Drive sweeper stats: %s", stats)
                finally:
                    await conn.execute(
                        text("SELECT pg_advisory_unlock(hashtext('iip_drive_sweeper'))")
                    )
        except asyncio.CancelledError:
            logger.info("Drive sweeper detenido.")
            raise
        except Exception as exc:
            logger.error("Error en ciclo de Drive sweeper: %s", exc, exc_info=True)
