"""Assign one entity editor to each form indicator.

Revision ID: d28f4a6c1e90
Revises: a1b2c3d4e5f6
Create Date: 2026-12-29 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "d28f4a6c1e90"
down_revision: Union[str, Sequence[str], None] = "a1b2c3d4e5f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """UPDATE links.user_actor_links
           SET resource_role_id = (SELECT id FROM reference.resource_roles WHERE code = 'owner')
           WHERE resource_role_id IS NULL
             AND user_id IN (SELECT user_id FROM links.user_form_assignments)"""
    )
    op.add_column(
        "answers",
        sa.Column("updated_by_user_id", sa.Uuid(), nullable=True),
        schema="submissions",
    )
    op.create_foreign_key(
        "fk_answers_updated_by_user_id",
        "answers",
        "users",
        ["updated_by_user_id"],
        ["id"],
        source_schema="submissions",
        referent_schema="auth",
        ondelete="SET NULL",
    )
    op.create_table(
        "assignment_indicator_responsibilities",
        sa.Column("assignment_id", sa.Uuid(), nullable=False),
        sa.Column("indicator_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("assigned_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["assignment_id"], ["links.user_form_assignments.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["indicator_id"], ["forms.sections.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["auth.users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["assigned_by_user_id"], ["auth.users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("assignment_id", "indicator_id"),
        schema="links",
    )
    op.create_index(
        "ix_assignment_indicator_responsibilities_user_id",
        "assignment_indicator_responsibilities",
        ["user_id"],
        schema="links",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_assignment_indicator_responsibilities_user_id",
        table_name="assignment_indicator_responsibilities",
        schema="links",
    )
    op.drop_table("assignment_indicator_responsibilities", schema="links")
    op.drop_constraint(
        "fk_answers_updated_by_user_id",
        "answers",
        schema="submissions",
        type_="foreignkey",
    )
    op.drop_column("answers", "updated_by_user_id", schema="submissions")
