from datetime import date, datetime
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import Date, DateTime, Index, String, Text, UniqueConstraint, Uuid, func
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, relationship

from shared.db import Base, column_fk, column_updated_at

from .targets import TargetTable

if TYPE_CHECKING:
    from .actors import Actor
    from .auth import Permission, ResourceRole, SystemRole, User
    from .forms import FieldChoice
    from .submissions import AnswerMultiChoice


class SystemRolePermissionLink(Base):
    """
    Join table mapping global platform permissions to global `SystemRole` models (RBAC).
    """

    __tablename__ = TargetTable.LINK_SYSTEM_ROLE_PERMISSION.table
    __table_args__ = {"schema": TargetTable.LINK_SYSTEM_ROLE_PERMISSION.schema}

    system_role_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.SYSTEM_ROLES.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )
    permission_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.PERMISSIONS.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )

    system_role: Mapped["SystemRole"] = relationship(
        "SystemRole", back_populates="permission_links"
    )
    permission: Mapped["Permission"] = relationship(
        "Permission", back_populates="system_role_links"
    )


class ResourceRolePermissionLink(Base):
    """
    Join table mapping granular permissions to scoped `ResourceRole` models (ReBAC).

    Defines capabilities enabled for a scoped resource role (e.g., 'evaluator' or 'reviewer').
    When a user is assigned a `ResourceRole` within an `Actor` context (via `UserActorLink`),
    these mapped permissions dictate what actions they can perform inside that context.
    """

    __tablename__ = TargetTable.LINK_RESOURCE_ROLE_PERMISSION.table
    __table_args__ = {"schema": TargetTable.LINK_RESOURCE_ROLE_PERMISSION.schema}

    resource_role_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.RESOURCE_ROLES.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )
    permission_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.PERMISSIONS.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )

    resource_role: Mapped["ResourceRole"] = relationship(
        "ResourceRole", back_populates="permission_links"
    )
    permission: Mapped["Permission"] = relationship(
        "Permission", back_populates="resource_role_links"
    )


class UserSystemRoleLink(Base):
    """
    Join table assigning global `SystemRole` instances directly to `User` accounts.
    """

    __tablename__ = TargetTable.LINK_USER_SYSTEM_ROLE.table
    __table_args__ = {"schema": TargetTable.LINK_USER_SYSTEM_ROLE.schema}

    user_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", primary_key=True, ondelete="CASCADE"
    )
    system_role_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.SYSTEM_ROLES.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )

    updated_at: Mapped[datetime] = column_updated_at()

    user: Mapped["User"] = relationship("User", back_populates="system_role_links")
    system_role: Mapped["SystemRole"] = relationship(
        "SystemRole", back_populates="user_links"
    )


class UserActorLink(Base):
    """
    Primary Relationship-Based Access Control (ReBAC) join table connecting users to actors.

    Establishes tenant/entity membership by linking a `User` to an `Actor` (Organization,
    Workspace, Team, Department) and specifying their context-scoped `ResourceRole`.
    """

    __tablename__ = TargetTable.LINK_USER_ACTOR.table
    __table_args__ = {"schema": TargetTable.LINK_USER_ACTOR.schema}

    user_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", primary_key=True, ondelete="CASCADE"
    )
    actor_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.ACTORS.fq_name}.id", primary_key=True, ondelete="CASCADE"
    )
    resource_role_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.RESOURCE_ROLES.fq_name}.id",
        nullable=True,
        ondelete="CASCADE",
    )

    updated_at: Mapped[datetime] = column_updated_at()

    user: Mapped["User"] = relationship("User", back_populates="actor_links")
    actor: Mapped["Actor"] = relationship("Actor", back_populates="user_links")
    resource_role: Mapped["ResourceRole | None"] = relationship(
        "ResourceRole", back_populates="actor_links"
    )


class MultiChoiceOptionLink(Base):
    """
    Join table connecting selected `FieldChoice` options to a multi-choice answer submission.
    """

    __tablename__ = TargetTable.LINK_CHOICE_MULTICHOICE.table
    __table_args__ = {"schema": TargetTable.LINK_CHOICE_MULTICHOICE.schema}

    choice_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FIELD_CHOICES.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )
    multi_choice_answer_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.ANSWERS_MULTI_CHOICE.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )

    updated_at: Mapped[datetime] = column_updated_at()

    choice: Mapped["FieldChoice"] = relationship(
        "FieldChoice", back_populates="answer_links"
    )
    answer: Mapped["AnswerMultiChoice"] = relationship(
        "AnswerMultiChoice", back_populates="option_links"
    )


class UserFormAssignment(Base):
    """
    Formulario IIP asignado a un usuario de entidad ("Asignar Formulario IIP a Entidades").

    La entidad se resuelve por el `UserActorLink` del usuario; aquí solo se guarda
    quién debe diligenciar qué formulario y hasta cuándo.
    """

    __tablename__ = TargetTable.USER_FORM_ASSIGNMENTS.table
    __table_args__ = (
        UniqueConstraint("user_id", "form_id", name="uq_user_form_assignments_user_form"),
        {"schema": TargetTable.USER_FORM_ASSIGNMENTS.schema},
    )

    user_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="CASCADE"
    )
    form_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FORMS.fq_name}.id", ondelete="CASCADE"
    )
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Componentes (secciones raíz del formulario) que la entidad eligió responder.
    # NULL = aún no ha elegido.
    selected_component_ids: Mapped[list[UUID] | None] = mapped_column(
        ARRAY(Uuid), nullable=True
    )
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class AssignmentIndicatorResponsibility(Base):
    """Responsable editor de un indicador dentro de una asignaciÃ³n de formulario."""

    __tablename__ = TargetTable.ASSIGNMENT_INDICATOR_RESPONSIBILITIES.table
    __table_args__ = ({"schema": TargetTable.ASSIGNMENT_INDICATOR_RESPONSIBILITIES.schema},)

    assignment_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.USER_FORM_ASSIGNMENTS.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )
    indicator_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.SECTIONS.fq_name}.id",
        primary_key=True,
        ondelete="CASCADE",
    )
    user_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="CASCADE"
    )
    assigned_by_user_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="CASCADE"
    )
    updated_at: Mapped[datetime] = column_updated_at()


class SubmissionReopenRequest(Base):
    """
    Solicitud de una entidad para modificar un formulario ya enviado.

    Se ancla a (entidad, formulario) y no al radicado: guardar un borrador borra y recrea el
    radicado, y el historial de solicitudes debe sobrevivir a eso.
    Estados: pending → approved (el envío vuelve a borrador) | rejected.
    """

    __tablename__ = TargetTable.REOPEN_REQUESTS.table
    __table_args__ = (
        Index("idx_reopen_requests_actor_form", "actor_id", "form_id"),
        {"schema": TargetTable.REOPEN_REQUESTS.schema},
    )

    actor_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.ACTORS.fq_name}.id", ondelete="CASCADE"
    )
    form_id: Mapped[UUID] = column_fk(
        target=f"{TargetTable.FORMS.fq_name}.id", ondelete="CASCADE"
    )
    requested_by_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resolved_by_id: Mapped[UUID | None] = column_fk(
        target=f"{TargetTable.USERS.fq_name}.id", ondelete="SET NULL", nullable=True
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolution_note: Mapped[str | None] = mapped_column(Text, nullable=True)
