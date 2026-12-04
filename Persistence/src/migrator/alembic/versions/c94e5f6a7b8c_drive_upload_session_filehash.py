"""agrega filehash a files.drive_upload_sessions

Revision ID: c94e5f6a7b8c
Revises: b83d4e5f6c7d
Create Date: 2026-12-03 16:38:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "c94e5f6a7b8c"
down_revision: Union[str, Sequence[str], None] = "b83d4e5f6c7d"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "drive_upload_sessions",
        sa.Column("filehash", sa.String(length=64), nullable=True),
        schema="files",
    )


def downgrade() -> None:
    op.drop_column("drive_upload_sessions", "filehash", schema="files")
