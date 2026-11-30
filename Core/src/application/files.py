import hashlib
import os
from decimal import Decimal
from pathlib import Path
from uuid import UUID

from fastapi import UploadFile
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from shared.db import UnitOfWork
from shared.models import (
    AnswerFile,
    Field,
    FieldRule,
    File,
    FileType,
    Submission,
    UserActorLink,
)

from domain.services.errors import FileAccessError, FileNotFoundError_, FileUploadError
from schemas.files import ResponseUploadedFile
from ._access import is_admin

FILES_DIR = os.getenv("FILES_DIR", "/api/uploads")


class FileAppService:
    """Carga y descarga de soportes (archivos) asociados a campos `file` del formulario."""

    async def upload(self, user_id: UUID, field_id: UUID, upload: UploadFile) -> ResponseUploadedFile:
        original = (upload.filename or "").strip()
        ext = os.path.splitext(original)[1].lower()
        if not original or not ext:
            raise FileUploadError("El archivo debe tener nombre y extensión.")

        async with UnitOfWork() as uow:
            session = uow.session
            field = await session.scalar(
                select(Field).options(selectinload(Field.field_type)).where(Field.id == field_id)
            )
            if field is None or field.field_type.code != "file":
                raise FileUploadError("El campo indicado no admite archivos.")

            rules = {
                r.rule.code: r.rule_value
                for r in await _field_rules(session, field.id)
            }
            codes = [c for c in rules.get("file_types", "").split(",") if c]
            file_types = (
                (await session.execute(select(FileType).where(FileType.code.in_(codes)))).scalars().all()
                if codes
                else []
            )
            file_type = next((t for t in file_types if t.extension.lower() == ext), None)
            if file_type is None:
                allowed = ", ".join(sorted({t.extension for t in file_types})) or "ninguno"
                raise FileUploadError(f"Tipo de archivo no permitido. Formatos aceptados: {allowed}.")

            limit = int(file_type.max_size)
            field_max = rules.get("max_file_size")
            if field_max and field_max.isdigit():
                limit = min(limit, int(field_max))

            data = await upload.read(limit + 1)
            if len(data) > limit:
                raise FileUploadError(f"El archivo supera el tamaño máximo de {limit // (1024 * 1024) or 1} MB.")
            if not data:
                raise FileUploadError("El archivo está vacío.")

            digest = hashlib.sha256(data).hexdigest()
            existing = await session.scalar(select(File).where(File.filehash == digest))
            if existing is not None:
                return _response(existing, file_type)

            stored = f"{digest}{ext}"
            directory = Path(FILES_DIR)
            directory.mkdir(parents=True, exist_ok=True)
            (directory / stored).write_bytes(data)

            row = File(
                file_type_id=file_type.id,
                uploaded_by_user_id=user_id,
                filename=_safe_name(original),
                filepath=stored,
                filehash=digest,
                filesize=Decimal(len(data)),
            )
            session.add(row)
            await session.flush()
            return _response(row, file_type)

    async def open(self, user_id: UUID, file_id: UUID) -> tuple[Path, str, str]:
        """Devuelve (ruta, nombre original, mime) si el usuario puede ver el archivo."""
        async with UnitOfWork() as uow:
            session = uow.session
            row = await session.scalar(select(File).where(File.id == file_id))
            if row is None:
                raise FileNotFoundError_()
            if row.uploaded_by_user_id != user_id and not await is_admin(session, user_id):
                actor_id = await session.scalar(
                    select(UserActorLink.actor_id)
                    .where(UserActorLink.user_id == user_id)
                    .order_by(UserActorLink.updated_at.desc())
                )
                linked = (
                    await session.scalar(
                        select(AnswerFile.id)
                        .join(Submission, Submission.id == AnswerFile.submission_id)
                        .where(AnswerFile.value_id == file_id, Submission.actor_id == actor_id)
                        .limit(1)
                    )
                    if actor_id
                    else None
                )
                if linked is None:
                    raise FileAccessError()
            file_type = await session.scalar(select(FileType).where(FileType.id == row.file_type_id))
            path = (Path(FILES_DIR) / row.filepath).resolve()
            if not str(path).startswith(str(Path(FILES_DIR).resolve())) or not path.is_file():
                raise FileNotFoundError_()
            return path, row.filename, file_type.mime_type


async def _field_rules(session, field_id: UUID) -> list[FieldRule]:
    return list(
        (
            await session.execute(
                select(FieldRule).options(selectinload(FieldRule.rule)).where(FieldRule.field_id == field_id)
            )
        ).scalars()
    )


def _safe_name(name: str) -> str:
    base = os.path.basename(name).replace("\x00", "")
    stem, ext = os.path.splitext(base)
    return f"{stem[: 64 - len(ext)]}{ext}"


def _response(row: File, file_type: FileType) -> ResponseUploadedFile:
    return ResponseUploadedFile(
        id=row.id, filename=row.filename, size=int(row.filesize), mime_type=file_type.mime_type
    )
