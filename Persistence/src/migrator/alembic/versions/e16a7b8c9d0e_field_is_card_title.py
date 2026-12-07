"""agrega is_card_title a forms.fields

Revision ID: e16a7b8c9d0e
Revises: d05f6a7b8c9d
Create Date: 2026-12-07 11:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "e16a7b8c9d0e"
down_revision: Union[str, Sequence[str], None] = "d05f6a7b8c9d"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "fields",
        sa.Column(
            "is_card_title",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        schema="forms",
    )


def downgrade() -> None:
    op.drop_column("fields", "is_card_title", schema="forms")
