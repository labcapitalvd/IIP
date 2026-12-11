"""agrega dependency_mode a forms.fields

Revision ID: f27b8c9d0e1f
Revises: e16a7b8c9d0e
Create Date: 2026-12-11 10:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "f27b8c9d0e1f"
down_revision: Union[str, Sequence[str], None] = "e16a7b8c9d0e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "fields",
        sa.Column(
            "dependency_mode",
            sa.String(length=10),
            nullable=False,
            server_default="AND",
        ),
        schema="forms",
    )


def downgrade() -> None:
    op.drop_column("fields", "dependency_mode", schema="forms")
