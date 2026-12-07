"""N loop references, dependency_mode AND/OR y max_choices en multi_choice

Revision ID: d05f6a7b8c9d
Revises: c94e5f6a7b8c
Create Date: 2026-12-07 09:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "d05f6a7b8c9d"
down_revision: Union[str, Sequence[str], None] = "c94e5f6a7b8c"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "question_loop_references",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            nullable=False,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("question_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_question_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("display_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("condition_field_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("condition_choice_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("condition_value", sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(
            ["question_id"], ["forms.questions.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["source_question_id"], ["forms.questions.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["condition_field_id"], ["forms.fields.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["condition_choice_id"], ["forms.field_choices.id"], ondelete="SET NULL"
        ),
        sa.UniqueConstraint(
            "question_id", "source_question_id", name="uq_qlr_question_source"
        ),
        schema="forms",
    )
    op.create_index(
        "idx_qlr_question_id",
        "question_loop_references",
        ["question_id"],
        schema="forms",
    )
    op.create_index(
        "idx_qlr_source_question_id",
        "question_loop_references",
        ["source_question_id"],
        schema="forms",
    )

    # Backfill existing single source_question_id into question_loop_references
    op.execute(
        """
        INSERT INTO forms.question_loop_references (id, question_id, source_question_id, display_order)
        SELECT gen_random_uuid(), id, source_question_id, 0
        FROM forms.questions
        WHERE source_question_id IS NOT NULL
        """
    )

    op.add_column(
        "questions",
        sa.Column(
            "dependency_mode",
            sa.String(length=10),
            nullable=False,
            server_default="AND",
        ),
        schema="forms",
    )

    op.add_column(
        "fields",
        sa.Column("max_choices", sa.Integer(), nullable=True),
        schema="forms",
    )


def downgrade() -> None:
    op.drop_column("fields", "max_choices", schema="forms")
    op.drop_column("questions", "dependency_mode", schema="forms")
    op.drop_index(
        "idx_qlr_source_question_id",
        table_name="question_loop_references",
        schema="forms",
    )
    op.drop_index(
        "idx_qlr_question_id",
        table_name="question_loop_references",
        schema="forms",
    )
    op.drop_table("question_loop_references", schema="forms")
