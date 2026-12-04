"""Servicio de aplicación para carga directa a Google Drive y acceso temporal."""

from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import exists, func, select, text
from sqlalchemy.orm import selectinload

from shared.db import UnitOfWork
from shared.enums import SubmissionStatusesEnum
from shared.models import (
    Actor,
    AnswerFile,
    CardTemplate,
    DriveAccessGrant,
    DriveUploadSession,
    Field,
    FieldGroup,
    FieldRule,
    File,
    FileType,
    Question,
    RefreshSession,
    RuleType,
    Submission,
    SubmissionStatusType,
    User,
    UserActorLink,
)
from shared.utils import decrypt, encrypt, getLogger

from domain.services.drive_hierarchy import (
    ensure_folder_hierarchy,
    invalidate_folder_cache,
    make_drive_filename,
    resolve_hu04_segments,
)
from domain.services.errors import (
    DriveNotFoundError,
    FileAccessError,
    FileAuthSessionError,
    FileNotFoundError_,
    FileUploadError,
    SubmissionActorMissingError,
    SubmissionAlreadySubmittedError,
    UploadSessionExpiredError,
)
from infrastructure.google_drive import (
    GoogleDriveClient,
    drive_client,
    get_drive_allowed_origins,
)
from schemas.files import (
    ResponseFileAccess,
    ResponseInitDriveUpload,
    ResponseUploadedFile,
    RequestInitDriveUpload,
)
from ._access import is_admin

logger = getLogger(__name__)

FILES_DIR = os.getenv("FILES_DIR", "/api/uploads")
_EXT_ALIASES = {".jpeg": ".jpg"}


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if raw.isdigit() and int(raw) > 0:
        return int(raw)
    return default


def _normalize_ext(filename: str) -> str:
    ext = os.path.splitext(filename)[1].lower()
    return _EXT_ALIASES.get(ext, ext)


def _safe_name(name: str, max_len: int = 255) -> str:
    base = os.path.basename(name).replace("\x00", "").strip()
    stem, ext = os.path.splitext(base)
    keep = max(1, max_len - len(ext))
    return f"{stem[:keep]}{ext}"


def _response(row: File, file_type: FileType) -> ResponseUploadedFile:
    return ResponseUploadedFile(
        id=row.id,
        filename=row.filename,
        size=int(row.filesize),
        mime_type=file_type.mime_type,
        filehash=row.filehash,
    )


async def _field_rules(session, field_id: UUID) -> list[FieldRule]:
    return list(
        (
            await session.execute(
                select(FieldRule)
                .options(selectinload(FieldRule.rule))
                .where(FieldRule.field_id == field_id)
            )
        ).scalars()
    )


async def _require_active_session(
    session, user_id: UUID, session_id: UUID | None
) -> None:
    if session_id is None:
        raise FileAuthSessionError()

    now = datetime.now(timezone.utc)
    user_active = await session.scalar(
        select(User.is_active).where(User.id == user_id)
    )
    if not user_active:
        raise FileAuthSessionError()

    has_session = await session.scalar(
        select(
            exists().where(
                RefreshSession.session_id == session_id,
                RefreshSession.user_id == user_id,
                RefreshSession.is_active.is_(True),
                RefreshSession.expires_at > now,
            )
        )
    )
    if not has_session:
        raise FileAuthSessionError()


async def _latest_user_actor(session, user_id: UUID) -> Actor | None:
    link = await session.scalar(
        select(UserActorLink)
        .options(selectinload(UserActorLink.actor))
        .where(UserActorLink.user_id == user_id)
        .order_by(UserActorLink.updated_at.desc())
        .limit(1)
    )
    return link.actor if link else None


class FileAppService:
    """Carga directa de soportes a Google Drive y gestión de enlaces temporales."""

    def __init__(self, drive: GoogleDriveClient | None = None) -> None:
        self._drive = drive or drive_client

    @staticmethod
    def _validate_origin(origin: str | None) -> str:
        norm = (origin or "").strip().rstrip("/")
        allowed = get_drive_allowed_origins()
        if not norm or norm not in allowed:
            raise FileUploadError("Origen no permitido para carga directa a Drive.")
        return norm

    async def init_drive_upload(
        self,
        *,
        user_id: UUID,
        session_id: UUID | None,
        origin: str | None,
        payload: RequestInitDriveUpload,
    ) -> ResponseInitDriveUpload:
        validated_origin = self._validate_origin(origin)
        original = payload.filename.strip()
        ext = _normalize_ext(original)
        if not original or not ext:
            raise FileUploadError("El archivo debe tener nombre y extensión.")

        chunk_size = _env_int("DRIVE_UPLOAD_CHUNK_SIZE_BYTES", 4 * 1024 * 1024)
        session_ttl_min = _env_int("DRIVE_UPLOAD_SESSION_TTL_MINUTES", 60)
        max_pending = _env_int("DRIVE_MAX_PENDING_UPLOADS_PER_USER", 5)

        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_active_session(session, user_id, session_id)

            field = await session.scalar(
                select(Field)
                .options(selectinload(Field.field_type))
                .where(Field.id == payload.field_id)
            )
            if field is None or field.field_type.code != "file":
                raise FileUploadError("El campo indicado no admite archivos.")

            admin_user = await is_admin(session, user_id)
            actor = await _latest_user_actor(session, user_id)
            if actor is None and not admin_user:
                raise SubmissionActorMissingError()

            rules = {
                r.rule.code: r.rule_value
                for r in await _field_rules(session, field.id)
            }
            codes = [c.strip() for c in rules.get("file_types", "").split(",") if c.strip()]
            file_types = (
                (
                    await session.execute(
                        select(FileType).where(FileType.code.in_(codes))
                    )
                )
                .scalars()
                .all()
                if codes
                else []
            )
            file_type = next(
                (t for t in file_types if _normalize_ext(f"x{t.extension}") == ext),
                None,
            )
            if file_type is None:
                allowed = ", ".join(sorted({t.extension for t in file_types})) or "ninguno"
                raise FileUploadError(
                    f"Tipo de archivo no permitido. Formatos aceptados: {allowed}."
                )

            field_max = rules.get("max_file_size")
            limit = int(field_max) if field_max and field_max.isdigit() else int(file_type.max_size)

            if payload.size <= 0:
                raise FileUploadError("El archivo está vacío.")
            if payload.size > limit:
                raise FileUploadError(
                    f"El archivo supera el tamaño máximo de {limit // (1024 * 1024) or 1} MB."
                )

            norm_hash = payload.filehash.lower() if payload.filehash else None
            if norm_hash and payload.existing_file_ids:
                dup_id = await session.scalar(
                    select(File.id)
                    .where(
                        File.id.in_(payload.existing_file_ids),
                        File.filehash == norm_hash,
                    )
                    .limit(1)
                )
                if dup_id is not None:
                    raise FileUploadError(
                        "Este archivo ya fue adjuntado en este campo (contenido duplicado)."
                    )

            segments, form_id = await resolve_hu04_segments(
                session, actor, field.id, loop_name=payload.loop_name
            )

            if actor is not None:
                existing_statuses = (
                    await session.execute(
                        select(SubmissionStatusType.code)
                        .select_from(Submission)
                        .join(
                            SubmissionStatusType,
                            SubmissionStatusType.id == Submission.status_id,
                        )
                        .where(
                            Submission.actor_id == actor.id,
                            Submission.form_id == form_id,
                        )
                    )
                ).scalars().all()
                if any(
                    st != SubmissionStatusesEnum.DRAFT.code for st in existing_statuses
                ):
                    raise SubmissionAlreadySubmittedError()

            now = datetime.now(timezone.utc)
            pending_count = await session.scalar(
                select(func.count(DriveUploadSession.id)).where(
                    DriveUploadSession.user_id == user_id,
                    DriveUploadSession.completed_at.is_(None),
                    DriveUploadSession.cancelled_at.is_(None),
                    DriveUploadSession.expires_at > now,
                )
            )
            if (pending_count or 0) >= max_pending:
                raise FileUploadError(
                    "Tienes demasiadas cargas de soportes en curso; espera o cancela alguna antes de iniciar otra."
                )

            root_folder_id = self._drive.get_root_folder_id()
            folder_id, full_path = await ensure_folder_hierarchy(
                session, self._drive, root_folder_id, segments
            )
            drive_file_id = await self._drive.generate_file_id()
            drive_filename = make_drive_filename(original)
            expected_mime = (payload.mime_type or file_type.mime_type).strip()

            try:
                upload_url = await self._drive.init_resumable_upload(
                    file_id=drive_file_id,
                    name=drive_filename,
                    parent_id=folder_id,
                    mime_type=expected_mime,
                    size=payload.size,
                    origin=validated_origin,
                )
            except DriveNotFoundError:
                await invalidate_folder_cache(session, full_path)
                folder_id, full_path = await ensure_folder_hierarchy(
                    session, self._drive, root_folder_id, segments
                )
                upload_url = await self._drive.init_resumable_upload(
                    file_id=drive_file_id,
                    name=drive_filename,
                    parent_id=folder_id,
                    mime_type=expected_mime,
                    size=payload.size,
                    origin=validated_origin,
                )

            expires_at = now + timedelta(minutes=session_ttl_min)
            row = DriveUploadSession(
                user_id=user_id,
                actor_id=actor.id if actor else None,
                field_id=field.id,
                file_type_id=file_type.id,
                original_filename=_safe_name(original, max_len=255),
                drive_filename=drive_filename,
                expected_size=Decimal(payload.size),
                expected_mime=expected_mime[:255],
                filehash=norm_hash,
                drive_file_id=drive_file_id,
                drive_folder_id=folder_id,
                drive_folder_path=full_path,
                drive_session_uri_enc=encrypt(upload_url),
                expires_at=expires_at,
            )
            session.add(row)
            await session.flush()

            return ResponseInitDriveUpload(
                upload_id=row.id,
                upload_url=upload_url,
                chunk_size=chunk_size,
                expires_at=expires_at,
            )

    async def complete_drive_upload(
        self,
        *,
        user_id: UUID,
        session_id: UUID | None,
        upload_id: UUID,
        replace_file_id: UUID | None = None,
    ) -> ResponseUploadedFile:
        now = datetime.now(timezone.utc)
        created_drive_file_id: str | None = None
        invalid_reason: str | None = None
        session_uri_to_cancel: str | None = None
        old_drive_ids_to_delete: list[str] = []

        try:
            async with UnitOfWork() as uow:
                session = uow.session
                assert session is not None
                await _require_active_session(session, user_id, session_id)

                upload_session = await session.scalar(
                    select(DriveUploadSession)
                    .where(
                        DriveUploadSession.id == upload_id,
                        DriveUploadSession.user_id == user_id,
                    )
                    .with_for_update()
                )
                if upload_session is None:
                    raise FileNotFoundError_()

                if (
                    upload_session.completed_at is not None
                    or upload_session.cancelled_at is not None
                    or upload_session.expires_at <= now
                ):
                    raise UploadSessionExpiredError()

                meta = await self._drive.get_file_metadata(upload_session.drive_file_id)
                parents = (meta or {}).get("parents") or []
                actual_size = int((meta or {}).get("size") or 0)
                expected_size = int(upload_session.expected_size)

                if (
                    meta is None
                    or bool(meta.get("trashed"))
                    or upload_session.drive_folder_id not in parents
                    or actual_size <= 0
                    or actual_size != expected_size
                ):
                    # Commitimos la cancelación antes de lanzar 422 para que no se revierta.
                    upload_session.cancelled_at = now
                    created_drive_file_id = upload_session.drive_file_id
                    try:
                        session_uri_to_cancel = decrypt(
                            upload_session.drive_session_uri_enc
                        )
                    except Exception:
                        session_uri_to_cancel = None
                    invalid_reason = (
                        "El archivo no terminó de almacenarse correctamente en Google Drive."
                    )
                else:
                    file_type = await session.scalar(
                        select(FileType).where(
                            FileType.id == upload_session.file_type_id
                        )
                    )
                    if file_type is None:
                        raise FileUploadError("Tipo de archivo inválido.")

                    created_drive_file_id = upload_session.drive_file_id
                    view_link = (
                        meta.get("webViewLink")
                        or f"https://drive.google.com/file/d/{upload_session.drive_file_id}/view"
                    )
                    content_link = (
                        meta.get("webContentLink")
                        or f"https://drive.google.com/uc?id={upload_session.drive_file_id}&export=download"
                    )

                    file_row = File(
                        file_type_id=upload_session.file_type_id,
                        uploaded_by_user_id=user_id,
                        actor_id=upload_session.actor_id,
                        field_id=upload_session.field_id,
                        filename=upload_session.original_filename,
                        filepath=f"{upload_session.drive_folder_path}/{upload_session.drive_filename}",
                        filehash=upload_session.filehash or meta.get("sha256Checksum"),
                        filesize=Decimal(actual_size),
                        storage_provider="google_drive",
                        drive_file_id=upload_session.drive_file_id,
                        drive_folder_id=upload_session.drive_folder_id,
                        drive_web_view_link=view_link,
                        drive_web_content_link=content_link,
                    )
                    session.add(file_row)
                    upload_session.completed_at = now
                    await session.flush()

                    old_drive_ids_to_delete = await self._cleanup_replaced_files(
                        session=session,
                        now=now,
                        new_file_id=file_row.id,
                        user_id=user_id,
                        actor_id=upload_session.actor_id,
                        field_id=upload_session.field_id,
                        replace_file_id=replace_file_id,
                    )
                    response_payload = _response(file_row, file_type)
        except (FileNotFoundError_, UploadSessionExpiredError, FileAuthSessionError, FileUploadError):
            raise
        except Exception:
            if created_drive_file_id:
                try:
                    await self._drive.delete_file(created_drive_file_id)
                except Exception as cleanup_exc:
                    logger.warning(
                        "No se pudo limpiar archivo Drive tras fallo en BD (%s): %s",
                        created_drive_file_id,
                        cleanup_exc,
                    )
            raise

        if invalid_reason is not None:
            if session_uri_to_cancel:
                await self._drive.cancel_resumable_upload(session_uri_to_cancel)
            if created_drive_file_id:
                try:
                    await self._drive.delete_file(created_drive_file_id)
                except Exception as cleanup_exc:
                    logger.warning(
                        "No se pudo borrar archivo inválido en Drive (%s): %s",
                        created_drive_file_id,
                        cleanup_exc,
                    )
            raise FileUploadError(invalid_reason)

        for old_drive_id in old_drive_ids_to_delete:
            try:
                await self._drive.delete_file(old_drive_id)
            except Exception as exc:
                logger.warning(
                    "No se pudo eliminar archivo previo reemplazado en Drive (%s): %s",
                    old_drive_id,
                    exc,
                )

        return response_payload

    @staticmethod
    async def _cleanup_replaced_files(
        *,
        session,
        now: datetime,
        new_file_id: UUID,
        user_id: UUID,
        actor_id: UUID | None,
        field_id: UUID | None,
        replace_file_id: UUID | None,
    ) -> list[str]:
        """
        Elimina en BD (y retorna sus `drive_file_id` para borrar en Drive tras el commit)
        los soportes previos de borrador que quedan sobrescritos por `new_file_id`.
        """
        if field_id is None:
            return []

        is_loop = await session.scalar(
            select(Question.is_loop)
            .join(CardTemplate, CardTemplate.question_id == Question.id)
            .join(FieldGroup, FieldGroup.card_template_id == CardTemplate.id)
            .join(Field, Field.field_group_id == FieldGroup.id)
            .where(Field.id == field_id)
        )

        candidates: list[File] = []
        if replace_file_id is not None and replace_file_id != new_file_id:
            prev = await session.scalar(
                select(File).where(
                    File.id == replace_file_id,
                    File.field_id == field_id,
                    (File.actor_id == actor_id)
                    if actor_id is not None
                    else (File.uploaded_by_user_id == user_id),
                )
            )
            if prev is not None:
                candidates.append(prev)
        elif is_loop is False:
            raw_max_files = await session.scalar(
                select(FieldRule.rule_value)
                .join(RuleType, RuleType.id == FieldRule.rule_type_id)
                .where(
                    FieldRule.field_id == field_id,
                    RuleType.code == "max_files",
                )
            )
            max_files = (
                int(raw_max_files)
                if raw_max_files and str(raw_max_files).isdigit() and int(raw_max_files) >= 1
                else 1
            )
            if max_files == 1:
                prior_rows = (
                    await session.execute(
                        select(File).where(
                            File.id != new_file_id,
                            File.field_id == field_id,
                            (File.actor_id == actor_id)
                            if actor_id is not None
                            else (File.uploaded_by_user_id == user_id),
                        )
                    )
                ).scalars().all()
                candidates.extend(prior_rows)

        deleted_drive_ids: list[str] = []
        for old_file in candidates:
            in_submitted = await session.scalar(
                select(AnswerFile.id)
                .join(Submission, Submission.id == AnswerFile.submission_id)
                .join(
                    SubmissionStatusType,
                    SubmissionStatusType.id == Submission.status_id,
                )
                .where(
                    AnswerFile.value_id == old_file.id,
                    SubmissionStatusType.code != SubmissionStatusesEnum.DRAFT.code,
                )
                .limit(1)
            )
            if in_submitted is not None:
                continue

            active_grants = (
                await session.execute(
                    select(DriveAccessGrant).where(
                        DriveAccessGrant.file_id == old_file.id,
                        DriveAccessGrant.revoked_at.is_(None),
                    )
                )
            ).scalars().all()
            for g in active_grants:
                g.revoked_at = now

            if old_file.storage_provider == "google_drive" and old_file.drive_file_id:
                deleted_drive_ids.append(old_file.drive_file_id)
            await session.delete(old_file)

        return deleted_drive_ids

    async def cancel_drive_upload(
        self,
        *,
        user_id: UUID,
        session_id: UUID | None,
        upload_id: UUID,
    ) -> None:
        now = datetime.now(timezone.utc)
        drive_file_id: str | None = None
        session_uri: str | None = None

        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_active_session(session, user_id, session_id)

            upload_session = await session.scalar(
                select(DriveUploadSession)
                .where(
                    DriveUploadSession.id == upload_id,
                    DriveUploadSession.user_id == user_id,
                )
                .with_for_update()
            )
            if upload_session is None:
                raise FileNotFoundError_()

            if upload_session.completed_at is not None:
                return

            if upload_session.cancelled_at is None:
                upload_session.cancelled_at = now
                drive_file_id = upload_session.drive_file_id
                try:
                    session_uri = decrypt(upload_session.drive_session_uri_enc)
                except Exception:
                    session_uri = None

        if session_uri:
            await self._drive.cancel_resumable_upload(session_uri)
        if drive_file_id:
            try:
                await self._drive.delete_file(drive_file_id)
            except Exception as exc:
                logger.warning("Error borrando archivo cancelado en Drive: %s", exc)

    async def request_file_access(
        self,
        *,
        user_id: UUID,
        session_id: UUID | None,
        file_id: UUID,
    ) -> ResponseFileAccess:
        ttl_minutes = _env_int("DRIVE_GRANT_TTL_MINUTES", 30)
        now = datetime.now(timezone.utc)
        expires_at = now + timedelta(minutes=ttl_minutes)

        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            await _require_active_session(session, user_id, session_id)
            assert session_id is not None

            row = await session.scalar(
                select(File).where(File.id == file_id).with_for_update()
            )
            if row is None:
                raise FileNotFoundError_()

            await self._authorize_file_access(session, user_id, row)

            file_type = await session.scalar(
                select(FileType).where(FileType.id == row.file_type_id)
            )
            mime_type = file_type.mime_type if file_type else "application/octet-stream"

            if row.storage_provider != "google_drive" or not row.drive_file_id:
                local_url = f"/api/core/public/files/{row.id}"
                return ResponseFileAccess(
                    storage_provider="local",
                    view_url=local_url,
                    download_url=local_url,
                    filename=row.filename,
                    mime_type=mime_type,
                    size=int(row.filesize),
                    expires_at=None,
                )

            if session.bind and session.bind.dialect.name == "postgresql":
                await session.execute(
                    text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
                    {"k": f"drive_perm:{row.drive_file_id}"},
                )

            existing_for_session = await session.scalar(
                select(DriveAccessGrant).where(
                    DriveAccessGrant.file_id == row.id,
                    DriveAccessGrant.session_id == session_id,
                    DriveAccessGrant.revoked_at.is_(None),
                )
            )
            if existing_for_session is not None:
                existing_for_session.user_id = user_id
                existing_for_session.granted_at = now
                existing_for_session.expires_at = expires_at
            else:
                other_active = await session.scalar(
                    select(DriveAccessGrant)
                    .where(
                        DriveAccessGrant.drive_file_id == row.drive_file_id,
                        DriveAccessGrant.revoked_at.is_(None),
                        DriveAccessGrant.expires_at > now,
                    )
                    .limit(1)
                )
                if other_active is not None:
                    perm_id = other_active.drive_permission_id
                else:
                    perm_id = await self._drive.grant_anyone_reader(row.drive_file_id)

                session.add(
                    DriveAccessGrant(
                        file_id=row.id,
                        drive_file_id=row.drive_file_id,
                        user_id=user_id,
                        session_id=session_id,
                        drive_permission_id=perm_id,
                        granted_at=now,
                        expires_at=expires_at,
                    )
                )

            view_url = (
                row.drive_web_view_link
                or f"https://drive.google.com/file/d/{row.drive_file_id}/view"
            )
            download_url = (
                row.drive_web_content_link
                or f"https://drive.google.com/uc?id={row.drive_file_id}&export=download"
            )
            return ResponseFileAccess(
                storage_provider="google_drive",
                view_url=view_url,
                download_url=download_url,
                filename=row.filename,
                mime_type=mime_type,
                size=int(row.filesize),
                expires_at=expires_at,
            )

    @staticmethod
    async def _authorize_file_access(session, user_id: UUID, row: File) -> None:
        if row.uploaded_by_user_id == user_id or await is_admin(session, user_id):
            return

        actor = await _latest_user_actor(session, user_id)
        if actor is not None:
            if row.actor_id is not None:
                if row.actor_id == actor.id:
                    return
                raise FileAccessError()

            # Respaldo solo para registros legados sin actor_id asignado.
            linked = await session.scalar(
                select(AnswerFile.id)
                .join(Submission, Submission.id == AnswerFile.submission_id)
                .where(
                    AnswerFile.value_id == row.id,
                    Submission.actor_id == actor.id,
                )
                .limit(1)
            )
            if linked is not None:
                return

        raise FileAccessError()

    async def open(self, user_id: UUID, file_id: UUID) -> tuple[Path, str, str]:
        """Descarga legada en disco local; archivos de Google Drive deben usar `/files/{id}/access`."""
        async with UnitOfWork() as uow:
            session = uow.session
            assert session is not None
            row = await session.scalar(select(File).where(File.id == file_id))
            if row is None:
                raise FileNotFoundError_()
            await self._authorize_file_access(session, user_id, row)

            if row.storage_provider != "local":
                raise HTTPException(
                    status_code=410,
                    detail="Este soporte reside en Google Drive; usa POST /public/files/{file_id}/access.",
                )

            file_type = await session.scalar(
                select(FileType).where(FileType.id == row.file_type_id)
            )
            path = (Path(FILES_DIR) / row.filepath).resolve()
            if not str(path).startswith(str(Path(FILES_DIR).resolve())) or not path.is_file():
                raise FileNotFoundError_()
            return path, row.filename, file_type.mime_type if file_type else "application/octet-stream"
