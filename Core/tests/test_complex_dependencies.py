"""Pruebas unitarias para HU-01 (N loop references), dependencias múltiples AND/OR (HU-08) y HU-09."""

from __future__ import annotations

import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

_CORE_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _CORE_SRC not in sys.path:
    sys.path.insert(0, _CORE_SRC)

from domain.services.errors import (  # noqa: E402
    QuestionDependencyError,
    QuestionSourceError,
    SubmissionInvalidError,
)
from domain.services.forms import FormService  # noqa: E402
from domain.services.submissions import SubmissionService  # noqa: E402
from schemas.forms import (  # noqa: E402
    CreateCardTemplateRequest,
    CreateFieldGroupRequest,
    CreateFieldRequest,
    CreateQuestionRequest,
    FieldDependencyRequest,
    QuestionDependencyRequest,
    QuestionLoopReferenceRequest,
)
from schemas.submissions import CardEntryAnswerIn, SingleChoiceAnswerIn  # noqa: E402


def _make_loop_q(code: str, label: str = "Loop", fields=None):
    q = MagicMock()
    q.id = uuid4()
    q.code = code
    q.label = label
    q.is_loop = True
    q.source_question_id = None
    fg = SimpleNamespace(fields=fields or [])
    q.card_template = SimpleNamespace(field_groups=[fg])
    return q


def _make_choice_field(code: str, ftype: str, choice_codes: list[str]):
    choices = [SimpleNamespace(id=uuid4(), code=c, label=c) for c in choice_codes]
    return SimpleNamespace(
        id=uuid4(),
        code=code,
        field_type=SimpleNamespace(code=ftype),
        field_choices=choices,
    )


def _dummy_q_req(code: str, *, is_loop: bool = True, **kwargs):
    return CreateQuestionRequest(
        code=code,
        label=f"Q {code}",
        is_loop=is_loop,
        card_template={"code": f"CT_{code}", "label": f"CT {code}", "field_groups": []},
        **kwargs,
    )


class TestLoopReferences(unittest.TestCase):
    def setUp(self) -> None:
        self.svc = FormService()
        self.uow = MagicMock()
        self.uow.session = MagicMock()

    def test_n_loop_references_and_hu09_condition(self) -> None:
        estado_field = _make_choice_field("estado", "single_choice", ["IDENTIFICADA", "IMPLEMENTADA"])
        q_a = _make_loop_q("Q_A", fields=[estado_field])
        q_b = _make_loop_q("Q_B")
        q_dest = _make_loop_q("Q_DEST")

        req_a = _dummy_q_req("Q_A")
        req_b = _dummy_q_req("Q_B")
        req_dest = _dummy_q_req(
            "Q_DEST",
            loop_references=[
                QuestionLoopReferenceRequest(
                    source_question_code="Q_A",
                    condition_field_code="estado",
                    condition_choice_code="IMPLEMENTADA",
                ),
                QuestionLoopReferenceRequest(source_question_code="Q_B"),
            ],
        )

        self.svc._link_sources(self.uow, [(q_a, req_a), (q_b, req_b), (q_dest, req_dest)])

        self.assertEqual(q_dest.source_question_id, q_a.id)
        self.assertEqual(self.uow.session.add.call_count, 2)
        first_ref = self.uow.session.add.call_args_list[0].args[0]
        self.assertEqual(first_ref.source_question_id, q_a.id)
        self.assertEqual(first_ref.condition_field_id, estado_field.id)
        self.assertEqual(first_ref.condition_choice_id, estado_field.field_choices[1].id)
        self.assertEqual(first_ref.condition_value, "IMPLEMENTADA")

    def test_duplicate_loop_reference_rejected(self) -> None:
        q_a = _make_loop_q("Q_A")
        q_dest = _make_loop_q("Q_DEST")
        req_a = _dummy_q_req("Q_A")
        req_dest = _dummy_q_req("Q_DEST", source_question_codes=["Q_A", "Q_A"])

        with self.assertRaises(QuestionSourceError):
            self.svc._link_sources(self.uow, [(q_a, req_a), (q_dest, req_dest)])

    def test_cycle_across_multiple_loop_references_rejected(self) -> None:
        q_a = _make_loop_q("Q_A")
        q_b = _make_loop_q("Q_B")
        req_a = _dummy_q_req("Q_A", source_question_codes=["Q_B"])
        req_b = _dummy_q_req("Q_B", source_question_codes=["Q_A"])

        with self.assertRaises(QuestionSourceError):
            self.svc._link_sources(self.uow, [(q_a, req_a), (q_b, req_b)])


class TestMultipleDependencies(unittest.IsolatedAsyncioTestCase):
    async def test_cross_section_and_multi_choice_dependencies(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        f_bool = _make_choice_field("f1", "boolean", [])
        f_multi = _make_choice_field("f24", "multi_choice", ["ACAD", "PRIV"])
        f_target = _make_choice_field("ft", "text", [])

        q_bool = _make_loop_q("Q1", fields=[f_bool])
        q_multi = _make_loop_q("Q24", fields=[f_multi])
        q_target = _make_loop_q("Q_CHILD", fields=[f_target])

        req_bool = _dummy_q_req("Q1", is_loop=False)
        req_multi = _dummy_q_req("Q24", is_loop=False)
        req_target = _dummy_q_req(
            "Q_CHILD",
            is_loop=False,
            dependency_mode="OR",
            dependencies=[
                QuestionDependencyRequest(question_code="Q1", expected_value=True),
                QuestionDependencyRequest(question_code="Q24", expected_value="ACAD"),
            ],
        )

        # Q1 is in another section (not in `section_built`), Q24 is in same section
        await svc._create_dependencies(
            uow,
            [(req_target, q_target, {"Q24": q_multi})],
            all_built=[(q_bool, req_bool), (q_multi, req_multi), (q_target, req_target)],
        )
        self.assertEqual(uow.session.add.call_count, 2)

    async def test_invalid_choice_code_rejected(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        f_single = _make_choice_field("fs", "single_choice", ["A", "B"])
        q_single = _make_loop_q("Q_S", fields=[f_single])
        q_target = _make_loop_q("Q_T", fields=[_make_choice_field("ft", "text", [])])
        req_target = _dummy_q_req(
            "Q_T",
            is_loop=False,
            dependencies=[QuestionDependencyRequest(question_code="Q_S", expected_value="NO_EXISTE")],
        )

        with self.assertRaises(QuestionDependencyError):
            await svc._create_dependencies(
                uow,
                [(req_target, q_target, {"Q_S": q_single})],
                all_built=[(q_single, _dummy_q_req("Q_S", is_loop=False)), (q_target, req_target)],
            )

    async def test_duplicate_and_contradictory_dependencies_rejected(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        f_bool = _make_choice_field("fb", "boolean", [])
        q_bool = _make_loop_q("Q_B", fields=[f_bool])
        q_target = _make_loop_q("Q_T", fields=[_make_choice_field("ft", "text", [])])
        req_dup_bool = _dummy_q_req(
            "Q_T",
            is_loop=False,
            dependency_mode="AND",
            dependencies=[
                QuestionDependencyRequest(question_code="Q_B", expected_value=True),
                QuestionDependencyRequest(question_code="Q_B", expected_value=False),
            ],
        )
        with self.assertRaises(QuestionDependencyError):
            await svc._create_dependencies(
                uow,
                [(req_dup_bool, q_target, {"Q_B": q_bool})],
                all_built=[(q_bool, _dummy_q_req("Q_B", is_loop=False)), (q_target, req_dup_bool)],
            )

        f_single = _make_choice_field("fs", "single_choice", ["A", "B"])
        q_single = _make_loop_q("Q_S", fields=[f_single])
        req_and_single = _dummy_q_req(
            "Q_T",
            is_loop=False,
            dependency_mode="AND",
            dependencies=[
                QuestionDependencyRequest(question_code="Q_S", expected_value="A"),
                QuestionDependencyRequest(question_code="Q_S", expected_value="B"),
            ],
        )
        with self.assertRaises(QuestionDependencyError):
            await svc._create_dependencies(
                uow,
                [(req_and_single, q_target, {"Q_S": q_single})],
                all_built=[(q_single, _dummy_q_req("Q_S", is_loop=False)), (q_target, req_and_single)],
            )

    async def test_circular_visibility_dependencies_rejected(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        q_a = _make_loop_q("Q_A", fields=[_make_choice_field("fa", "single_choice", ["1"])])
        q_b = _make_loop_q("Q_B", fields=[_make_choice_field("fb", "single_choice", ["1"])])
        req_a = _dummy_q_req(
            "Q_A",
            is_loop=False,
            dependencies=[QuestionDependencyRequest(question_code="Q_B", expected_value="1")],
        )
        req_b = _dummy_q_req(
            "Q_B",
            is_loop=False,
            dependencies=[QuestionDependencyRequest(question_code="Q_A", expected_value="1")],
        )
        with self.assertRaises(QuestionDependencyError):
            await svc._create_dependencies(
                uow,
                [(req_a, q_a, {"Q_A": q_a, "Q_B": q_b}), (req_b, q_b, {"Q_A": q_a, "Q_B": q_b})],
                all_built=[(q_a, req_a), (q_b, req_b)],
            )


class TestSubmissionValidation(unittest.IsolatedAsyncioTestCase):
    async def test_hu09_condition_mismatch_rejected(self) -> None:
        svc = SubmissionService()
        form_id = uuid4()
        q_src_id = uuid4()
        q_dst_id = uuid4()
        cond_field_id = uuid4()
        impl_choice_id = uuid4()
        other_choice_id = uuid4()

        q_src = SimpleNamespace(id=q_src_id, label="Ideas", required=True, source_question_id=None, loop_references=[])
        q_dst = SimpleNamespace(
            id=q_dst_id,
            label="Detalle",
            required=True,
            source_question_id=q_src_id,
            loop_references=[
                SimpleNamespace(
                    source_question_id=q_src_id,
                    condition_field_id=cond_field_id,
                    condition_choice_id=impl_choice_id,
                    condition_value="IMPLEMENTADA",
                )
            ],
        )

        uow = MagicMock()
        res_q = MagicMock()
        res_q.scalars.return_value.all.return_value = [q_src, q_dst]
        uow.session.execute = AsyncMock(return_value=res_q)

        src_card = CardEntryAnswerIn(
            type="card_entry",
            field_id=uuid4(),
            question_id=q_src_id,
            card_template_id=uuid4(),
            title="Idea 1",
            ref="c1",
            answers=[SingleChoiceAnswerIn(type="single_choice", field_id=cond_field_id, value=other_choice_id)],
        )
        dst_card = CardEntryAnswerIn(
            type="card_entry",
            field_id=uuid4(),
            question_id=q_dst_id,
            card_template_id=uuid4(),
            title="Detalle 1",
            ref="c2",
            parent_ref="c1",
            answers=[],
        )

        with self.assertRaises(SubmissionInvalidError):
            await svc._validate_links(uow, form_id, [src_card, dst_card], as_draft=True)

    async def test_hu01_required_source_empty_rejected_on_submit(self) -> None:
        svc = SubmissionService()
        form_id = uuid4()
        q_src_id = uuid4()
        q_dst_id = uuid4()

        q_src = SimpleNamespace(id=q_src_id, label="Ideas obligatorias", required=True, source_question_id=None, loop_references=[])
        q_dst = SimpleNamespace(
            id=q_dst_id,
            label="Detalle",
            required=True,
            source_question_id=q_src_id,
            loop_references=[
                SimpleNamespace(
                    source_question_id=q_src_id,
                    condition_field_id=None,
                    condition_choice_id=None,
                    condition_value=None,
                )
            ],
        )

        uow = MagicMock()
        res_q = MagicMock()
        res_q.scalars.return_value.all.return_value = [q_src, q_dst]
        res_dep = MagicMock()
        res_dep.scalars.return_value.all.return_value = []
        uow.session.execute = AsyncMock(side_effect=[res_q, res_dep])

        with self.assertRaises(SubmissionInvalidError):
            await svc._validate_links(uow, form_id, [], as_draft=False)

    async def test_local_loop_field_dependency_valid(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        f1 = _make_choice_field("f1", "boolean", [])
        f2 = _make_choice_field("f2", "text", [])
        q_loop = _make_loop_q("Q_LOOP", fields=[f1, f2])

        req_f1 = CreateFieldRequest(code="f1", label="Tiene soporte", field_type_code="boolean")
        req_f2 = CreateFieldRequest(
            code="f2",
            label="Detalle",
            field_type_code="text",
            dependencies=[FieldDependencyRequest(depends_on_field_code="f1", expected_value=True)],
        )
        req_loop = CreateQuestionRequest(
            code="Q_LOOP",
            label="Bucle",
            is_loop=True,
            card_template=CreateCardTemplateRequest(
                code="ct",
                label="ct",
                field_groups=[CreateFieldGroupRequest(code="fg", label="fg", fields=[req_f1, req_f2])],
            ),
        )
        await svc._create_dependencies(uow, [(req_loop, q_loop, {"Q_LOOP": q_loop})], all_built=[(q_loop, req_loop)])
        self.assertEqual(uow.session.add.call_count, 1)

    async def test_local_loop_field_dependency_external_rejected(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        f1 = _make_choice_field("f1", "text", [])
        q_loop = _make_loop_q("Q_LOOP", fields=[f1])
        req_f1 = CreateFieldRequest(
            code="f1",
            label="Detalle",
            field_type_code="text",
            dependencies=[FieldDependencyRequest(depends_on_field_code="f_external", expected_value=True)],
        )
        req_loop = CreateQuestionRequest(
            code="Q_LOOP",
            label="Bucle",
            is_loop=True,
            card_template=CreateCardTemplateRequest(
                code="ct",
                label="ct",
                field_groups=[CreateFieldGroupRequest(code="fg", label="fg", fields=[req_f1])],
            ),
        )
        with self.assertRaises(QuestionDependencyError):
            await svc._create_dependencies(uow, [(req_loop, q_loop, {"Q_LOOP": q_loop})], all_built=[(q_loop, req_loop)])

    async def test_local_loop_field_dependency_cycle_rejected(self) -> None:
        svc = FormService()
        uow = MagicMock()
        uow.session = MagicMock()
        uow.relational_operators.get_by_code = AsyncMock(return_value=SimpleNamespace(id=uuid4(), code="eq"))

        f1 = _make_choice_field("f1", "single_choice", ["A"])
        f2 = _make_choice_field("f2", "single_choice", ["B"])
        q_loop = _make_loop_q("Q_LOOP", fields=[f1, f2])
        req_f1 = CreateFieldRequest(
            code="f1",
            label="F1",
            field_type_code="single_choice",
            dependencies=[FieldDependencyRequest(depends_on_field_code="f2", expected_value="B")],
        )
        req_f2 = CreateFieldRequest(
            code="f2",
            label="F2",
            field_type_code="single_choice",
            dependencies=[FieldDependencyRequest(depends_on_field_code="f1", expected_value="A")],
        )
        req_loop = CreateQuestionRequest(
            code="Q_LOOP",
            label="Bucle",
            is_loop=True,
            card_template=CreateCardTemplateRequest(
                code="ct",
                label="ct",
                field_groups=[CreateFieldGroupRequest(code="fg", label="fg", fields=[req_f1, req_f2])],
            ),
        )
        with self.assertRaises(QuestionDependencyError):
            await svc._create_dependencies(uow, [(req_loop, q_loop, {"Q_LOOP": q_loop})], all_built=[(q_loop, req_loop)])


if __name__ == "__main__":
    unittest.main()
