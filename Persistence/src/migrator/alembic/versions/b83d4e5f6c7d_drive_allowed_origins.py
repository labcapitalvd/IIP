"""agrega allowed_origins a files.drive_config

Revision ID: b83d4e5f6c7d
Revises: a72c3d4e5f6b
Create Date: 2026-12-02 19:18:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "b83d4e5f6c7d"
down_revision: Union[str, Sequence[str], None] = "a72c3d4e5f6b"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "drive_config",
        sa.Column("allowed_origins", sa.Text(), nullable=True),
        schema="files",
    )


def downgrade() -> None:
    op.drop_column("drive_config", "allowed_origins", schema="files")
