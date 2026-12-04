from datetime import datetime, timezone
from decimal import Decimal
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import Index, UniqueConstraint, text
from sqlalchemy.orm import Mapped, relationship

from shared.db import (
    Base,
    column_datetime,
    column_decimal,
    column_enum,
    column_fk,
    column_long_text,
    column_short_text,
    column_updated_at,
    column_uuid,
)

from shared.enums import VisibilityScope

from .targets import DriveTargetTable, TargetTable


if TYPE_CHECKING:
    from .actors import Actor
    from .auth import User
    from .forms import Field


class FileType(Base):
    """
    Used to represent the different file types supported by the platform.
    """

    __tablename__ = TargetTable.FILE_TYPES.table
    __table_args__ = {"schema": TargetTable.FILE_TYPES.schema}

    code: Mapped[str] = column_short_text(length=50, unique=True)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    mime_type: Mapped[str] = column_short_text(length=255)
    extension: Mapped[str] = column_short_text(length=255)
    category: Mapped[str] = column_short_text(length=255)
    max_size: Mapped[Decimal] = column_decimal(precision=15, scale=0)

    files: Mapped[list["File"]] = relationship("File", back_populates="type")


class File(Base):
    """
    Low-level immutable storage record representing physical bytes on disk/S3.
    """

    __tablename__ = TargetTable.FILES.table
    __table_args__ = {"schema": TargetTable.FILES.schema}

    file_type_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FILE_TYPES.fq_name}.id", ondelete="CASCADE"
    )
    uploaded_by_user_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="SET NULL", nullable=True
    )

    filename: Mapped[str] = column_short_text(length=255)
    filepath: Mapped[str] = column_long_text()
    filehash: Mapped[str | None] = column_short_text(
        length=64, unique=False, index=True, nullable=True
    )
    filesize: Mapped[Decimal] = column_decimal(precision=15, scale=0)
    storage_provider: Mapped[str] = column_short_text(
        length=32, default="google_drive", server_default="local"
    )
    drive_file_id: Mapped[str | None] = column_short_text(
        length=128, unique=True, nullable=True
    )
    drive_folder_id: Mapped[str | None] = column_short_text(length=128, nullable=True)
    drive_web_view_link: Mapped[str | None] = column_long_text(nullable=True)
    drive_web_content_link: Mapped[str | None] = column_long_text(nullable=True)
    actor_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.ACTORS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    field_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.FIELDS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    updated_at: Mapped[datetime] = column_updated_at()

    type: Mapped["FileType"] = relationship("FileType", back_populates="files")
    uploader: Mapped["User | None"] = relationship("User")
    actor: Mapped["Actor | None"] = relationship("Actor")
    field: Mapped["Field | None"] = relationship("Field")
    attachments: Mapped[list["Attachment"]] = relationship(
        "Attachment", back_populates="file", cascade="all, delete-orphan"
    )


class Attachment(Base):
    """
    Contextual attachment linking physical files to application entities.
    """

    __tablename__ = TargetTable.ATTACHMENTS.table
    __table_args__ = (
        Index("idx_attachment_entity", "entity_type", "entity_id"),
        {"schema": TargetTable.ATTACHMENTS.schema},
    )

    file_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FILES.fq_name}.id", ondelete="CASCADE"
    )

    # WHERE 2: Add ondelete="SET NULL" to these foreign keys
    user_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", nullable=True, ondelete="CASCADE"
    )
    actor_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.ACTORS.fq_name}.id", nullable=True, ondelete="SET NULL"
    )

    entity_type: Mapped[str | None] = column_short_text(length=50, nullable=True)
    entity_id: Mapped[UUID | None] = column_uuid(nullable=True)
    visibility: Mapped["VisibilityScope"] = column_enum(
        VisibilityScope,
        default=VisibilityScope.PRIVATE,
        name="visibility_scope",
    )
    updated_at: Mapped[datetime] = column_updated_at()

    file: Mapped["File"] = relationship("File", back_populates="attachments")
    user: Mapped["User | None"] = relationship("User", back_populates="attachments")
    actor: Mapped["Actor | None"] = relationship("Actor", back_populates="attachments")


class DriveFolder(Base):
    """Caché persistente de carpetas creadas en Google Drive siguiendo la jerarquía HU-04."""

    __tablename__ = DriveTargetTable.DRIVE_FOLDERS.table
    __table_args__ = (
        UniqueConstraint(
            "parent_drive_id", "segment_name", name="uq_drive_folders_parent_segment"
        ),
        {"schema": DriveTargetTable.DRIVE_FOLDERS.schema},
    )

    parent_drive_id: Mapped[str] = column_short_text(length=128)
    segment_name: Mapped[str] = column_short_text(length=255)
    full_path: Mapped[str] = column_long_text(unique=True)
    drive_folder_id: Mapped[str] = column_short_text(length=128, unique=True)
    updated_at: Mapped[datetime] = column_updated_at()


class DriveUploadSession(Base):
    """Sesión resumible pendiente hacia Google Drive iniciada por el backend."""

    __tablename__ = DriveTargetTable.DRIVE_UPLOAD_SESSIONS.table
    __table_args__ = (
        Index(
            "idx_drive_upload_sessions_user_pending",
            "user_id",
            "completed_at",
            "cancelled_at",
        ),
        Index(
            "idx_drive_upload_sessions_pending_exp",
            "expires_at",
            postgresql_where=text("completed_at IS NULL AND cancelled_at IS NULL"),
        ),
        {"schema": DriveTargetTable.DRIVE_UPLOAD_SESSIONS.schema},
    )

    user_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    actor_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.ACTORS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    field_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.FIELDS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    file_type_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FILE_TYPES.fq_name}.id", ondelete="CASCADE"
    )

    original_filename: Mapped[str] = column_short_text(length=255)
    drive_filename: Mapped[str] = column_short_text(length=255)
    expected_size: Mapped[Decimal] = column_decimal(precision=15, scale=0)
    expected_mime: Mapped[str] = column_short_text(length=255)
    filehash: Mapped[str | None] = column_short_text(length=64, nullable=True)
    drive_file_id: Mapped[str] = column_short_text(length=128, unique=True)
    drive_folder_id: Mapped[str] = column_short_text(length=128)
    drive_folder_path: Mapped[str] = column_long_text()
    drive_session_uri_enc: Mapped[str] = column_long_text()

    expires_at: Mapped[datetime] = column_datetime(server_default=None)
    completed_at: Mapped[datetime | None] = column_datetime(
        nullable=True, server_default=None
    )
    cancelled_at: Mapped[datetime | None] = column_datetime(
        nullable=True, server_default=None
    )
    updated_at: Mapped[datetime] = column_updated_at()


class DriveAccessGrant(Base):
    """Permiso temporal de lectura (`anyone:reader`) asociado a una sesión activa."""

    __tablename__ = DriveTargetTable.DRIVE_ACCESS_GRANTS.table
    __table_args__ = (
        Index("idx_drive_access_grants_drive_file_revoked", "drive_file_id", "revoked_at"),
        Index("idx_drive_access_grants_session_revoked", "session_id", "revoked_at"),
        Index("idx_drive_access_grants_user_revoked", "user_id", "revoked_at"),
        Index(
            "idx_drive_access_grants_active_exp",
            "expires_at",
            postgresql_where=text("revoked_at IS NULL"),
        ),
        Index(
            "uq_drive_access_grants_file_session_active",
            "file_id",
            "session_id",
            unique=True,
            postgresql_where=text("revoked_at IS NULL AND file_id IS NOT NULL"),
        ),
        {"schema": DriveTargetTable.DRIVE_ACCESS_GRANTS.schema},
    )

    file_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.FILES.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    drive_file_id: Mapped[str] = column_short_text(length=128)
    user_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    session_id: Mapped[UUID] = column_uuid()
    drive_permission_id: Mapped[str] = column_short_text(length=128)

    granted_at: Mapped[datetime] = column_datetime(
        default=lambda: datetime.now(timezone.utc)
    )
    expires_at: Mapped[datetime] = column_datetime(server_default=None)
    revoked_at: Mapped[datetime | None] = column_datetime(
        nullable=True, server_default=None
    )


class DriveConfig(Base):
    """Configuración cifrada (Fernet) de la cuenta Google Drive activa para soportes."""

    __tablename__ = DriveTargetTable.DRIVE_CONFIG.table
    __table_args__ = {"schema": DriveTargetTable.DRIVE_CONFIG.schema}

    client_id_enc: Mapped[str] = column_long_text()
    client_secret_enc: Mapped[str] = column_long_text()
    refresh_token_enc: Mapped[str] = column_long_text()
    root_folder_id: Mapped[str] = column_short_text(length=128)
    root_folder_name: Mapped[str] = column_short_text(
        length=255, default="IIP_2027_Soportes"
    )
    connected_email: Mapped[str | None] = column_short_text(
        length=255, nullable=True
    )
    allowed_origins: Mapped[str | None] = column_long_text(nullable=True)
    configured_by_user_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    updated_at: Mapped[datetime] = column_updated_at()
