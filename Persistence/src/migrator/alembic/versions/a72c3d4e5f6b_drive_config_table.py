"""tabla files.drive_config para credenciales OAuth cifradas en BD

Revision ID: a72c3d4e5f6b
Revises: f51a9b2c7e1a
Create Date: 2026-12-02 19:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a72c3d4e5f6b"
down_revision: Union[str, Sequence[str], None] = "f51a9b2c7e1a"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "drive_config",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("client_id_enc", sa.Text(), nullable=False),
        sa.Column("client_secret_enc", sa.Text(), nullable=False),
        sa.Column("refresh_token_enc", sa.Text(), nullable=False),
        sa.Column("root_folder_id", sa.String(length=128), nullable=False),
        sa.Column("root_folder_name", sa.String(length=255), nullable=False),
        sa.Column("connected_email", sa.String(length=255), nullable=True),
        sa.Column("configured_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["configured_by_user_id"], ["auth.users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        schema="files",
    )


def downgrade() -> None:
    op.drop_table("drive_config", schema="files")
