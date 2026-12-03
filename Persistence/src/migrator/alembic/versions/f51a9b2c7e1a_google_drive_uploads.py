"""google drive direct uploads, session_id y permisos temporales

Revision ID: f51a9b2c7e1a
Revises: e40f8a1b6d09
Create Date: 2026-12-02 15:15:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "f51a9b2c7e1a"
down_revision: Union[str, Sequence[str], None] = "e40f8a1b6d09"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. auth.refresh_sessions: agregar session_id estable entre rotaciones reauth
    op.add_column(
        "refresh_sessions",
        sa.Column("session_id", sa.Uuid(), nullable=True),
        schema="auth",
    )
    op.execute(
        "UPDATE auth.refresh_sessions SET session_id = jti WHERE session_id IS NULL"
    )
    op.alter_column(
        "refresh_sessions",
        "session_id",
        existing_type=sa.Uuid(),
        nullable=False,
        schema="auth",
    )
    op.create_index(
        "ix_auth_refresh_sessions_session_id",
        "refresh_sessions",
        ["session_id"],
        unique=False,
        schema="auth",
    )
    op.create_index(
        "idx_refresh_sessions_sid_active_exp",
        "refresh_sessions",
        ["session_id", "is_active", "expires_at"],
        unique=False,
        schema="auth",
    )

    # 2. files.files: quitar unique de filehash, ampliar longitud y agregar metadatos de Drive
    op.drop_index(
        "ix_files_files_filehash",
        table_name="files",
        schema="files",
        if_exists=True,
    )
    op.alter_column(
        "files",
        "filehash",
        existing_type=sa.String(length=64),
        nullable=True,
        schema="files",
    )
    op.create_index(
        "ix_files_files_filehash",
        "files",
        ["filehash"],
        unique=False,
        schema="files",
    )
    op.alter_column(
        "files",
        "filename",
        existing_type=sa.String(length=64),
        type_=sa.String(length=255),
        existing_nullable=False,
        schema="files",
    )
    op.alter_column(
        "files",
        "filepath",
        existing_type=sa.String(length=255),
        type_=sa.Text(),
        existing_nullable=False,
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column(
            "storage_provider",
            sa.String(length=32),
            server_default="local",
            nullable=False,
        ),
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column("drive_file_id", sa.String(length=128), nullable=True),
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column("drive_folder_id", sa.String(length=128), nullable=True),
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column("drive_web_view_link", sa.Text(), nullable=True),
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column("drive_web_content_link", sa.Text(), nullable=True),
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        schema="files",
    )
    op.add_column(
        "files",
        sa.Column("field_id", sa.Uuid(), nullable=True),
        schema="files",
    )
    op.create_unique_constraint(
        "uq_files_files_drive_file_id", "files", ["drive_file_id"], schema="files"
    )
    op.create_foreign_key(
        "fk_files_files_actor_id",
        "files",
        "actors",
        ["actor_id"],
        ["id"],
        source_schema="files",
        referent_schema="actors",
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "fk_files_files_field_id",
        "files",
        "fields",
        ["field_id"],
        ["id"],
        source_schema="files",
        referent_schema="forms",
        ondelete="SET NULL",
    )

    # 3. files.drive_folders
    op.create_table(
        "drive_folders",
        sa.Column("parent_drive_id", sa.String(length=128), nullable=False),
        sa.Column("segment_name", sa.String(length=255), nullable=False),
        sa.Column("full_path", sa.Text(), nullable=False),
        sa.Column("drive_folder_id", sa.String(length=128), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("full_path", name="uq_drive_folders_full_path"),
        sa.UniqueConstraint("drive_folder_id", name="uq_drive_folders_drive_folder_id"),
        sa.UniqueConstraint(
            "parent_drive_id", "segment_name", name="uq_drive_folders_parent_segment"
        ),
        schema="files",
    )

    # 4. files.drive_upload_sessions
    op.create_table(
        "drive_upload_sessions",
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column("field_id", sa.Uuid(), nullable=True),
        sa.Column("file_type_id", sa.Uuid(), nullable=False),
        sa.Column("original_filename", sa.String(length=255), nullable=False),
        sa.Column("drive_filename", sa.String(length=255), nullable=False),
        sa.Column("expected_size", sa.Numeric(precision=15, scale=0), nullable=False),
        sa.Column("expected_mime", sa.String(length=255), nullable=False),
        sa.Column("drive_file_id", sa.String(length=128), nullable=False),
        sa.Column("drive_folder_id", sa.String(length=128), nullable=False),
        sa.Column("drive_folder_path", sa.Text(), nullable=False),
        sa.Column("drive_session_uri_enc", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["auth.users.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["actor_id"], ["actors.actors.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["field_id"], ["forms.fields.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["file_type_id"], ["reference.file_types.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("drive_file_id", name="uq_drive_upload_sessions_drive_file_id"),
        schema="files",
    )
    op.create_index(
        "idx_drive_upload_sessions_user_pending",
        "drive_upload_sessions",
        ["user_id", "completed_at", "cancelled_at"],
        unique=False,
        schema="files",
    )
    op.create_index(
        "idx_drive_upload_sessions_pending_exp",
        "drive_upload_sessions",
        ["expires_at"],
        unique=False,
        schema="files",
        postgresql_where=sa.text("completed_at IS NULL AND cancelled_at IS NULL"),
    )

    # 5. files.drive_access_grants
    op.create_table(
        "drive_access_grants",
        sa.Column("file_id", sa.Uuid(), nullable=True),
        sa.Column("drive_file_id", sa.String(length=128), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("drive_permission_id", sa.String(length=128), nullable=False),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["file_id"], ["files.files.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["auth.users.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        schema="files",
    )
    op.create_index(
        "idx_drive_access_grants_drive_file_revoked",
        "drive_access_grants",
        ["drive_file_id", "revoked_at"],
        unique=False,
        schema="files",
    )
    op.create_index(
        "idx_drive_access_grants_session_revoked",
        "drive_access_grants",
        ["session_id", "revoked_at"],
        unique=False,
        schema="files",
    )
    op.create_index(
        "idx_drive_access_grants_user_revoked",
        "drive_access_grants",
        ["user_id", "revoked_at"],
        unique=False,
        schema="files",
    )
    op.create_index(
        "idx_drive_access_grants_active_exp",
        "drive_access_grants",
        ["expires_at"],
        unique=False,
        schema="files",
        postgresql_where=sa.text("revoked_at IS NULL"),
    )
    op.create_index(
        "uq_drive_access_grants_file_session_active",
        "drive_access_grants",
        ["file_id", "session_id"],
        unique=True,
        schema="files",
        postgresql_where=sa.text("revoked_at IS NULL AND file_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "uq_drive_access_grants_file_session_active",
        table_name="drive_access_grants",
        schema="files",
    )
    op.drop_index(
        "idx_drive_access_grants_active_exp",
        table_name="drive_access_grants",
        schema="files",
    )
    op.drop_index(
        "idx_drive_access_grants_user_revoked",
        table_name="drive_access_grants",
        schema="files",
    )
    op.drop_index(
        "idx_drive_access_grants_session_revoked",
        table_name="drive_access_grants",
        schema="files",
    )
    op.drop_index(
        "idx_drive_access_grants_drive_file_revoked",
        table_name="drive_access_grants",
        schema="files",
    )
    op.drop_table("drive_access_grants", schema="files")

    op.drop_index(
        "idx_drive_upload_sessions_pending_exp",
        table_name="drive_upload_sessions",
        schema="files",
    )
    op.drop_index(
        "idx_drive_upload_sessions_user_pending",
        table_name="drive_upload_sessions",
        schema="files",
    )
    op.drop_table("drive_upload_sessions", schema="files")

    op.drop_table("drive_folders", schema="files")

    op.drop_constraint(
        "fk_files_files_field_id", "files", schema="files", type_="foreignkey"
    )
    op.drop_constraint(
        "fk_files_files_actor_id", "files", schema="files", type_="foreignkey"
    )
    op.drop_constraint(
        "uq_files_files_drive_file_id", "files", schema="files", type_="unique"
    )
    op.drop_column("files", "field_id", schema="files")
    op.drop_column("files", "actor_id", schema="files")
    op.drop_column("files", "drive_web_content_link", schema="files")
    op.drop_column("files", "drive_web_view_link", schema="files")
    op.drop_column("files", "drive_folder_id", schema="files")
    op.drop_column("files", "drive_file_id", schema="files")
    op.drop_column("files", "storage_provider", schema="files")

    op.alter_column(
        "files",
        "filepath",
        existing_type=sa.Text(),
        type_=sa.String(length=255),
        existing_nullable=False,
        schema="files",
    )
    op.alter_column(
        "files",
        "filename",
        existing_type=sa.String(length=255),
        type_=sa.String(length=64),
        existing_nullable=False,
        schema="files",
    )
    op.drop_index(
        "ix_files_files_filehash",
        table_name="files",
        schema="files",
        if_exists=True,
    )
    op.execute(
        "UPDATE files.files SET filehash = id::text WHERE filehash IS NULL"
    )
    op.alter_column(
        "files",
        "filehash",
        existing_type=sa.String(length=64),
        nullable=False,
        schema="files",
    )
    op.create_index(
        "ix_files_files_filehash",
        "files",
        ["filehash"],
        unique=True,
        schema="files",
    )

    op.drop_index(
        "idx_refresh_sessions_sid_active_exp",
        table_name="refresh_sessions",
        schema="auth",
    )
    op.drop_index(
        "ix_auth_refresh_sessions_session_id",
        table_name="refresh_sessions",
        schema="auth",
    )
    op.drop_column("refresh_sessions", "session_id", schema="auth")
