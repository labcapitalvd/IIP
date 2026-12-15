from datetime import datetime, timezone
from decimal import Decimal
import mimetypes
import re
from uuid import UUID, uuid4

from shared.enums import RuleTypesEnum
from shared.utils import getLogger
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from shared.models import (
    CardTemplate,
    Criterion,
    Field,
    FieldChoice,
    FieldChoiceTextInput,
    FieldDependency,
    FieldGroup,
    FieldRule,
    RuleType,
    FileType,
    Form,
    FormResult,
    Question,
    QuestionLoopReference,
    Section,
    Submission,
    SystemRole,
    UserSystemRoleLink,
)

from infrastructure.uow import FormDesignUoW
from schemas.forms import (
    CreateCardTemplateRequest,
    CreateFieldChoiceRequest,
    CreateFieldGroupRequest,
    CreateFieldRequest,
    CreateFormRequest,
    CreateQuestionRequest,
    CreateSectionRequest,
    QuestionLoopReferenceRequest,
)

from .errors import (
    FieldTypeNotFoundError,
    FormAlreadyExistsError,
    FormForbiddenError,
    FormHierarchyError,
    FormHasSubmissionsError,
    FormNotFoundError,
    InvalidFileFieldError,
    InvalidNumericFieldError,
    FormStructureConflictError,
    InvalidFieldTypeReferenceError,
    QuestionDependencyError,
    QuestionSourceError,
    FormEditionClosedError,
    RelationalOperatorNotFoundError,
    SectionTypeNotFoundError,
)


logger = getLogger(__name__)


class FormService:
    """
    Domain service para la creación y gestión de formularios.
    Construye el árbol Form -> Section(*) -> Question -> CardTemplate ->
    FieldGroup -> Field -> FieldChoice en memoria y deja que las relaciones de
    SQLAlchemy (cascade="save-update") persistan todo el grafo en una sola
    transacción cuando la Unit of Work hace commit.
    """

    async def create_form(self, uow: FormDesignUoW, form_data: CreateFormRequest) -> Form:
        self._validate_hierarchy(form_data)
        if await uow.forms.get_by_code(code=form_data.code):
            raise FormAlreadyExistsError(f"Form code '{form_data.code}' already exists.")

        # Explicit id so nested child sections (not reachable via form.sections)
        # can also carry `form_id`.
        pending: list = []
        criteria: list = []
        form = Form(
            id=uuid4(),
            code=form_data.code,
            label=form_data.label,
            description=form_data.description,
            year=form_data.year,
            version=form_data.version,
            is_active=form_data.is_active,
        )

        for section_data in form_data.sections:
            form.sections.append(
                await self._build_section(uow, section_data, form.id, pending, criteria, depth=0)
            )

        uow.forms.add(form)

        try:
            await uow.session.flush()
            await self._create_dependencies(uow, pending, criteria)
            self._create_criteria(uow, criteria)
            self._link_sources(uow, criteria)
            await uow.session.flush()
        except IntegrityError as e:
            logger.error(f"Form creation integrity error: {e.orig}")
            raise FormStructureConflictError(
                "Could not save the form: duplicate codes within the same "
                "section/question/group, or a reference to a non-existent record."
            ) from e

        return form

    async def has_submissions(self, uow: FormDesignUoW, form_id: UUID) -> bool:
        count = await uow.session.scalar(
            select(func.count()).select_from(Submission).where(Submission.form_id == form_id)
        )
        return bool(count)

    async def get_status(self, uow: FormDesignUoW, *, code: str) -> tuple[Form, bool]:
        form = await uow.forms.get_by_code(code=code)
        if not form:
            raise FormNotFoundError(f"Form '{code}' not found in the backend.")
        return form, await self.has_submissions(uow, form.id)

    async def list_file_types(self, uow: FormDesignUoW) -> list[FileType]:
        return await uow.file_types.list_all()

    async def list_forms(self, uow: FormDesignUoW) -> list[tuple[Form, bool]]:
        return await uow.forms.list_with_submission_flag()

    async def get_form_tree(
        self, uow: FormDesignUoW, form_id: UUID
    ) -> tuple[Form, bool, list[Section]]:
        """Formulario, si tiene respuestas, y todas sus secciones en plano (anidar por `parent_id`)."""
        form = await uow.forms.get_by_id(form_id)
        if not form:
            raise FormNotFoundError(f"Form '{form_id}' not found.")
        sections = await uow.forms.list_sections_tree(form.id)
        return form, await self.has_submissions(uow, form.id), sections

    async def delete_form(self, uow: FormDesignUoW, form_id: UUID, user_id: UUID) -> None:
        """Borra un formulario sin respuestas. Solo administradores."""
        is_admin = await uow.session.scalar(
            select(func.count())
            .select_from(UserSystemRoleLink)
            .join(SystemRole, SystemRole.id == UserSystemRoleLink.system_role_id)
            .where(UserSystemRoleLink.user_id == user_id, SystemRole.code == "admin")
        )
        if not is_admin:
            raise FormForbiddenError()

        form = await uow.forms.get_by_id(form_id)
        if not form:
            raise FormNotFoundError(f"Form '{form_id}' not found.")
        if await self.has_submissions(uow, form.id):
            raise FormHasSubmissionsError(
                "This form already has submissions, so it can no longer be deleted."
            )
        if await uow.session.scalar(
            select(func.count()).select_from(FormResult).where(FormResult.form_id == form.id)
        ):
            raise FormHasSubmissionsError(
                "This form already has historical results loaded, so it can no longer be deleted."
            )

        # Mismo orden que update_form: preguntas, luego secciones (su FK al
        # formulario no tiene cascade), y por último el formulario. Las
        # asignaciones (links.user_form_assignments) caen por ON DELETE CASCADE.
        form_sections = select(Section.id).where(Section.form_id == form.id)
        await uow.session.execute(delete(Question).where(Question.section_id.in_(form_sections)))
        await uow.session.execute(delete(Section).where(Section.form_id == form.id))
        await uow.session.execute(delete(Form).where(Form.id == form.id))

    async def update_form(
        self, uow: FormDesignUoW, form_id: UUID, form_data: CreateFormRequest
    ) -> Form:
        """
        Reemplaza la estructura completa del formulario. Solo se permite mientras
        el formulario no tenga respuestas: de lo contrario se perderían o
        quedarían inconsistentes.
        """
        self._validate_hierarchy(form_data)
        form = await uow.forms.get_by_id(form_id)
        if not form:
            raise FormNotFoundError(f"Form '{form_id}' not found.")

        if form.edition_closed_at is not None:
            raise FormEditionClosedError()
        if await self.has_submissions(uow, form.id):
            raise FormHasSubmissionsError(
                "This form already has submissions, so it can no longer be modified."
            )

        if form_data.code != form.code:
            other = await uow.forms.get_by_code(code=form_data.code)
            if other and other.id != form.id:
                raise FormAlreadyExistsError(f"Form code '{form_data.code}' already exists.")

        # Questions reference sections with ON DELETE SET NULL, so they must go first;
        # their card templates, fields, choices, rules, dependencies and criteria cascade.
        form_sections = select(Section.id).where(Section.form_id == form.id)
        await uow.session.execute(delete(Question).where(Question.section_id.in_(form_sections)))
        await uow.session.execute(delete(Section).where(Section.form_id == form.id))

        form.code = form_data.code
        form.label = form_data.label
        form.description = form_data.description
        form.year = form_data.year
        form.version = form_data.version
        form.is_active = form_data.is_active
        form.updated_at = datetime.now(timezone.utc)

        pending: list = []
        criteria: list = []
        for section_data in form_data.sections:
            uow.session.add(
                await self._build_section(uow, section_data, form.id, pending, criteria, depth=0)
            )

        try:
            await uow.session.flush()
            await self._create_dependencies(uow, pending, criteria)
            self._create_criteria(uow, criteria)
            self._link_sources(uow, criteria)
            await uow.session.flush()
        except IntegrityError as e:
            logger.error(f"Form update integrity error: {e.orig}")
            raise FormStructureConflictError(
                "Could not save the form: duplicate codes within the same "
                "section/question/group, or a reference to a non-existent record."
            ) from e

        return form

    # Nivel -> código de `forms.section_types` (Componente > Variable > Indicador).
    _LEVEL_TYPES = ("C", "V", "I")
    _LEVEL_NAMES = ("Component", "Variable", "Indicator")

    def _validate_hierarchy(self, form_data: CreateFormRequest) -> None:
        """
        Componente (C) > Variable (V) > Indicador (I) > Preguntas. Solo los
        indicadores tienen preguntas y cada nivel necesita al menos un hijo.
        Si la sección trae `section_type_code`, debe coincidir con su nivel.
        """

        def check(section: CreateSectionRequest, depth: int, path: str) -> None:
            name = self._LEVEL_NAMES[depth]
            where = f"{name} '{section.code}'{path}"
            declared = section.section_type_code
            if section.section_type_id:
                raise FormHierarchyError(
                    f"{where}: use `section_type_code` ({'/'.join(self._LEVEL_TYPES)}), not `section_type_id`."
                )
            if declared and declared != self._LEVEL_TYPES[depth]:
                raise FormHierarchyError(
                    f"{where}: expected type '{self._LEVEL_TYPES[depth]}' at this level, got '{declared}'."
                )
            is_indicator = depth == len(self._LEVEL_TYPES) - 1
            if is_indicator:
                if section.children:
                    raise FormHierarchyError(f"{where}: indicators cannot have sub-sections.")
                if not section.questions:
                    raise FormHierarchyError(f"{where}: needs at least one question.")
                return
            if section.questions:
                raise FormHierarchyError(
                    f"{where}: questions belong to indicators, not to {name.lower()}s."
                )
            if not section.children:
                raise FormHierarchyError(
                    f"{where}: needs at least one {self._LEVEL_NAMES[depth + 1].lower()}."
                )
            for child in section.children:
                check(child, depth + 1, f" in {name.lower()} '{section.code}'")

        for root in form_data.sections:
            check(root, 0, "")

    def _create_criteria(self, uow: FormDesignUoW, criteria: list) -> None:
        """Un criterio de calificación por pregunta, con su peso y su guía (ya hay `question.id`)."""
        for question, data in criteria:
            uow.session.add(
                Criterion(
                    question_id=question.id,
                    code=f"CRIT_{data.code}"[:50],
                    label=f"Criterio {data.code}",
                    description=data.grading_guide,
                    weight=data.weight,
                    display_order=0,
                )
            )

    def _link_sources(self, uow: FormDesignUoW, built: list) -> None:
        """
        Resuelve las referencias bucle (`loop_references`, `source_question_codes` o
        `source_question_code`) -> `forms.question_loop_references` y `questions.source_question_id`.
        Permite N preguntas bucle origen sin duplicados ni ciclos (DAG), y condición opcional
        por campo interno del bucle origen (HU-09).
        """
        by_code: dict[str, list[Question]] = {}
        for question, _ in built:
            by_code.setdefault(question.code, []).append(question)

        parents_of: dict[int, list[Question]] = {}
        for question, data in built:
            refs: list[QuestionLoopReferenceRequest] = list(data.loop_references or [])
            if not refs and data.source_question_codes:
                refs = [
                    QuestionLoopReferenceRequest(source_question_code=c)
                    for c in data.source_question_codes
                    if c
                ]
            if not refs and data.source_question_code:
                refs = [QuestionLoopReferenceRequest(source_question_code=data.source_question_code)]
            if not refs:
                continue
            if not question.is_loop:
                raise QuestionSourceError(
                    f"Question '{data.code}' has source questions, so it must be a loop question."
                )

            seen_codes: set[str] = set()
            resolved_sources: list[Question] = []
            for idx, ref in enumerate(refs):
                code = ref.source_question_code
                if code in seen_codes:
                    raise QuestionSourceError(
                        f"Question '{data.code}': duplicate source question '{code}'."
                    )
                seen_codes.add(code)
                candidates = by_code.get(code, [])
                if len(candidates) != 1:
                    raise QuestionSourceError(
                        f"Question '{data.code}': source question '{code}' "
                        + ("does not exist." if not candidates else "is ambiguous (repeated code).")
                    )
                source = candidates[0]
                if source is question:
                    raise QuestionSourceError(f"Question '{data.code}' cannot be its own source.")
                if not source.is_loop:
                    raise QuestionSourceError(
                        f"Question '{data.code}': source question '{code}' must be a loop question."
                    )

                cond_field_id = None
                cond_choice_id = None
                cond_value = ref.condition_value
                if ref.condition_field_code:
                    source_fields = [
                        f
                        for g in (source.card_template.field_groups if source.card_template else [])
                        for f in g.fields
                    ]
                    cond_field = next(
                        (f for f in source_fields if f.code == ref.condition_field_code), None
                    )
                    if cond_field is None:
                        raise QuestionSourceError(
                            f"Question '{data.code}': condition field '{ref.condition_field_code}' "
                            f"not found in source question '{code}'."
                        )
                    cond_field_id = cond_field.id
                    if ref.condition_choice_code:
                        choice = next(
                            (c for c in cond_field.field_choices if c.code == ref.condition_choice_code),
                            None,
                        )
                        if choice is None:
                            raise QuestionSourceError(
                                f"Question '{data.code}': condition choice '{ref.condition_choice_code}' "
                                f"not found in field '{ref.condition_field_code}'."
                            )
                        cond_choice_id = choice.id
                        if cond_value is None:
                            cond_value = choice.code

                uow.session.add(
                    QuestionLoopReference(
                        id=uuid4(),
                        question_id=question.id,
                        source_question_id=source.id,
                        display_order=idx,
                        condition_field_id=cond_field_id,
                        condition_choice_id=cond_choice_id,
                        condition_value=cond_value,
                    )
                )
                resolved_sources.append(source)

            question.source_question_id = resolved_sources[0].id
            parents_of[id(question)] = resolved_sources

        # DFS cycle check across all loop references
        visiting: set[int] = set()
        visited: set[int] = set()

        def has_cycle(qid: int) -> bool:
            if qid in visiting:
                return True
            if qid in visited:
                return False
            visiting.add(qid)
            for parent in parents_of.get(qid, ()):
                if has_cycle(id(parent)):
                    return True
            visiting.remove(qid)
            visited.add(qid)
            return False

        for question, data in built:
            if has_cycle(id(question)):
                raise QuestionSourceError(
                    f"Question '{data.code}' has a circular chain of source questions."
                )

    async def _build_section(
        self, uow: FormDesignUoW, section_data: CreateSectionRequest, form_id: UUID,
        pending: list, criteria: list, depth: int = 0,
    ) -> Section:
        section_data = section_data.model_copy(
            update={"section_type_code": self._LEVEL_TYPES[min(depth, 2)], "section_type_id": None}
        )
        section_type = None
        if section_data.section_type_id:
            section_type = await uow.section_types.get_by_id(
                id=UUID(section_data.section_type_id)
            )
        elif section_data.section_type_code:
            section_type = await uow.section_types.get_by_code(
                code=section_data.section_type_code
            )
        if (section_data.section_type_id or section_data.section_type_code) and not section_type:
            raise SectionTypeNotFoundError(
                f"Section type '{section_data.section_type_id or section_data.section_type_code}' not found."
            )

        section = Section(
            form_id=form_id,
            code=section_data.code,
            label=section_data.label,
            description=section_data.description,
            helper=section_data.helper,
            icon=section_data.icon,
            display_order=section_data.display_order,
            type=section_type,
        )

        for child_data in section_data.children:
            section.children.append(
                await self._build_section(uow, child_data, form_id, pending, criteria, depth + 1)
            )

        built: dict[str, Question] = {}
        for question_data in section_data.questions:
            question = await self._build_question(uow, question_data)
            criteria.append((question, question_data))
            section.questions.append(question)
            built[question_data.code] = question
            has_field_deps = any(
                f.dependencies
                for g in question_data.card_template.field_groups
                for f in g.fields
            )
            if question_data.dependencies or question_data.depends_on or has_field_deps:
                pending.append((question_data, question, built))

        return section

    async def _build_question(
        self, uow: FormDesignUoW, question_data: CreateQuestionRequest
    ) -> Question:
        question = Question(
            code=question_data.code,
            label=question_data.label,
            description=question_data.description,
            helper=question_data.helper,
            required=question_data.required,
            is_loop=question_data.is_loop,
            display_order=question_data.display_order,
            dependency_mode=question_data.dependency_mode,
        )

        question.card_template = await self._build_card_template(
            uow, question_data.card_template
        )
        if not question_data.is_loop:
            question.card_template.min_entries = None
            question.card_template.max_entries = None

        return question

    async def _build_card_template(
        self, uow: FormDesignUoW, card_data: CreateCardTemplateRequest
    ) -> CardTemplate:
        card_template = CardTemplate(
            code=card_data.code,
            label=card_data.label,
            description=card_data.description,
            helper=card_data.helper,
            min_entries=card_data.min_entries,
            max_entries=card_data.max_entries,
        )

        for group_data in card_data.field_groups:
            card_template.field_groups.append(
                await self._build_field_group(uow, group_data)
            )

        return card_template

    async def _build_field_group(
        self, uow: FormDesignUoW, group_data: CreateFieldGroupRequest
    ) -> FieldGroup:
        field_group = FieldGroup(
            code=group_data.code,
            label=group_data.label,
            description=group_data.description,
            display_order=group_data.display_order,
        )

        for field_data in group_data.fields:
            field_group.fields.append(await self._build_field(uow, field_data))

        return field_group

    async def _build_field(self, uow: FormDesignUoW, field_data: CreateFieldRequest) -> Field:
        if field_data.field_type_id:
            field_type = await uow.field_types.get_by_id(id=UUID(field_data.field_type_id))
        elif field_data.field_type_code:
            field_type = await uow.field_types.get_by_code(code=field_data.field_type_code)
        else:
            raise InvalidFieldTypeReferenceError(
                f"Field '{field_data.code}' needs field_type_id or field_type_code."
            )
        if not field_type:
            raise FieldTypeNotFoundError(
                f"Field type '{field_data.field_type_id or field_data.field_type_code}' not found."
            )

        field = Field(
            code=field_data.code,
            label=field_data.label,
            description=field_data.description,
            required=field_data.required,
            display_order=field_data.display_order,
            max_choices=field_data.max_choices if field_type.code == "multi_choice" else None,
            is_card_title=bool(field_data.is_card_title) if field_type.code == "text" else False,
            dependency_mode=field_data.dependency_mode,
            field_type=field_type,
        )

        for choice_data in field_data.field_choices:
            field.field_choices.append(self._build_field_choice(choice_data))

        if field_type.code == "file":
            await self._build_file_rules(uow, field, field_data)
        elif field_type.code == "numeric":
            await self._build_numeric_rules(uow, field, field_data)

        return field

    async def _get_or_create_rule_type(
        self, uow: FormDesignUoW, rule_code: str, error_cls: type[Exception]
    ) -> RuleType:
        rule_type = await uow.rule_types.get_by_code(code=rule_code)
        if rule_type:
            return rule_type
        spec = next((t for t in RuleTypesEnum if t.code == rule_code), None)
        if spec is None:
            raise error_cls(f"Rule type '{rule_code}' is unknown.")
        rule_type = RuleType(code=spec.code, label=spec.label, description=spec.description)
        uow.session.add(rule_type)
        await uow.session.flush()
        return rule_type

    async def _resolve_custom_extensions(
        self, uow: FormDesignUoW, extensions: list[str], max_file_size: int
    ) -> list[str]:
        """Normaliza extensiones (.xxx), reutiliza FileType existente o crea uno personalizado."""
        resolved: list[str] = []
        for raw in extensions:
            ext = raw.strip().lower()
            if not ext:
                continue
            if not ext.startswith("."):
                ext = f".{ext}"
            if not re.fullmatch(r"\.[a-z0-9]{1,15}", ext):
                raise InvalidFileFieldError(
                    f"Extensión de archivo no válida: '{raw}'. Use formato .xxx (ej. .csv, .sav)."
                )
            existing = await uow.session.scalar(
                select(FileType).where(func.lower(FileType.extension) == ext)
            )
            if existing:
                resolved.append(existing.code)
                continue
            base_code = f"ext_{ext[1:]}"[:50]
            code_taken = await uow.session.scalar(
                select(FileType.id).where(FileType.code == base_code)
            )
            code = f"{base_code[:43]}_{uuid4().hex[:6]}" if code_taken else base_code
            mime = mimetypes.guess_type(f"archivo{ext}")[0] or "application/octet-stream"
            ft = FileType(
                code=code,
                label=f"Archivo {ext.upper()}",
                description="Extensión personalizada configurada en formulario",
                mime_type=mime,
                extension=ext,
                category="personalizado",
                max_size=Decimal(max(max_file_size, 25 * 1024 * 1024)),
            )
            uow.session.add(ft)
            await uow.session.flush()
            resolved.append(ft.code)
        return resolved

    async def _build_file_rules(
        self, uow: FormDesignUoW, field: Field, field_data: CreateFieldRequest
    ) -> None:
        """Un campo `file` guarda sus tipos permitidos, tamaño máximo y cantidad de archivos como FieldRules."""
        if not field_data.max_file_size:
            raise InvalidFileFieldError(
                f"File field '{field_data.code}' needs allowed file types and a max size."
            )
        custom_codes = await self._resolve_custom_extensions(
            uow, field_data.custom_file_extensions, field_data.max_file_size
        )
        codes = list(dict.fromkeys([*field_data.allowed_file_type_codes, *custom_codes]))
        if not codes:
            raise InvalidFileFieldError(
                f"File field '{field_data.code}' needs allowed file types and a max size."
            )
        max_files = field_data.max_files if field_data.max_files is not None else 1
        if max_files < 1:
            raise InvalidFileFieldError(
                f"File field '{field_data.code}' max_files must be at least 1."
            )
        file_types = await uow.file_types.get_by_codes(codes)
        if len(file_types) != len(codes):
            unknown = set(codes) - {t.code for t in file_types}
            raise InvalidFileFieldError(f"Unknown file types: {', '.join(sorted(unknown))}.")

        for rule_code, value, message in (
            ("file_types", ",".join(codes), "Tipo de archivo no permitido."),
            ("max_file_size", str(field_data.max_file_size), "El archivo supera el tamaño máximo permitido."),
            ("max_files", str(max_files), "Supera la cantidad máxima de archivos permitidos."),
        ):
            rule_type = await self._get_or_create_rule_type(uow, rule_code, InvalidFileFieldError)
            field.field_rules.append(
                FieldRule(rule_type_id=rule_type.id, rule_value=value, error_message=message)
            )

    async def _build_numeric_rules(
        self, uow: FormDesignUoW, field: Field, field_data: CreateFieldRequest
    ) -> None:
        """Un campo `numeric` guarda su unidad (obligatoria), mínimo (def. 0) y máximo (opcional) como FieldRules."""
        unit = (field_data.unit or "").strip()
        if not unit:
            raise InvalidNumericFieldError(f"Numeric field '{field_data.code}' needs a unit.")
        min_value = field_data.min_value if field_data.min_value is not None else Decimal(0)
        max_value = field_data.max_value
        if max_value is not None and max_value < min_value:
            raise InvalidNumericFieldError(
                f"Numeric field '{field_data.code}': max ({max_value}) is lower than min ({min_value})."
            )

        kind = field_data.numeric_kind or "decimal"
        rules = [
            ("unit", unit, "Unidad de medida."),
            ("numeric_kind", kind, "El tipo de número no es válido."),
            ("min_value", format(min_value.normalize(), "f"), "El valor es menor al mínimo permitido."),
        ]
        if max_value is not None:
            rules.append(
                ("max_value", format(max_value.normalize(), "f"), "El valor supera el máximo permitido.")
            )
        if kind == "decimal" and field_data.decimals is not None:
            rules.append(("decimals", str(field_data.decimals), "Supera la cantidad de decimales permitida."))
        for rule_code, value, message in rules:
            rule_type = await self._get_or_create_rule_type(
                uow, rule_code, InvalidNumericFieldError
            )
            field.field_rules.append(
                FieldRule(rule_type_id=rule_type.id, rule_value=value, error_message=message)
            )

    async def _create_dependencies(
        self, uow: FormDesignUoW, pending: list, all_built: list | None = None
    ) -> None:
        """
        Crea `rules.field_dependencies` para las preguntas con `dependencies` o `depends_on`.
        Soporta múltiples dependencias (AND/OR en `Question.dependency_mode`), referencias
        en cualquier sección del formulario y tipos `boolean`, `single_choice` y `multi_choice`.
        """
        if not pending:
            return

        operator = await uow.relational_operators.get_by_code(code="eq")
        if not operator:
            raise RelationalOperatorNotFoundError()

        global_by_code: dict[str, list[Question]] = {}
        for q, _ in all_built or []:
            global_by_code.setdefault(q.code, []).append(q)

        dep_parents_of: dict[int, list[Question]] = {}
        for qdata, question, by_code in pending:
            deps = list(qdata.dependencies or [])
            if not deps and qdata.depends_on:
                deps = [qdata.depends_on]

            seen_pairs: set[tuple[str, str]] = set()
            seen_single_or_bool: set[str] = set()
            for dep in deps:
                pair_key = (dep.question_code, repr(dep.expected_value))
                if pair_key in seen_pairs:
                    raise QuestionDependencyError(
                        f"Question '{qdata.code}': duplicate dependency on '{dep.question_code}' with same value."
                    )
                seen_pairs.add(pair_key)
                parent = by_code.get(dep.question_code)
                if parent is None:
                    candidates = global_by_code.get(dep.question_code, [])
                    if len(candidates) == 1:
                        parent = candidates[0]
                    elif len(candidates) > 1:
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}': parent '{dep.question_code}' is ambiguous across sections."
                        )

                parent_fields = [
                    f
                    for g in (parent.card_template.field_groups if parent else [])
                    for f in g.fields
                ]
                if not parent or not parent_fields:
                    raise QuestionDependencyError(
                        f"Question '{qdata.code}' depends on '{dep.question_code}', which does not exist or has no fields."
                    )

                parent_field = (
                    next((f for f in parent_fields if f.code == dep.field_code), None)
                    if dep.field_code
                    else parent_fields[0]
                )
                if parent_field is None:
                    raise QuestionDependencyError(
                        f"Question '{qdata.code}': field '{dep.field_code}' not found in parent '{dep.question_code}'."
                    )

                ftype = parent_field.field_type.code
                if (ftype == "boolean" or (ftype == "single_choice" and qdata.dependency_mode == "AND")):
                    if dep.question_code in seen_single_or_bool:
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}': multiple dependencies on '{dep.question_code}' "
                            f"are not valid for '{ftype}' in '{qdata.dependency_mode}' mode."
                        )
                    seen_single_or_bool.add(dep.question_code)
                if ftype == "boolean":
                    if not isinstance(dep.expected_value, bool):
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}': boolean parent '{dep.question_code}' requires a boolean expected_value."
                        )
                elif ftype in ("single_choice", "multi_choice"):
                    valid_codes = {c.code for c in parent_field.field_choices}
                    vals = (
                        dep.expected_value
                        if isinstance(dep.expected_value, list)
                        else [dep.expected_value]
                    )
                    if not vals or any(not isinstance(v, str) or v not in valid_codes for v in vals):
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}': expected_value {dep.expected_value!r} does not match choices of '{dep.question_code}'."
                        )
                else:
                    raise QuestionDependencyError(
                        f"Question '{qdata.code}' depends on '{dep.question_code}' (type '{ftype}'), "
                        "which is not supported for dependencies."
                    )

                if parent is question:
                    raise QuestionDependencyError(
                        f"Question '{qdata.code}' cannot depend on itself."
                    )
                dep_parents_of.setdefault(id(question), []).append(parent)
                for group in question.card_template.field_groups:
                    for target in group.fields:
                        uow.session.add(
                            FieldDependency(
                                target_field_id=target.id,
                                depends_on_field_id=parent_field.id,
                                relational_operator_id=operator.id,
                                expected_value={"value": dep.expected_value},
                            )
                        )

        visiting: set[int] = set()
        visited: set[int] = set()

        def has_dep_cycle(qid: int) -> bool:
            if qid in visiting:
                return True
            if qid in visited:
                return False
            visiting.add(qid)
            for p in dep_parents_of.get(qid, ()):
                if has_dep_cycle(id(p)):
                    return True
            visiting.remove(qid)
            visited.add(qid)
            return False

        for qdata, question, _ in pending:
            if has_dep_cycle(id(question)):
                raise QuestionDependencyError(
                    f"Question '{qdata.code}' has a circular chain of visibility dependencies."
                )

        # Dependencias locales entre subcampos de una misma pregunta bucle
        for qdata, question, _ in pending:
            field_pairs = [
                (fdata, field)
                for gdata, g in zip(
                    qdata.card_template.field_groups, question.card_template.field_groups
                )
                for fdata, field in zip(gdata.fields, g.fields)
            ]
            if not any(fdata.dependencies for fdata, _ in field_pairs):
                continue
            if not qdata.is_loop:
                raise QuestionDependencyError(
                    f"Question '{qdata.code}': field-level dependencies are only allowed inside loop questions."
                )

            fields_by_code = {field.code: field for _, field in field_pairs}
            field_parents_of: dict[int, list[Field]] = {}
            for fdata, target_field in field_pairs:
                if not fdata.dependencies:
                    continue
                seen_fpairs: set[tuple[str, str]] = set()
                seen_fsingle: set[str] = set()
                for fdep in fdata.dependencies:
                    pair_key = (fdep.depends_on_field_code, repr(fdep.expected_value))
                    if pair_key in seen_fpairs:
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}' field '{fdata.code}': duplicate dependency on '{fdep.depends_on_field_code}'."
                        )
                    seen_fpairs.add(pair_key)

                    parent_field = fields_by_code.get(fdep.depends_on_field_code)
                    if parent_field is None:
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}' field '{fdata.code}' depends on '{fdep.depends_on_field_code}', which does not exist in the same loop."
                        )
                    if parent_field is target_field:
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}' field '{fdata.code}' cannot depend on itself."
                        )

                    ftype = parent_field.field_type.code
                    if ftype == "boolean" or (ftype == "single_choice" and fdata.dependency_mode == "AND"):
                        if fdep.depends_on_field_code in seen_fsingle:
                            raise QuestionDependencyError(
                                f"Question '{qdata.code}' field '{fdata.code}': multiple dependencies on '{fdep.depends_on_field_code}' are not valid for '{ftype}' in '{fdata.dependency_mode}' mode."
                            )
                        seen_fsingle.add(fdep.depends_on_field_code)
                    if ftype == "boolean":
                        if not isinstance(fdep.expected_value, bool):
                            raise QuestionDependencyError(
                                f"Question '{qdata.code}' field '{fdata.code}': boolean parent '{fdep.depends_on_field_code}' requires a boolean expected_value."
                            )
                    elif ftype in ("single_choice", "multi_choice"):
                        valid_codes = {c.code for c in parent_field.field_choices}
                        vals = (
                            fdep.expected_value
                            if isinstance(fdep.expected_value, list)
                            else [fdep.expected_value]
                        )
                        if not vals or any(not isinstance(v, str) or v not in valid_codes for v in vals):
                            raise QuestionDependencyError(
                                f"Question '{qdata.code}' field '{fdata.code}': expected_value {fdep.expected_value!r} does not match choices of '{fdep.depends_on_field_code}'."
                            )
                    else:
                        raise QuestionDependencyError(
                            f"Question '{qdata.code}' field '{fdata.code}' depends on '{fdep.depends_on_field_code}' (type '{ftype}'), which is not supported for dependencies."
                        )

                    field_parents_of.setdefault(id(target_field), []).append(parent_field)
                    uow.session.add(
                        FieldDependency(
                            target_field_id=target_field.id,
                            depends_on_field_id=parent_field.id,
                            relational_operator_id=operator.id,
                            expected_value={"value": fdep.expected_value},
                        )
                    )

            f_visiting: set[int] = set()
            f_visited: set[int] = set()

            def has_field_cycle(fid: int) -> bool:
                if fid in f_visiting:
                    return True
                if fid in f_visited:
                    return False
                f_visiting.add(fid)
                for p in field_parents_of.get(fid, ()):
                    if has_field_cycle(id(p)):
                        return True
                f_visiting.remove(fid)
                f_visited.add(fid)
                return False

            for fdata, target_field in field_pairs:
                if has_field_cycle(id(target_field)):
                    raise QuestionDependencyError(
                        f"Question '{qdata.code}' field '{fdata.code}' has a circular chain of local dependencies."
                    )

    def _build_field_choice(self, choice_data: CreateFieldChoiceRequest) -> FieldChoice:
        choice = FieldChoice(
            code=choice_data.code,
            label=choice_data.label,
            description=choice_data.description,
            display_order=choice_data.display_order,
            is_exclusive=bool(choice_data.is_exclusive),
        )
        if choice_data.text_input is not None:
            choice.text_input = FieldChoiceTextInput(
                is_required=choice_data.text_input.is_required,
                placeholder=choice_data.text_input.placeholder,
                max_length=choice_data.text_input.max_length,
            )
        return choice
