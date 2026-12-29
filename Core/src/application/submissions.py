from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.orm import with_polymorphic

from domain import SubmissionService
from domain.services.errors import (
    SubmissionForbiddenError,
    SubmissionHasGradesError,
    SubmissionNotFoundError,
)
from infrastructure.repositories import AnswerRepository
from infrastructure.uow import SubmissionUoW
from schemas.submissions import (
    ResponseAnswerOut,
    ResponseCardOut,
    ResponseFileRefOut,
    ResponseSubmissionDetail,
    ResponseSubmissionSummary,
)
from shared.db import UnitOfWork
from shared.models import (
    Actor,
    Answer,
    AnswerBoolean,
    AnswerCardEntry,
    AnswerDate,
    AnswerFile,
    AnswerMultiChoice,
    AnswerNumeric,
    AnswerSingleChoice,
    AnswerText,
    CardTemplate,
    Field,
    FieldChoice,
    FieldGroup,
    File,
    FileType,
    Form,
    Grade,
    MultiChoiceOptionLink,
    Question,
    ResourceRole,
    Section,
    Submission,
    SubmissionStatusType,
    AssignmentIndicatorResponsibility,
    UserFormAssignment,
    User,
    UserActorLink,
)

from ._access import is_admin


class SubmissionAppService:
    def __init__(
        self,
        submission_service: SubmissionService | None = None,
    ):
        self.submission_service = submission_service or SubmissionService()

    @staticmethod
    async def _answer_indicator_maps(session, form_id: UUID):
        question_rows = await session.execute(
            select(Question.id, Question.section_id)
            .join(Section, Section.id == Question.section_id)
            .where(Section.form_id == form_id)
        )
        field_rows = await session.execute(
            select(Field.id, Question.section_id)
            .join(FieldGroup, FieldGroup.id == Field.field_group_id)
            .join(CardTemplate, CardTemplate.id == FieldGroup.card_template_id)
            .join(Question, Question.id == CardTemplate.question_id)
            .join(Section, Section.id == Question.section_id)
            .where(Section.form_id == form_id)
        )
        return dict(question_rows.all()), dict(field_rows.all())

    async def create_submission(
        self,
        user_id: str,
        form_id: str,
        data: Any,
        as_draft: bool = False,
        expected_updated_at: datetime | None = None,
    ):
        async with SubmissionUoW() as uow:
            submission = await self.submission_service.process_submission(
                user_id=UUID(user_id) if isinstance(user_id, str) else user_id,
                form_id=UUID(form_id) if isinstance(form_id, str) else form_id,
                items=data,
                uow=uow,
                as_draft=as_draft,
                expected_updated_at=expected_updated_at,
            )
            return submission

    async def delete_submission(
        self, requester_id: UUID, submission_id: UUID, force: bool = False
    ) -> None:
        """
        Borra un radicado con todas sus respuestas (solo administradores). Si ya tiene
        calificaciones responde 409 salvo que se confirme con `force`, que también las borra.
        Las respuestas, tarjetas y resultados caen por ON DELETE CASCADE; las
        calificaciones no (su FK es SET NULL sobre una columna NOT NULL), por eso se borran aquí.
        """
        async with UnitOfWork() as uow:
            session = uow.session
            if not await is_admin(session, requester_id):
                raise SubmissionForbiddenError()
            if await session.get(Submission, submission_id) is None:
                raise SubmissionNotFoundError()

            grades = await session.scalar(
                select(func.count()).select_from(Grade).where(Grade.submission_id == submission_id)
            )
            if grades and not force:
                raise SubmissionHasGradesError()
            if grades:
                await session.execute(delete(Grade).where(Grade.submission_id == submission_id))
            await session.execute(delete(Submission).where(Submission.id == submission_id))

    # ------------------------------------------------------------------ lectura

    @staticmethod
    def _summary_query():
        """Radicados con su formulario, entidad, segmento, estado y conteos."""
        counts = (
            select(
                Answer.submission_id.label("sid"),
                func.count().filter(Answer.discriminator != "card").label("answers"),
                func.count().filter(Answer.discriminator == "card").label("cards"),
            )
            .where(Answer.card_entry_id.is_(None))
            .group_by(Answer.submission_id)
            .subquery()
        )
        # Las respuestas hijas de una tarjeta también cuentan como respuestas de campo.
        children = (
            select(
                Answer.submission_id.label("sid"),
                func.count().label("n"),
            )
            .where(Answer.card_entry_id.is_not(None))
            .group_by(Answer.submission_id)
            .subquery()
        )
        return (
            select(
                Submission,
                Form,
                Actor,
                SubmissionStatusType.code,
                func.coalesce(counts.c.answers, 0) + func.coalesce(children.c.n, 0),
                func.coalesce(counts.c.cards, 0),
            )
            .join(Form, Form.id == Submission.form_id)
            .join(Actor, Actor.id == Submission.actor_id)
            .join(SubmissionStatusType, SubmissionStatusType.id == Submission.status_id)
            .outerjoin(counts, counts.c.sid == Submission.id)
            .outerjoin(children, children.c.sid == Submission.id)
        )

    @staticmethod
    def _to_summary(row, segment_label: str | None) -> dict:
        submission, form, actor, status_code, n_answers, n_cards = row
        return dict(
            id=submission.id,
            form_id=form.id,
            form_code=form.code,
            form_label=form.label,
            actor_id=actor.id,
            actor_label=actor.label,
            actor_segment_label=segment_label,
            status=status_code,
            updated_at=submission.updated_at,
            answer_count=int(n_answers),
            card_count=int(n_cards),
        )

    @staticmethod
    async def _segment_labels(session, actor_ids: set[UUID]) -> dict[UUID, str]:
        from shared.models import ActorSegment

        if not actor_ids:
            return {}
        rows = await session.execute(
            select(Actor.id, ActorSegment.label)
            .join(ActorSegment, ActorSegment.id == Actor.actor_segment_id)
            .where(Actor.id.in_(actor_ids))
        )
        return {aid: label for aid, label in rows.all()}

    @staticmethod
    async def _user_actor_id(session, user_id: UUID) -> UUID | None:
        return await session.scalar(
            select(UserActorLink.actor_id)
            .where(UserActorLink.user_id == user_id)
            .order_by(UserActorLink.updated_at.desc())
        )

    async def list_submissions(self, requester_id: UUID) -> list[ResponseSubmissionSummary]:
        """Admin: todos los radicados. Entidad: los de su entidad."""
        async with UnitOfWork() as uow:
            session = uow.session
            query = self._summary_query().order_by(Submission.updated_at.desc())
            if not await is_admin(session, requester_id):
                actor_id = await self._user_actor_id(session, requester_id)
                if actor_id is None:
                    return []
                query = query.where(Submission.actor_id == actor_id)

            rows = (await session.execute(query)).all()
            segments = await self._segment_labels(session, {r[2].id for r in rows})
            return [
                ResponseSubmissionSummary(**self._to_summary(r, segments.get(r[2].id)))
                for r in rows
            ]

    async def get_submission(
        self, requester_id: UUID, submission_id: UUID
    ) -> ResponseSubmissionDetail:
        async with UnitOfWork() as uow:
            session = uow.session
            row = (
                await session.execute(
                    self._summary_query().where(Submission.id == submission_id)
                )
            ).first()
            if row is None:
                raise SubmissionNotFoundError()

            # Una entidad solo ve lo suyo; para el resto el radicado "no existe".
            if not await is_admin(session, requester_id):
                actor_id = await self._user_actor_id(session, requester_id)
                if actor_id != row[2].id:
                    raise SubmissionNotFoundError()

            segments = await self._segment_labels(session, {row[2].id})
            summary = self._to_summary(row, segments.get(row[2].id))

            poly = with_polymorphic(Answer, "*")
            answers = (
                (
                    await session.execute(
                        select(poly).where(poly.submission_id == submission_id)
                    )
                )
                .scalars()
                .all()
            )
            if not await is_admin(session, requester_id):
                requester_role_id = await session.scalar(
                    select(UserActorLink.resource_role_id).where(UserActorLink.user_id == requester_id)
                )
                requester_role = (
                    await session.scalar(select(ResourceRole.code).where(ResourceRole.id == requester_role_id))
                    if requester_role_id
                    else None
                )
                if requester_role == "editor":
                    allowed_indicators = set(
                        (
                            await session.scalars(
                                select(AssignmentIndicatorResponsibility.indicator_id)
                                .join(UserFormAssignment, UserFormAssignment.id == AssignmentIndicatorResponsibility.assignment_id)
                                .where(
                                    UserFormAssignment.form_id == row[1].id,
                                    AssignmentIndicatorResponsibility.user_id == requester_id,
                                )
                            )
                        ).all()
                    )
                    question_sections, field_sections = await self._answer_indicator_maps(session, row[1].id)
                    answers = [
                        answer
                        for answer in answers
                        if (
                            question_sections.get(answer.question_id)
                            if isinstance(answer, AnswerCardEntry)
                            else field_sections.get(answer.field_id)
                        ) in allowed_indicators
                    ]
            answer_authors = {
                aid: username
                for aid, username in (
                    await session.execute(
                        select(Answer.id, User.username)
                        .join(User, User.id == Answer.updated_by_user_id)
                        .where(Answer.id.in_([answer.id for answer in answers]))
                    )
                ).all()
            } if answers else {}

            field_ids = {a.field_id for a in answers}
            fields = {
                fid: (code, label, qid, qlabel)
                for fid, code, label, qid, qlabel in (
                    await session.execute(
                        select(Field.id, Field.code, Field.label, Question.id, Question.label)
                        .join(FieldGroup, FieldGroup.id == Field.field_group_id)
                        .join(CardTemplate, CardTemplate.id == FieldGroup.card_template_id)
                        .join(Question, Question.id == CardTemplate.question_id)
                        .where(Field.id.in_(field_ids))
                    )
                ).all()
            }

            multi_ids = [a.id for a in answers if isinstance(a, AnswerMultiChoice)]
            multi: dict[UUID, list[UUID]] = {}
            if multi_ids:
                for aid, cid in (
                    await session.execute(
                        select(
                            MultiChoiceOptionLink.multi_choice_answer_id,
                            MultiChoiceOptionLink.choice_id,
                        ).where(MultiChoiceOptionLink.multi_choice_answer_id.in_(multi_ids))
                    )
                ).all():
                    multi.setdefault(aid, []).append(cid)

            choice_ids = {a.value_id for a in answers if isinstance(a, AnswerSingleChoice)}
            choice_ids.update(c for cs in multi.values() for c in cs)
            choices = (
                {
                    cid: label
                    for cid, label in (
                        await session.execute(
                            select(FieldChoice.id, FieldChoice.label).where(
                                FieldChoice.id.in_(choice_ids)
                            )
                        )
                    ).all()
                }
                if choice_ids
                else {}
            )

            file_ids = {a.value_id for a in answers if isinstance(a, AnswerFile) and a.value_id}
            files = (
                {
                    fid: (name, fhash, int(size), mime_type)
                    for fid, name, fhash, size, mime_type in (
                        await session.execute(
                            select(File.id, File.filename, File.filehash, File.filesize, FileType.mime_type)
                            .outerjoin(FileType, FileType.id == File.file_type_id)
                            .where(File.id.in_(file_ids))
                        )
                    ).all()
                }
                if file_ids
                else {}
            )

            choice_answer_ids = [
                a.id
                for a in answers
                if isinstance(a, (AnswerSingleChoice, AnswerMultiChoice))
            ]
            choice_texts = await AnswerRepository(session).list_choice_texts(
                choice_answer_ids
            )

            def convert(a: Answer) -> ResponseAnswerOut:
                code, label, qid, qlabel = fields[a.field_id]
                value: Any
                display: str
                other_text: str | None = None
                other_texts: dict[UUID, str] | None = None
                file_refs: list[ResponseFileRefOut] | None = None
                if isinstance(a, AnswerBoolean):
                    value, display = a.value, "Sí" if a.value else "No"
                elif isinstance(a, AnswerNumeric):
                    value = float(a.value) if isinstance(a.value, Decimal) else a.value
                    display = f"{a.value:f}".rstrip("0").rstrip(".") if isinstance(a.value, Decimal) else str(a.value)
                elif isinstance(a, AnswerDate):
                    value = a.value.isoformat() if isinstance(a.value, date) else a.value
                    display = str(value or "")
                elif isinstance(a, AnswerSingleChoice):
                    value = a.value_id
                    base_label = choices.get(a.value_id, "")
                    other_text = choice_texts.get(a.id, {}).get(a.value_id)
                    display = f"{base_label}: {other_text}" if other_text else base_label
                elif isinstance(a, AnswerMultiChoice):
                    ids = multi.get(a.id, [])
                    txts = choice_texts.get(a.id, {})
                    other_texts = txts or None
                    value = ids
                    display = ", ".join(
                        f"{choices.get(i, '')}: {txts[i]}" if i in txts else choices.get(i, "")
                        for i in ids
                    )
                elif isinstance(a, AnswerFile):
                    fname, fhash, size, mime_type = files.get(a.value_id, ("", None, None, None)) if a.value_id else ("", None, None, None)
                    value, display = a.value_id, fname
                    if a.value_id:
                        file_refs = [ResponseFileRefOut(id=a.value_id, filename=fname, filehash=fhash, size=size, mime_type=mime_type)]
                elif isinstance(a, AnswerText):
                    value, display = a.value, a.value
                else:  # pragma: no cover - tipos futuros
                    value, display = None, ""
                return ResponseAnswerOut(
                    field_id=a.field_id,
                    field_code=code,
                    field_label=label,
                    question_id=qid,
                    question_label=qlabel,
                    updated_at=a.updated_at,
                    updated_by_name=answer_authors.get(a.id),
                    type=a.discriminator,
                    value=value,
                    display=display,
                    other_text=other_text,
                    other_texts=other_texts,
                    files=file_refs,
                )

            def collect_answers(raw_list: list[Answer]) -> list[ResponseAnswerOut]:
                out: list[ResponseAnswerOut] = []
                file_idx: dict[UUID, int] = {}
                for a in raw_list:
                    converted = convert(a)
                    if isinstance(a, AnswerFile):
                        existing_pos = file_idx.get(a.field_id)
                        if existing_pos is not None:
                            prev = out[existing_pos]
                            merged_files = list(prev.files or []) + list(converted.files or [])
                            ids = [f.id for f in merged_files]
                            out[existing_pos] = prev.model_copy(
                                update={
                                    "value": ids[0] if len(ids) == 1 else ids,
                                    "display": ", ".join(f.filename for f in merged_files if f.filename),
                                    "files": merged_files or None,
                                }
                            )
                            continue
                        file_idx[a.field_id] = len(out)
                    out.append(converted)
                return out

            top = collect_answers(
                [
                    a
                    for a in answers
                    if a.card_entry_id is None and not isinstance(a, AnswerCardEntry)
                ]
            )
            children_raw: dict[UUID, list[Answer]] = {}
            for a in answers:
                if a.card_entry_id is not None:
                    children_raw.setdefault(a.card_entry_id, []).append(a)
            children: dict[UUID, list[ResponseAnswerOut]] = {
                cid: collect_answers(alist) for cid, alist in children_raw.items()
            }

            qlabels = {v[2]: v[3] for v in fields.values()}
            titles = {
                x.id: x.title for x in answers if isinstance(x, AnswerCardEntry)
            }
            cards = [
                ResponseCardOut(
                    parent_id=a.parent_entry_id,
                    parent_title=titles.get(a.parent_entry_id),
                    id=a.id,
                    question_id=a.question_id,
                    question_label=qlabels.get(a.question_id, ""),
                    card_template_id=a.card_template_id,
                    title=a.title,
                    card_index=a.card_index,
                    answers=children.get(a.id, []),
                )
                for a in sorted(
                    (x for x in answers if isinstance(x, AnswerCardEntry)),
                    key=lambda x: (str(x.question_id), x.card_index),
                )
            ]
            return ResponseSubmissionDetail(**summary, answers=top, cards=cards)
