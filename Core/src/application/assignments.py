from uuid import UUID

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import aliased, joinedload

from shared.db import UnitOfWork
from shared.enums import SystemRolesEnum
from shared.models import (
    Actor,
    Answer,
    AnswerCardEntry,
    AssignmentIndicatorResponsibility,
    CardTemplate,
    Field,
    FieldGroup,
    Form,
    Question,
    ResourceRole,
    Section,
    SectionType,
    Submission,
    SubmissionReopenRequest,
    SubmissionStatusType,
    User,
    UserActorLink,
    UserFormAssignment,
    UserSystemRoleLink,
)

from domain.services.errors import (
    AssignmentForbiddenError,
    AssignmentNotFoundError,
    AssignmentResponsibilityForbiddenError,
    AssignmentResponsibilityInvalidError,
    AssignmentTargetNotFoundError,
    InvalidComponentSelectionError,
)
from ._access import is_admin
from schemas.assignments import (
    RequestAssignForm,
    RequestSetIndicatorResponsibilities,
    ResponseAssignment,
    ResponseAssignmentAdmin,
    ResponseAssignmentMember,
    ResponseAssignmentTeam,
    ResponseIndicatorResponsibility,
)

class AssignmentAppService:
    """Asignación de formularios IIP a usuarios de entidad y consulta de lo asignado."""

    @staticmethod
    async def _require_admin(session, requester_id: UUID) -> None:
        if not await is_admin(session, requester_id):
            raise AssignmentForbiddenError()

    @staticmethod
    async def _actor_link(session, user_id: UUID) -> UserActorLink | None:
        return await session.scalar(
            select(UserActorLink)
            .options(joinedload(UserActorLink.actor), joinedload(UserActorLink.resource_role))
            .where(UserActorLink.user_id == user_id)
        )

    @classmethod
    async def _require_assignment_owner(cls, session, requester_id: UUID, assignment: UserFormAssignment):
        requester_link = await cls._actor_link(session, requester_id)
        assignment_link = await cls._actor_link(session, assignment.user_id)
        if (
            requester_link is None
            or assignment_link is None
            or requester_link.actor_id != assignment_link.actor_id
            or requester_link.resource_role is None
            or requester_link.resource_role.code != "owner"
        ):
            raise AssignmentResponsibilityForbiddenError()
        return requester_link.actor_id

    @staticmethod
    async def _progress(
        session,
        actor: Actor | None,
        form_id: UUID,
        selected_component_ids: list[UUID] | None = None,
    ):
        """(estado, porcentaje, radicado) de la entidad para ese formulario."""
        if actor is None:
            return "pending", 0, None
        submission = await session.scalar(
            select(Submission)
            .where(Submission.actor_id == actor.id, Submission.form_id == form_id)
            .order_by(Submission.updated_at.desc())
        )
        if submission is None:
            return "pending", 0, None
        status_code = await session.scalar(
            select(SubmissionStatusType.code).where(
                SubmissionStatusType.id == submission.status_id
            )
        )
        if status_code == "draft":
            sections = (
                await session.execute(
                    select(Section.id, Section.parent_id).where(Section.form_id == form_id)
                )
            ).all()
            parent_by_section = {section_id: parent_id for section_id, parent_id in sections}

            def component_id(section_id: UUID) -> UUID:
                while parent_by_section.get(section_id) is not None:
                    section_id = parent_by_section[section_id]
                return section_id

            question_rows = (
                await session.execute(
                    select(Question.id, Question.section_id, Question.required, Question.is_loop)
                    .outerjoin(CardTemplate, CardTemplate.question_id == Question.id)
                    .add_columns(CardTemplate.min_entries)
                    .where(Question.section_id.in_(parent_by_section))
                )
            ).all()
            field_rows = (
                await session.execute(
                    select(Question.id, Field.id, Field.required)
                    .join(CardTemplate, CardTemplate.question_id == Question.id)
                    .join(FieldGroup, FieldGroup.card_template_id == CardTemplate.id)
                    .join(Field, Field.field_group_id == FieldGroup.id)
                    .where(Question.section_id.in_(parent_by_section))
                )
            ).all()
            fields_by_question: dict[UUID, list[tuple[UUID, bool]]] = {}
            for question_id, field_id, required in field_rows:
                fields_by_question.setdefault(question_id, []).append((field_id, required))

            questions = []
            for question_id, section_id, required, is_loop, min_entries in question_rows:
                if selected_component_ids is not None and component_id(section_id) not in selected_component_ids:
                    continue
                fields = fields_by_question.get(question_id, [])
                if required or any(field_required for _, field_required in fields):
                    questions.append((question_id, bool(required), bool(is_loop), min_entries, fields))

            answer_rows = (
                await session.execute(
                    select(Answer.field_id, Answer.card_entry_id).where(
                        Answer.submission_id == submission.id,
                        Answer.discriminator != "card",
                    )
                )
            ).all()
            normal_answer_fields = {field_id for field_id, card_entry_id in answer_rows if card_entry_id is None}
            answer_fields_by_entry: dict[UUID, set[UUID]] = {}
            for field_id, card_entry_id in answer_rows:
                if card_entry_id is not None:
                    answer_fields_by_entry.setdefault(card_entry_id, set()).add(field_id)
            card_rows = (
                await session.execute(
                    select(AnswerCardEntry.id, AnswerCardEntry.question_id).where(
                        AnswerCardEntry.submission_id == submission.id
                    )
                )
            ).all()
            cards_by_question: dict[UUID, list[UUID]] = {}
            for entry_id, question_id in card_rows:
                cards_by_question.setdefault(question_id, []).append(entry_id)

            complete = 0
            for question_id, question_required, is_loop, min_entries, fields in questions:
                required_fields = {field_id for field_id, field_required in fields if field_required}
                if is_loop:
                    entries = cards_by_question.get(question_id, [])
                    minimum = min_entries if min_entries is not None else (1 if question_required else 0)
                    if entries and len(entries) >= minimum and any(
                        answer_fields_by_entry.get(entry_id) for entry_id in entries
                    ) and all(
                        required_fields.issubset(answer_fields_by_entry.get(entry_id, set()))
                        for entry_id in entries
                    ):
                        complete += 1
                else:
                    answered = {field_id for field_id, _ in fields} & normal_answer_fields
                    if answered and required_fields.issubset(answered):
                        complete += 1

            percentage = round(complete / len(questions) * 100) if questions else 0
            return "in_progress", percentage, submission
        return "submitted", 100, submission

    @staticmethod
    async def _reopen(session, actor: Actor | None, form_id: UUID):
        """(estado, nota) de la última solicitud de modificación de la entidad para el formulario."""
        if actor is None:
            return None, None
        last = await session.scalar(
            select(SubmissionReopenRequest)
            .where(
                SubmissionReopenRequest.actor_id == actor.id,
                SubmissionReopenRequest.form_id == form_id,
            )
            .order_by(SubmissionReopenRequest.requested_at.desc())
        )
        return (last.status, last.resolution_note) if last else (None, None)

    async def list_all(self, requester_id: UUID) -> list[ResponseAssignmentAdmin]:
        async with UnitOfWork() as uow:
            session = uow.session
            await self._require_admin(session, requester_id)

            rows = (
                await session.execute(
                    select(UserFormAssignment, Form, User)
                    .join(Form, Form.id == UserFormAssignment.form_id)
                    .join(User, User.id == UserFormAssignment.user_id)
                    .order_by(UserFormAssignment.assigned_at.desc())
                )
            ).all()

            links = (
                await session.execute(
                    select(UserActorLink).options(
                        joinedload(UserActorLink.actor).joinedload(Actor.actor_segment)
                    )
                )
            ).scalars().all()
            actor_by_user = {l.user_id: l.actor for l in links}

            result: list[ResponseAssignmentAdmin] = []
            for assignment, form, user in rows:
                actor = actor_by_user.get(user.id)
                status, pct, submission = await self._progress(
                    session, actor, form.id, assignment.selected_component_ids
                )
                segment = actor.actor_segment if actor else None
                result.append(
                    ResponseAssignmentAdmin(
                        id=assignment.id,
                        form_id=form.id,
                        form_code=form.code,
                        form_label=form.label,
                        form_description=form.description,
                        form_year=getattr(form, "year", None),
                        user_id=user.id,
                        user_name=user.username,
                        user_email=user.email,
                        actor_id=actor.id if actor else None,
                        actor_label=actor.label if actor else None,
                        actor_segment_label=segment.label if segment else None,
                        assigned_at=assignment.assigned_at,
                        due_date=assignment.due_date,
                        notes=assignment.notes,
                        status=status,
                        completion_percentage=pct,
                        submission_id=submission.id if submission else None,
                        selected_component_ids=assignment.selected_component_ids,
                    )
                )
            return result

    async def delete(self, requester_id: UUID, assignment_id: UUID) -> None:
        async with UnitOfWork() as uow:
            session = uow.session
            await self._require_admin(session, requester_id)
            assignment = await session.get(UserFormAssignment, assignment_id)
            if assignment is None:
                raise AssignmentNotFoundError()
            await session.delete(assignment)

    async def assign(self, requester_id: UUID, data: RequestAssignForm) -> None:
        async with UnitOfWork() as uow:
            session = uow.session
            await self._require_admin(session, requester_id)

            if not await session.get(User, data.user_id):
                raise AssignmentTargetNotFoundError()
            if not await session.get(Form, data.form_id):
                raise AssignmentTargetNotFoundError()

            existing = await session.scalar(
                select(UserFormAssignment).where(
                    UserFormAssignment.user_id == data.user_id,
                    UserFormAssignment.form_id == data.form_id,
                )
            )
            if existing:
                existing.due_date = data.due_date
                existing.notes = data.notes
            else:
                session.add(
                    UserFormAssignment(
                        user_id=data.user_id,
                        form_id=data.form_id,
                        due_date=data.due_date,
                        notes=data.notes,
                    )
                )

    async def list_for_user(self, user_id: UUID) -> list[ResponseAssignment]:
        async with UnitOfWork() as uow:
            session = uow.session

            link = await self._actor_link(session, user_id)
            actor: Actor | None = link.actor if link else None

            query = (
                select(UserFormAssignment, Form)
                .join(Form, Form.id == UserFormAssignment.form_id)
                .outerjoin(
                    AssignmentIndicatorResponsibility,
                    AssignmentIndicatorResponsibility.assignment_id == UserFormAssignment.id,
                )
            )
            visible_to = [
                UserFormAssignment.user_id == user_id,
                AssignmentIndicatorResponsibility.user_id == user_id,
            ]
            if actor and link and link.resource_role and link.resource_role.code == "owner":
                assignment_owner_link = aliased(UserActorLink)
                query = query.outerjoin(assignment_owner_link, assignment_owner_link.user_id == UserFormAssignment.user_id)
                visible_to.append(assignment_owner_link.actor_id == actor.id)
            rows = (
                await session.execute(
                    query.where(or_(*visible_to))
                    .distinct()
                    .order_by(UserFormAssignment.assigned_at.desc())
                )
            ).all()

            result: list[ResponseAssignment] = []
            for assignment, form in rows:
                responsible_ids = list(
                    (
                        await session.scalars(
                            select(AssignmentIndicatorResponsibility.indicator_id).where(
                                AssignmentIndicatorResponsibility.assignment_id == assignment.id,
                                AssignmentIndicatorResponsibility.user_id == user_id,
                            )
                        )
                    ).all()
                )
                status, pct, submission = await self._progress(
                    session, actor, form.id, assignment.selected_component_ids
                )
                reopen_status, reopen_note = await self._reopen(session, actor, form.id)

                result.append(
                    ResponseAssignment(
                        id=assignment.id,
                        form_id=form.id,
                        form_code=form.code,
                        form_label=form.label,
                        form_description=form.description,
                        actor_id=actor.id if actor else None,
                        actor_label=actor.label if actor else None,
                        resource_role_code=link.resource_role.code if link and link.resource_role else None,
                        assigned_at=assignment.assigned_at,
                        due_date=assignment.due_date,
                        notes=assignment.notes,
                        status=status,
                        completion_percentage=pct,
                        submission_id=submission.id if submission else None,
                        selected_component_ids=assignment.selected_component_ids,
                        responsible_indicator_ids=responsible_ids,
                        reopen_status=reopen_status,
                        reopen_note=reopen_note,
                    )
                )
            return result

    async def get_team(self, requester_id: UUID, assignment_id: UUID) -> ResponseAssignmentTeam:
        async with UnitOfWork() as uow:
            session = uow.session
            assignment = await session.get(UserFormAssignment, assignment_id)
            if assignment is None:
                raise AssignmentNotFoundError()
            actor_id = await self._require_assignment_owner(session, requester_id, assignment)
            members = (
                await session.execute(
                    select(UserActorLink, User, ResourceRole.code)
                    .join(User, User.id == UserActorLink.user_id)
                    .outerjoin(ResourceRole, ResourceRole.id == UserActorLink.resource_role_id)
                    .where(UserActorLink.actor_id == actor_id, User.is_active.is_(True))
                    .order_by(User.username)
                )
            ).all()
            member_responses = [
                ResponseAssignmentMember(
                    user_id=user.id,
                    user_name=user.username,
                    user_email=user.email,
                    resource_role_code=role_code or "viewer",
                )
                for _, user, role_code in members
                if role_code in {"owner", "editor"}
            ]
            current = (
                await session.execute(
                    select(AssignmentIndicatorResponsibility, User)
                    .join(User, User.id == AssignmentIndicatorResponsibility.user_id)
                    .where(AssignmentIndicatorResponsibility.assignment_id == assignment_id)
                )
            ).all()
            return ResponseAssignmentTeam(
                members=member_responses,
                responsibilities=[
                    ResponseIndicatorResponsibility(
                        indicator_id=responsibility.indicator_id,
                        user_id=user.id,
                        user_name=user.username,
                        updated_at=responsibility.updated_at,
                    )
                    for responsibility, user in current
                ],
            )

    async def set_responsibilities(
        self, requester_id: UUID, assignment_id: UUID, data: RequestSetIndicatorResponsibilities
    ) -> ResponseAssignmentTeam:
        async with UnitOfWork() as uow:
            session = uow.session
            assignment = await session.get(UserFormAssignment, assignment_id)
            if assignment is None:
                raise AssignmentNotFoundError()
            actor_id = await self._require_assignment_owner(session, requester_id, assignment)
            if len({row.indicator_id for row in data.responsibilities}) != len(data.responsibilities):
                raise AssignmentResponsibilityInvalidError()
            user_ids = {row.user_id for row in data.responsibilities}
            indicator_ids = {row.indicator_id for row in data.responsibilities}
            if user_ids:
                allowed_users = set(
                    (
                        await session.scalars(
                            select(UserActorLink.user_id)
                            .join(ResourceRole, ResourceRole.id == UserActorLink.resource_role_id)
                            .join(User, User.id == UserActorLink.user_id)
                            .where(
                                UserActorLink.actor_id == actor_id,
                                ResourceRole.code == "editor",
                                User.is_active.is_(True),
                                UserActorLink.user_id.in_(user_ids),
                            )
                        )
                    ).all()
                )
                if allowed_users != user_ids:
                    raise AssignmentResponsibilityInvalidError()
            if indicator_ids:
                indicator_query = (
                    select(Section.id)
                    .join(SectionType, SectionType.id == Section.section_type_id)
                    .where(
                        Section.form_id == assignment.form_id,
                        SectionType.code == "I",
                        Section.id.in_(indicator_ids),
                    )
                )
                if assignment.selected_component_ids:
                    variable = Section.__table__.alias("responsibility_variable")
                    component = Section.__table__.alias("responsibility_component")
                    indicator_query = (
                        select(Section.id)
                        .join(SectionType, SectionType.id == Section.section_type_id)
                        .join(variable, Section.parent_id == variable.c.id)
                        .join(component, variable.c.parent_id == component.c.id)
                        .where(
                            Section.form_id == assignment.form_id,
                            SectionType.code == "I",
                            Section.id.in_(indicator_ids),
                            component.c.id.in_(assignment.selected_component_ids),
                        )
                    )
                valid_indicators = set((await session.scalars(indicator_query)).all())
                if valid_indicators != indicator_ids:
                    raise AssignmentResponsibilityInvalidError()
            await session.execute(
                delete(AssignmentIndicatorResponsibility).where(
                    AssignmentIndicatorResponsibility.assignment_id == assignment_id
                )
            )
            session.add_all(
                [
                    AssignmentIndicatorResponsibility(
                        assignment_id=assignment_id,
                        indicator_id=row.indicator_id,
                        user_id=row.user_id,
                        assigned_by_user_id=requester_id,
                    )
                    for row in data.responsibilities
                ]
            )
        return await self.get_team(requester_id, assignment_id)

    async def select_components(
        self, user_id: UUID, assignment_id: UUID, component_ids: list[UUID]
    ) -> list[UUID]:
        """Guarda los componentes que la entidad elige responder (solo el dueño de la asignación)."""
        async with UnitOfWork() as uow:
            session = uow.session
            assignment = await session.get(UserFormAssignment, assignment_id)
            if assignment is None:
                raise AssignmentNotFoundError()
            if assignment.user_id != user_id:
                await self._require_assignment_owner(session, user_id, assignment)

            unique_ids = list(dict.fromkeys(component_ids))
            valid = set(
                (
                    await session.scalars(
                        select(Section.id).where(
                            Section.form_id == assignment.form_id,
                            Section.parent_id.is_(None),
                            Section.id.in_(unique_ids),
                        )
                    )
                ).all()
            )
            if len(valid) != len(unique_ids):
                raise InvalidComponentSelectionError()

            assignment.selected_component_ids = unique_ids
            return unique_ids
