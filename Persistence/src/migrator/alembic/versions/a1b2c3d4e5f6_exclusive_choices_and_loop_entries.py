"""is_exclusive en forms.field_choices y min/max_entries en forms.card_templates (HU-34 / HU-33)

Revision ID: a1b2c3d4e5f6
Revises: f27b8c9d0e1f
Create Date: 2026-12-14 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a1b2c3d4e5f6"
down_revision: Union[str, Sequence[str], None] = "f27b8c9d0e1f"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "field_choices",
        sa.Column("is_exclusive", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema="forms",
    )
    op.add_column("card_templates", sa.Column("min_entries", sa.Integer(), nullable=True), schema="forms")
    op.add_column("card_templates", sa.Column("max_entries", sa.Integer(), nullable=True), schema="forms")


def downgrade() -> None:
    op.drop_column("card_templates", "max_entries", schema="forms")
    op.drop_column("card_templates", "min_entries", schema="forms")
    op.drop_column("field_choices", "is_exclusive", schema="forms")
