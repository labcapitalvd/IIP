from datetime import datetime
from typing import TYPE_CHECKING, List, Optional
from uuid import UUID

from shared.db import (
    Base,
    column_bool,
    column_fk,
    column_integer,
    column_long_text,
    column_short_text,
    column_updated_at,
)
from sqlalchemy import DateTime, Index, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .targets import ExtendedFormTargetTable, TargetTable

if TYPE_CHECKING:
    from .grading import Criterion
    from .links import MultiChoiceOptionLink
    from .reference import FieldType
    from .rules import FieldDependency, FieldRule, SectionDependency
    from .submissions import Answer, AnswerCardEntry, AnswerSingleChoice


class CardTemplate(Base):
    """
    Used to represent a card template aka it contains a field field_group and the fields a loop card is to have. An answer links to one.
    """

    __tablename__ = TargetTable.CARD_TEMPLATES.table
    __table_args__ = (
        UniqueConstraint(
            "question_id", "code", name="uq_card_templates_question_id_code"
        ),
        {"schema": TargetTable.CARD_TEMPLATES.schema},
    )

    question_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.QUESTIONS.fq_name}.id", ondelete="CASCADE", unique=True
    )

    code: Mapped[str] = column_short_text(length=50)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    helper: Mapped[str] = column_long_text(nullable=True)
    min_entries: Mapped[Optional[int]] = column_integer(nullable=True)
    max_entries: Mapped[Optional[int]] = column_integer(nullable=True)
    updated_at: Mapped[datetime] = column_updated_at()

    question: Mapped["Question"] = relationship(
        "Question", back_populates="card_template"
    )
    field_groups: Mapped[List["FieldGroup"]] = relationship(
        "FieldGroup", back_populates="card_template"
    )
    card_entries: Mapped[List["AnswerCardEntry"]] = relationship(
        "AnswerCardEntry", back_populates="card_template", cascade="all, delete-orphan"
    )
    criterion: Mapped[List["Criterion"]] = relationship(
        "Criterion",
        primaryjoin="CardTemplate.question_id ==                            foreign(Criterion.question_id)",
        viewonly=True,
        uselist=True,
    )


class Field(Base):
    """
    Used to represent the tasks to be achieved withing the framework defined by the question.
    """

    __tablename__ = TargetTable.FIELDS.table
    __table_args__ = (
        UniqueConstraint(
            "field_group_id", "code", name="uq_fields_field_group_id_code"
        ),
        {"schema": TargetTable.FIELDS.schema},
    )

    field_group_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FIELD_GROUPS.fq_name}.id", ondelete="CASCADE"
    )
    field_type_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FIELD_TYPES.fq_name}.id", ondelete="CASCADE"
    )

    code: Mapped[str] = column_short_text(length=50)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    required: Mapped[bool] = column_bool()
    display_order: Mapped[int] = column_integer(default=0)
    max_choices: Mapped[Optional[int]] = column_integer(nullable=True)
    is_card_title: Mapped[bool] = column_bool(default=False)
    dependency_mode: Mapped[str] = column_short_text(length=10, default="AND")
    updated_at: Mapped[datetime] = column_updated_at()

    field_type: Mapped["FieldType"] = relationship(
        "FieldType", back_populates="fields", uselist=False
    )
    field_group: Mapped["FieldGroup"] = relationship(
        "FieldGroup", back_populates="fields"
    )
    field_choices: Mapped[List["FieldChoice"]] = relationship(
        "FieldChoice", back_populates="field"
    )
    field_rules: Mapped[List["FieldRule"]] = relationship(
        "FieldRule", back_populates="field"
    )
    answers: Mapped[List["Answer"]] = relationship("Answer", back_populates="field")
    dependencies_triggered_by_others: Mapped[List["FieldDependency"]] = relationship(
        "FieldDependency",
        foreign_keys="FieldDependency.target_field_id",
        back_populates="target_field",
    )
    dependencies_it_triggers: Mapped[List["FieldDependency"]] = relationship(
        "FieldDependency",
        foreign_keys="FieldDependency.depends_on_field_id",
        back_populates="depends_on_field",
    )


class FieldChoice(Base):
    """
    Used to represent the different predefined options a user may pick.
    """

    __tablename__ = TargetTable.FIELD_CHOICES.table
    __table_args__ = (
        UniqueConstraint("field_id", "code", name="uq_field_choices_field_id_code"),
        {"schema": TargetTable.FIELD_CHOICES.schema},
    )

    field_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FIELDS.fq_name}.id", ondelete="CASCADE"
    )

    code: Mapped[str] = column_short_text(length=50)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    display_order: Mapped[int] = column_integer(default=0)
    is_exclusive: Mapped[bool] = column_bool(default=False)

    updated_at: Mapped[datetime] = column_updated_at()

    answer_links: Mapped[List["MultiChoiceOptionLink"]] = relationship(
        "MultiChoiceOptionLink", back_populates="choice"
    )
    answer_link: Mapped[List["AnswerSingleChoice"]] = relationship(
        "AnswerSingleChoice", back_populates="choice"
    )
    field: Mapped["Field"] = relationship("Field", back_populates="field_choices")
    text_input: Mapped[Optional["FieldChoiceTextInput"]] = relationship(
        "FieldChoiceTextInput",
        back_populates="choice",
        uselist=False,
        cascade="all, delete-orphan",
    )


class FieldChoiceTextInput(Base):
    """
    Configuración opcional 1:1 para opciones de selección que habilitan un cuadro de texto libre.
    """

    __tablename__ = TargetTable.FIELD_CHOICE_TEXT_INPUTS.table
    __table_args__ = (
        UniqueConstraint(
            "choice_id", name="uq_field_choice_text_inputs_choice_id"
        ),
        {"schema": TargetTable.FIELD_CHOICE_TEXT_INPUTS.schema},
    )

    choice_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FIELD_CHOICES.fq_name}.id",
        ondelete="CASCADE",
        unique=True,
    )

    is_required: Mapped[bool] = column_bool(
        default=False, server_default=text("false")
    )
    placeholder: Mapped[str | None] = column_short_text(length=255, nullable=True)
    max_length: Mapped[int | None] = column_integer(nullable=True)
    updated_at: Mapped[datetime] = column_updated_at()

    choice: Mapped["FieldChoice"] = relationship(
        "FieldChoice", back_populates="text_input"
    )


class FieldGroup(Base):
    """
    Used to represent a group of fields. It has a title only to hold whole group titles and descriptions.
    """

    __tablename__ = TargetTable.FIELD_GROUPS.table
    __table_args__ = (
        UniqueConstraint(
            "card_template_id", "code", name="uq_field_groups_card_template_id_code"
        ),
        {"schema": TargetTable.FIELD_GROUPS.schema},
    )

    card_template_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.CARD_TEMPLATES.fq_name}.id",
        ondelete="CASCADE",
        nullable=False,
    )

    code: Mapped[str] = column_short_text(length=50)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    display_order: Mapped[int] = column_integer(default=0)
    updated_at: Mapped[datetime] = column_updated_at()

    card_template: Mapped["CardTemplate"] = relationship(
        "CardTemplate", back_populates="field_groups"
    )
    fields: Mapped[List["Field"]] = relationship("Field", back_populates="field_group")


class Form(Base):
    """
    Used to represent form entries. Literally forms aka the root of it all.
    """

    __tablename__ = TargetTable.FORMS.table
    __table_args__ = {"schema": TargetTable.FORMS.schema}

    code: Mapped[str] = column_short_text(length=50, unique=True)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    year: Mapped[int | None] = column_integer(nullable=True)
    version: Mapped[str | None] = column_short_text(length=20, nullable=True)
    is_active: Mapped[bool] = column_bool(default=True, server_default=text("true"))
    # Fecha en que se dio por terminada la edición de la estructura. Solo con la edición
    # cerrada se pueden descargar las plantillas y cargar los datos históricos.
    edition_closed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    updated_at: Mapped[datetime] = column_updated_at()

    sections: Mapped[List["Section"]] = relationship("Section", back_populates="form")


class Question(Base):
    """
    Used to represent a question.
    """

    __tablename__ = TargetTable.QUESTIONS.table
    __table_args__ = (
        UniqueConstraint("section_id", "code", name="uq_questions_section_id_code"),
        {"schema": TargetTable.QUESTIONS.schema},
    )

    section_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.SECTIONS.fq_name}.id", ondelete="SET NULL"
    )
    file_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.FILES.fq_name}.id", ondelete="CASCADE", nullable=True
    )

    code: Mapped[str] = column_short_text(length=50)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    helper: Mapped[str] = column_long_text(nullable=True)
    display_order: Mapped[int] = column_integer(default=0)
    required: Mapped[bool] = column_bool()
    is_loop: Mapped[bool] = column_bool()
    # Pregunta bucle cuyas tarjetas cuelgan de las tarjetas de otra pregunta bucle.
    source_question_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.QUESTIONS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    dependency_mode: Mapped[str] = column_short_text(length=10, default="AND")
    updated_at: Mapped[datetime] = column_updated_at()

    section: Mapped["Section"] = relationship("Section", back_populates="questions")

    loop_references: Mapped[List["QuestionLoopReference"]] = relationship(
        "QuestionLoopReference",
        foreign_keys="QuestionLoopReference.question_id",
        back_populates="question",
        order_by="QuestionLoopReference.display_order",
        cascade="all, delete-orphan",
    )

    card_template: Mapped["CardTemplate"] = relationship(
        "CardTemplate",
        back_populates="question",
        uselist=False,
        cascade="all, delete-orphan",
    )
    criteria: Mapped[List["Criterion"]] = relationship(
        "Criterion",
        primaryjoin="foreign(Criterion.question_id) == Question.id",
        viewonly=True,
    )


class QuestionLoopReference(Base):
    """
    Vincula una pregunta bucle destino con N preguntas bucle origen (HU-01)
    y opcionalmente una condición sobre un campo interno del bucle origen (HU-09).
    """

    __tablename__ = ExtendedFormTargetTable.QUESTION_LOOP_REFERENCES.table
    __table_args__ = (
        UniqueConstraint(
            "question_id", "source_question_id", name="uq_qlr_question_source"
        ),
        {"schema": ExtendedFormTargetTable.QUESTION_LOOP_REFERENCES.schema},
    )

    question_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.QUESTIONS.fq_name}.id", ondelete="CASCADE"
    )
    source_question_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.QUESTIONS.fq_name}.id", ondelete="CASCADE"
    )
    display_order: Mapped[int] = column_integer(default=0)

    condition_field_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.FIELDS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    condition_choice_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.FIELD_CHOICES.fq_name}.id",
        ondelete="SET NULL",
        nullable=True,
    )
    condition_value: Mapped[Optional[str]] = column_short_text(
        length=255, nullable=True
    )

    question: Mapped["Question"] = relationship(
        "Question",
        foreign_keys=[question_id],
        back_populates="loop_references",
    )
    source_question: Mapped["Question"] = relationship(
        "Question",
        foreign_keys=[source_question_id],
    )
    condition_field: Mapped[Optional["Field"]] = relationship(
        "Field",
        foreign_keys=[condition_field_id],
    )
    condition_choice: Mapped[Optional["FieldChoice"]] = relationship(
        "FieldChoice",
        foreign_keys=[condition_choice_id],
    )


class Section(Base):
    """
    Used to represent a section where questions are placed.
    """

    __tablename__ = TargetTable.SECTIONS.table
    __table_args__ = (
        Index("idx_sections_form_id", "form_id"),
        Index("idx_sections_parent_id", "parent_id"),
        Index("idx_sections_section_type_id", "section_type_id"),
        Index("idx_sections_parent_display_order", "parent_id", "display_order"),
        UniqueConstraint("form_id", "code", name="uq_sections_form_id_code"),
        {"schema": TargetTable.SECTIONS.schema},
    )

    form_id: Mapped[UUID] = column_fk(target=f"{TargetTable.FORMS.fq_name}.id")
    file_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.FILES.fq_name}.id", ondelete="CASCADE", nullable=True
    )
    parent_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.SECTIONS.fq_name}.id",
        ondelete="CASCADE",
        nullable=True,
    )
    section_type_id: Mapped[Optional[UUID]] = column_fk(
        target=f"{TargetTable.SECTION_TYPES.fq_name}.id",
        ondelete="SET NULL",
        nullable=True,
    )
    code: Mapped[str] = column_short_text(length=50)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)
    helper: Mapped[str] = column_long_text(nullable=True)
    icon: Mapped[str | None] = column_short_text(length=50, nullable=True)
    display_order: Mapped[int] = column_integer(default=0)

    form: Mapped["Form"] = relationship("Form", back_populates="sections")
    questions: Mapped[List["Question"]] = relationship(
        "Question", back_populates="section"
    )

    children: Mapped[List["Section"]] = relationship(
        "Section", back_populates="parent", cascade="all, delete-orphan"
    )
    parent: Mapped[Optional["Section"]] = relationship(
        "Section", back_populates="children", remote_side=lambda: Section.id
    )

    type: Mapped["SectionType"] = relationship("SectionType", back_populates="sections")
    dependencies_triggered_by_others: Mapped[List["SectionDependency"]] = relationship(
        "SectionDependency",
        foreign_keys="SectionDependency.target_section_id",
        back_populates="target_section",
    )

    dependencies_it_triggers: Mapped[List["SectionDependency"]] = relationship(
        "SectionDependency",
        foreign_keys="SectionDependency.depends_on_section_id",
        back_populates="depends_on_section",
    )


class SectionType(Base):
    """
    Used to represent the different types of sections.
    """

    __tablename__ = TargetTable.SECTION_TYPES.table
    __table_args__ = {"schema": TargetTable.SECTION_TYPES.schema}
    code: Mapped[str] = column_short_text(length=50, unique=True)
    label: Mapped[str] = column_short_text(length=255)
    description: Mapped[str | None] = column_long_text(nullable=True)

    sections: Mapped[List["Section"]] = relationship("Section", back_populates="type")
