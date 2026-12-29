from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from shared.enums import SubmissionStatusesEnum
from shared.models import (
    Answer,
    CardTemplate,
    AnswerCardEntry,
    AssignmentIndicatorResponsibility,
    Field,
    FieldChoice,
    FieldGroup,
    FieldRule,
    FieldType,
    File,
    FieldDependency,
    Question,
    QuestionLoopReference,
    ResourceRole,
    RuleType,
    Section,
    Submission,
    UserFormAssignment,
)

from domain.factories.answer_factory import AnswerFactory
from domain.services.errors import (
    SubmissionActorMissingError,
    SubmissionAlreadySubmittedError,
    SubmissionConflictError,
    SubmissionFormNotFoundError,
    SubmissionInvalidError,
    SubmissionScopeError,
)
from domain.services.numeric_rules import numeric_range_error, numeric_spec
from infrastructure.uow.Submission import SubmissionUoW
from schemas.submissions import CardEntryAnswerIn, SubmissionItemIn


class SubmissionService:
    async def _responsible_indicators(
        self, uow: SubmissionUoW, user_id: UUID, form_id: UUID, resource_role_id: UUID | None
    ) -> set[UUID] | None:
        session = uow.session
        role_code = (
            await session.scalar(select(ResourceRole.code).where(ResourceRole.id == resource_role_id))
            if resource_role_id
            else None
        )
        if role_code == "owner":
            return None
        if role_code != "editor":
            raise SubmissionScopeError()
        return set(
            (
                await session.scalars(
                    select(AssignmentIndicatorResponsibility.indicator_id)
                    .join(UserFormAssignment, UserFormAssignment.id == AssignmentIndicatorResponsibility.assignment_id)
                    .where(
                        UserFormAssignment.form_id == form_id,
                        AssignmentIndicatorResponsibility.user_id == user_id,
                    )
                )
            ).all()
        )

    @staticmethod
    async def _question_and_field_indicators(uow: SubmissionUoW, form_id: UUID):
        question_rows = await uow.session.execute(
            select(Question.id, Question.section_id)
            .join(Section, Section.id == Question.section_id)
            .where(Section.form_id == form_id)
        )
        field_rows = await uow.session.execute(
            select(Field.id, Question.section_id)
            .join(FieldGroup, FieldGroup.id == Field.field_group_id)
            .join(CardTemplate, CardTemplate.id == FieldGroup.card_template_id)
            .join(Question, Question.id == CardTemplate.question_id)
            .join(Section, Section.id == Question.section_id)
            .where(Section.form_id == form_id)
        )
        return dict(question_rows.all()), dict(field_rows.all())

    async def _validate_editor_scope(
        self,
        uow: SubmissionUoW,
        form_id: UUID,
        items: list[SubmissionItemIn],
        allowed_indicators: set[UUID],
    ) -> None:
        question_indicators, field_indicators = await self._question_and_field_indicators(uow, form_id)
        for item in items:
            if isinstance(item, CardEntryAnswerIn):
                in_scope = question_indicators.get(item.question_id) in allowed_indicators
                in_scope = in_scope and all(
                    field_indicators.get(child.field_id) in allowed_indicators for child in item.answers
                )
            else:
                in_scope = field_indicators.get(item.field_id) in allowed_indicators
            if not in_scope:
                raise SubmissionScopeError()

    async def _preserve_unassigned_answers(
        self,
        uow: SubmissionUoW,
        previous_id: UUID,
        submission: Submission,
        form_id: UUID,
        allowed_indicators: set[UUID],
    ) -> Submission | None:
        previous = await uow.session.scalar(
            select(Submission)
            .options(selectinload(Submission.answers))
            .where(Submission.id == previous_id)
            .with_for_update()
        )
        if previous is None:
            return None
        question_indicators, field_indicators = await self._question_and_field_indicators(uow, form_id)
        for answer in list(previous.answers):
            indicator_id = (
                question_indicators.get(answer.question_id)
                if isinstance(answer, AnswerCardEntry)
                else field_indicators.get(answer.field_id)
            )
            if indicator_id not in allowed_indicators:
                answer.submission = submission
        return previous

    async def process_submission(
        self,
        user_id: UUID,
        form_id: UUID,
        items: list[SubmissionItemIn],
        uow: SubmissionUoW,
        as_draft: bool = False,
        expected_updated_at: datetime | None = None,
    ) -> Submission:
        """
        Valida las respuestas contra el formulario y las guarda como radicado de la
        entidad del usuario. Un borrador anterior de la misma entidad y formulario se
        reemplaza; si ya hay un envío definitivo se rechaza (409).
        """
        if await uow.forms.get_by_id(form_id) is None:
            raise SubmissionFormNotFoundError()

        actor_link = await uow.user_actor_links.get_by_user_id(user_id)
        if not actor_link:
            raise SubmissionActorMissingError()

        status_code = (
            SubmissionStatusesEnum.DRAFT.code
            if as_draft
            else SubmissionStatusesEnum.SUBMITTED.code
        )
        status = await uow.submissions.get_status_by_code(status_code)
        if not status:
            raise ValueError(f"Submission status '{status_code}' not found in database.")

        await self._validate(
            uow,
            form_id,
            items,
            actor_id=actor_link.actor_id,
            user_id=user_id,
            as_draft=as_draft,
        )
        allowed_indicators = await self._responsible_indicators(
            uow, user_id, form_id, actor_link.resource_role_id
        )
        if allowed_indicators is not None:
            if not as_draft:
                raise SubmissionScopeError()
            await self._validate_editor_scope(uow, form_id, items, allowed_indicators)

        # Un borrador previo se reemplaza; un envío definitivo no se puede pisar.
        previous_submissions = await uow.submissions.list_for_actor_form(
            actor_link.actor_id,
            form_id,
            for_update=expected_updated_at is not None or allowed_indicators is not None,
        )
        drafts = [
            previous
            for previous, previous_code in previous_submissions
            if previous_code == SubmissionStatusesEnum.DRAFT.code
        ]
        if expected_updated_at is not None and (
            len(drafts) != 1 or drafts[0].updated_at != expected_updated_at
        ):
            raise SubmissionConflictError()
        submission = self.build_submission(actor_link.actor_id, form_id, status.id, items, user_id=user_id)
        if allowed_indicators is not None and drafts:
            await self._preserve_unassigned_answers(
                uow, drafts[0].id, submission, form_id, allowed_indicators
            )
        for previous, previous_code in previous_submissions:
            if previous_code != SubmissionStatusesEnum.DRAFT.code:
                raise SubmissionAlreadySubmittedError()
            await uow.session.delete(previous)
        await uow.session.flush()

        uow.submissions.add(submission)
        await uow.session.flush()
        return submission

    def build_submission(
        self,
        actor_id: UUID,
        form_id: UUID,
        status_id: UUID,
        items: list[SubmissionItemIn],
        user_id: UUID | None = None,
    ) -> Submission:
        """Arma el radicado (sin guardarlo) con sus respuestas, tarjetas y vínculos."""
        submission = Submission(actor_id=actor_id, form_id=form_id, status_id=status_id)
        # Las tarjetas hijas se insertan después de su padre (FK parent_entry_id).
        created: dict[str, AnswerCardEntry] = {}
        for item in self._parents_first(items):
            if isinstance(item, CardEntryAnswerIn):
                answer = AnswerFactory.create_answer(item)
                answer.updated_by_user_id = user_id
                answer.submission = submission
                submission.answers.append(answer)
                answer.id = uuid4()
                if item.ref:
                    created[item.ref] = answer  # type: ignore[assignment]
                if item.parent_ref:
                    answer.parent_entry_id = created[item.parent_ref].id  # type: ignore[attr-defined]
                for child_item in item.answers:
                    for child in AnswerFactory.create_answers(child_item):
                        child.updated_by_user_id = user_id
                        child.submission = submission
                        child.card_entry = answer  # type: ignore[assignment]
                        submission.answers.append(child)
            else:
                for answer in AnswerFactory.create_answers(item):
                    answer.updated_by_user_id = user_id
                    answer.submission = submission
                    submission.answers.append(answer)
        return submission

    @staticmethod
    def _parents_first(items: list[SubmissionItemIn]) -> list[SubmissionItemIn]:
        """Ordena para que cada tarjeta venga después de la tarjeta de la que cuelga."""
        by_ref = {i.ref: i for i in items if isinstance(i, CardEntryAnswerIn) and i.ref}

        def depth(item) -> int:
            d, node, seen = 0, item, set()
            while isinstance(node, CardEntryAnswerIn) and node.parent_ref:
                if node.parent_ref in seen:
                    break
                seen.add(node.parent_ref)
                node = by_ref.get(node.parent_ref)
                d += 1
            return d

        return sorted(items, key=depth)  # sorted es estable: conserva el orden entre iguales

    # ------------------------------------------------------------------ validation

    async def _validate(
        self,
        uow: SubmissionUoW,
        form_id: UUID,
        items: list[SubmissionItemIn],
        *,
        actor_id: UUID,
        user_id: UUID,
        as_draft: bool = False,
    ) -> None:
        """Todos los ids deben existir y pertenecer al formulario; el tipo debe coincidir."""
        session = uow.session

        flat: list = []
        card_question: dict[int, UUID] = {}  # id(item) -> question_id de su tarjeta
        card_title: dict[int, str] = {}  # id(item) -> nombre de su tarjeta (para los mensajes)
        for item in items:
            flat.append(item)
            if isinstance(item, CardEntryAnswerIn):
                for child in item.answers:
                    flat.append(child)
                    card_question[id(child)] = item.question_id
                    card_title[id(child)] = item.title

        field_ids = {i.field_id for i in flat}
        rows = (
            await session.execute(
                select(Field.id, FieldType.code, Question.id, CardTemplate.id)
                .join(FieldType, FieldType.id == Field.field_type_id)
                .join(FieldGroup, FieldGroup.id == Field.field_group_id)
                .join(CardTemplate, CardTemplate.id == FieldGroup.card_template_id)
                .join(Question, Question.id == CardTemplate.question_id)
                .join(Section, Section.id == Question.section_id)
                .where(Section.form_id == form_id, Field.id.in_(field_ids))
            )
        ).all()
        known = {fid: (code, qid, tid) for fid, code, qid, tid in rows}

        missing = field_ids - known.keys()
        if missing:
            raise SubmissionInvalidError(
                f"Fields not found in this form: {sorted(str(m) for m in missing)}"
            )

        choice_ids: set[UUID] = set()
        file_refs: list[tuple[UUID, UUID]] = []
        file_counts: list[tuple[UUID, int]] = []
        multi_file_groups: list[list[UUID]] = []
        for it in flat:
            if isinstance(it, CardEntryAnswerIn):
                continue
            expected = known[it.field_id][0]
            if it.type != expected:
                raise SubmissionInvalidError(
                    f"Field {it.field_id} is '{expected}' but the answer is '{it.type}'."
                )
            qid = card_question.get(id(it))
            if qid is not None and known[it.field_id][1] != qid:
                raise SubmissionInvalidError(
                    f"Field {it.field_id} does not belong to question {qid}."
                )
            if it.type == "single_choice":
                choice_ids.add(it.value)
            elif it.type == "multi_choice":
                choice_ids.update(it.value)
            elif it.type == "file" and it.value is not None:
                raw_ids = it.value if isinstance(it.value, list) else [it.value]
                unique_file_ids = list(dict.fromkeys(raw_ids))
                if unique_file_ids:
                    file_counts.append((it.field_id, len(unique_file_ids)))
                    if len(unique_file_ids) > 1:
                        multi_file_groups.append(unique_file_ids)
                    for fid in unique_file_ids:
                        file_refs.append((fid, it.field_id))

        if not as_draft:
            # El borrador guarda lo escrito tal cual; las reglas se exigen al radicar.
            await self._validate_numeric_ranges(session, flat, card_title)

        for it in flat:
            if isinstance(it, CardEntryAnswerIn):
                _, qid, tid = known[it.field_id]
                if it.question_id != qid or it.card_template_id != tid:
                    raise SubmissionInvalidError(
                        f"Card '{it.title}' does not match its question/template."
                    )

        if choice_ids:
            loaded_choices = (
                await session.execute(
                    select(FieldChoice)
                    .options(selectinload(FieldChoice.text_input))
                    .where(FieldChoice.id.in_(choice_ids))
                )
            ).scalars().all()
            choice_map = {c.id: c for c in loaded_choices}
            for it in flat:
                item_type = getattr(it, "type", None)
                if item_type == "single_choice":
                    choice = choice_map.get(it.value)
                    if choice is None or choice.field_id != it.field_id:
                        raise SubmissionInvalidError(
                            f"Choice {it.value} is not an option of field {it.field_id}."
                        )
                    txt = (it.other_text or "").strip()
                    if txt and choice.text_input is None:
                        raise SubmissionInvalidError(
                            f"Choice {it.value} does not allow free text."
                        )
                    if txt and choice.text_input and choice.text_input.max_length is not None:
                        if len(txt) > choice.text_input.max_length:
                            raise SubmissionInvalidError(
                                f"Text for choice {it.value} exceeds max length of {choice.text_input.max_length}."
                            )
                    if not as_draft and choice.text_input and choice.text_input.is_required and not txt:
                        raise SubmissionInvalidError(
                            f"Choice '{choice.label}' requires specifying text."
                        )
                elif item_type == "multi_choice":
                    chosen_set = set(it.value)
                    field_max = await session.scalar(
                        select(Field.max_choices).where(Field.id == it.field_id)
                    )
                    if field_max is not None and len(chosen_set) > field_max:
                        raise SubmissionInvalidError(
                            f"Field {it.field_id} allows at most {field_max} choice(s), got {len(chosen_set)}."
                        )
                    for cid in chosen_set:
                        choice = choice_map.get(cid)
                        if choice is None or choice.field_id != it.field_id:
                            raise SubmissionInvalidError(
                                f"Choice {cid} is not an option of field {it.field_id}."
                            )
                    exclusive = [choice_map[c] for c in chosen_set if choice_map[c].is_exclusive]
                    if exclusive and len(chosen_set) > 1:
                        raise SubmissionInvalidError(
                            f"La opción «{exclusive[0].label}» es excluyente: no puede combinarse con otras opciones."
                        )
                    other_texts = it.other_texts or {}
                    for cid, raw_txt in other_texts.items():
                        if cid not in chosen_set:
                            raise SubmissionInvalidError(
                                f"Text provided for unselected choice {cid}."
                            )
                        txt = (raw_txt or "").strip()
                        if not txt:
                            continue
                        choice = choice_map[cid]
                        if choice.text_input is None:
                            raise SubmissionInvalidError(
                                f"Choice {cid} does not allow free text."
                            )
                        if choice.text_input.max_length is not None and len(txt) > choice.text_input.max_length:
                            raise SubmissionInvalidError(
                                f"Text for choice {cid} exceeds max length of {choice.text_input.max_length}."
                            )
                    if not as_draft:
                        for cid in chosen_set:
                            choice = choice_map[cid]
                            if choice.text_input and choice.text_input.is_required:
                                if not (other_texts.get(cid) or "").strip():
                                    raise SubmissionInvalidError(
                                        f"Choice '{choice.label}' requires specifying text."
                                    )

        if file_counts:
            file_field_ids = {fid for fid, _ in file_counts}
            max_files_rows = (
                await session.execute(
                    select(FieldRule.field_id, FieldRule.rule_value)
                    .join(RuleType, RuleType.id == FieldRule.rule_type_id)
                    .where(
                        FieldRule.field_id.in_(file_field_ids),
                        RuleType.code == "max_files",
                    )
                )
            ).all()
            max_files_map = {
                fid: int(val)
                for fid, val in max_files_rows
                if val and val.isdigit() and int(val) >= 1
            }
            for field_id, count in file_counts:
                limit = max_files_map.get(field_id, 1)
                if count > limit:
                    raise SubmissionInvalidError(
                        f"Field {field_id} allows at most {limit} file(s), got {count}."
                    )

        if file_refs:
            ref_ids = {fid for fid, _ in file_refs}
            loaded_files = (
                await session.execute(select(File).where(File.id.in_(ref_ids)))
            ).scalars().all()
            file_map = {f.id: f for f in loaded_files}
            for fid, expected_field_id in file_refs:
                f_row = file_map.get(fid)
                if f_row is None:
                    raise SubmissionInvalidError("A referenced file does not exist.")
                if f_row.actor_id is not None:
                    if f_row.actor_id != actor_id:
                        raise SubmissionInvalidError(
                            "A referenced file does not belong to this entity."
                        )
                elif f_row.uploaded_by_user_id != user_id:
                    raise SubmissionInvalidError(
                        "A referenced file does not belong to this entity."
                    )
                if f_row.field_id is not None and f_row.field_id != expected_field_id:
                    raise SubmissionInvalidError(
                        "A referenced file does not belong to this field."
                    )

            for group_ids in multi_file_groups:
                seen_hashes: set[str] = set()
                for fid in group_ids:
                    f_row = file_map.get(fid)
                    fhash = (getattr(f_row, "filehash", None) or "").strip().lower()
                    if not fhash:
                        continue
                    if fhash in seen_hashes:
                        raise SubmissionInvalidError(
                            "No se puede adjuntar el mismo archivo más de una vez en el mismo campo."
                        )
                    seen_hashes.add(fhash)

        await self._validate_links(uow, form_id, items, as_draft=as_draft)

    @staticmethod
    async def _validate_numeric_ranges(session, flat: list, card_title: dict[int, str]) -> None:
        """
        Mínimo y máximo de los campos numéricos (HU-31). Reúne todas las infracciones en un solo
        422 para que la entidad las vea juntas, con el nombre del campo y, si aplica, de la ficha.
        """
        numeric = [it for it in flat if getattr(it, "type", None) == "numeric"]
        if not numeric:
            return
        field_ids = {it.field_id for it in numeric}
        labels = dict(
            (await session.execute(select(Field.id, Field.label).where(Field.id.in_(field_ids)))).all()
        )
        rules: dict[UUID, dict[str, str | None]] = {fid: {} for fid in field_ids}
        for fid, code, value in (
            await session.execute(
                select(FieldRule.field_id, RuleType.code, FieldRule.rule_value)
                .join(RuleType, RuleType.id == FieldRule.rule_type_id)
                .where(
                    FieldRule.field_id.in_(field_ids),
                    RuleType.code.in_(("min_value", "max_value", "unit", "numeric_kind", "decimals")),
                )
            )
        ).all():
            rules[fid][code] = value

        problems: list[str] = []
        for it in numeric:
            minimum, maximum, unit, kind, decimals = numeric_spec(rules[it.field_id])
            msg = numeric_range_error(
                labels.get(it.field_id, str(it.field_id)), it.value, minimum, maximum, unit, kind, decimals
            )
            if msg:
                title = card_title.get(id(it))
                problems.append(f"{msg[:-1]} (ficha «{title}»)." if title else msg)
        if problems:
            shown = problems[:10]
            more = len(problems) - len(shown)
            raise SubmissionInvalidError(
                " ".join(shown) + (f" Y {more} dato(s) más fuera de rango." if more else "")
            )

    @staticmethod
    def _validate_loop_entries(questions, cards_by_q, dep_question_ids) -> None:
        """
        Mínimo y máximo de registros de las preguntas bucle (HU-33). El máximo se exige siempre.
        El mínimo (por defecto 1 si la pregunta es obligatoria, si no 0) solo se exige en preguntas
        que no dependen de otra respuesta ni de un origen, porque el servidor no sabe si están activas;
        el portal sí lo evalúa para esas.
        """
        problems: list[str] = []
        for q in questions:
            tpl = getattr(q, "card_template", None)
            if not getattr(q, "is_loop", False) or tpl is None:
                continue
            count = len(cards_by_q.get(q.id, []))
            if tpl.max_entries is not None and count > tpl.max_entries:
                problems.append(f"«{q.label}» admite máximo {tpl.max_entries} registro(s) y se enviaron {count}.")
            gated = bool(q.loop_references) or q.source_question_id is not None or q.id in dep_question_ids
            minimum = tpl.min_entries if tpl.min_entries is not None else (1 if q.required else 0)
            if not gated and count < minimum:
                problems.append(f"«{q.label}» requiere al menos {minimum} registro(s) y se enviaron {count}.")
        if problems:
            raise SubmissionInvalidError(" ".join(problems))

    async def _validate_links(
        self,
        uow: SubmissionUoW,
        form_id: UUID,
        items: list[SubmissionItemIn],
        *,
        as_draft: bool = False,
    ) -> None:
        """
        Valida referencias entre tarjetas bucle (`QuestionLoopReference` / `source_question_id`),
        condiciones por campo interno (HU-09) y obligatoriedad de preguntas origen (HU-01).
        """
        cards = [i for i in items if isinstance(i, CardEntryAnswerIn)]
        if not cards and as_draft:
            return
        refs: dict[str, CardEntryAnswerIn] = {}
        for c in cards:
            if c.ref:
                if c.ref in refs:
                    raise SubmissionInvalidError(f"Card reference '{c.ref}' is repeated.")
                refs[c.ref] = c

        questions = (
            await uow.session.execute(
                select(Question)
                .join(Section, Section.id == Question.section_id)
                .options(selectinload(Question.loop_references), selectinload(Question.card_template))
                .where(Section.form_id == form_id)
            )
        ).scalars().all()
        q_map = {q.id: q for q in questions}

        for c in cards:
            q = q_map.get(c.question_id)
            loop_refs = list(q.loop_references) if q else []
            allowed: dict[UUID, QuestionLoopReference | None] = {
                r.source_question_id: r for r in loop_refs
            }
            if not allowed and q and q.source_question_id is not None:
                allowed[q.source_question_id] = None

            if not allowed:
                if c.parent_ref:
                    raise SubmissionInvalidError(
                        f"Card '{c.title}' cannot hang from another card: its question has no source question."
                    )
                continue

            parent = refs.get(c.parent_ref) if c.parent_ref else None
            if parent is None:
                raise SubmissionInvalidError(
                    f"Card '{c.title}' must reference a card (`parent_ref`) of a configured source question."
                )
            if parent.question_id not in allowed:
                raise SubmissionInvalidError(
                    f"Card '{c.title}' references a card that is not from its source questions."
                )

            ref_rule = allowed[parent.question_id]
            if ref_rule is not None and ref_rule.condition_field_id is not None:
                cond_ans = next(
                    (it for it in parent.answers if it.field_id == ref_rule.condition_field_id),
                    None,
                )
                matched = False
                if cond_ans is not None:
                    if ref_rule.condition_choice_id is not None:
                        matched = getattr(cond_ans, "value", None) == ref_rule.condition_choice_id
                    elif ref_rule.condition_value is not None:
                        val = getattr(cond_ans, "value", None)
                        matched = str(val).lower() == ref_rule.condition_value.lower()
                    else:
                        matched = True
                if not matched:
                    raise SubmissionInvalidError(
                        f"Card '{c.title}' references a source card that does not satisfy the configured condition."
                    )

        if not as_draft:
            cards_by_q: dict[UUID, list[CardEntryAnswerIn]] = {}
            for c in cards:
                cards_by_q.setdefault(c.question_id, []).append(c)

            # Check if a required source loop referenced by another loop has 0 cards
            # (skipping sources that are themselves conditionally hidden by FieldDependency)
            dep_question_ids = set(
                (
                    await uow.session.execute(
                        select(CardTemplate.question_id)
                        .join(FieldGroup, FieldGroup.card_template_id == CardTemplate.id)
                        .join(Field, Field.field_group_id == FieldGroup.id)
                        .join(FieldDependency, FieldDependency.target_field_id == Field.id)
                    )
                ).scalars().all()
            )
            self._validate_loop_entries(questions, cards_by_q, dep_question_ids)
            for q in questions:
                ref_source_ids = [r.source_question_id for r in q.loop_references]
                if not ref_source_ids and q.source_question_id is not None:
                    ref_source_ids = [q.source_question_id]
                for src_id in ref_source_ids:
                    src_q = q_map.get(src_id)
                    if (
                        src_q is not None
                        and src_q.required
                        and src_q.id not in dep_question_ids
                        and len(cards_by_q.get(src_id, [])) == 0
                    ):
                        raise SubmissionInvalidError(
                            f"Debe registrar al menos una ficha en la pregunta origen obligatoria '{src_q.label}'."
                        )
