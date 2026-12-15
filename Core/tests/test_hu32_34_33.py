"""Pruebas de HU-32 (entero/decimal), HU-34 (opciones excluyentes) y HU-33 (mín/máx de registros)."""

from __future__ import annotations

import os
import sys
import unittest
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

_CORE_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _CORE_SRC not in sys.path:
    sys.path.insert(0, _CORE_SRC)

from domain.services.errors import SubmissionInvalidError  # noqa: E402
from domain.services.numeric_rules import numeric_range_error, numeric_spec  # noqa: E402
from domain.services.submissions import SubmissionService  # noqa: E402
from schemas.forms import CreateCardTemplateRequest  # noqa: E402


class NumericKindTests(unittest.TestCase):
    def test_spec_defaults_to_decimal(self):
        self.assertEqual(numeric_spec({}), (Decimal(0), None, None, "decimal", None))

    def test_spec_reads_kind_and_decimals(self):
        self.assertEqual(numeric_spec({"numeric_kind": "integer"})[3:], ("integer", None))
        self.assertEqual(numeric_spec({"decimals": "2"})[3:], ("decimal", 2))

    def test_integer_rejects_fraction(self):
        msg = numeric_range_error("Personas", Decimal("2.5"), Decimal(0), None, None, "integer")
        self.assertEqual(msg, "«Personas» debe ser un número entero (sin decimales).")

    def test_integer_accepts_whole_values(self):
        for v in ("0", "7", "7.0", "1E+2"):
            self.assertIsNone(numeric_range_error("X", Decimal(v), Decimal(0), None, None, "integer"))

    def test_decimal_limit(self):
        self.assertEqual(
            numeric_range_error("Tasa", Decimal("1.234"), Decimal(0), None, None, "decimal", 2),
            "«Tasa» admite máximo 2 decimal(es).",
        )
        self.assertIsNone(numeric_range_error("Tasa", Decimal("1.50"), Decimal(0), None, None, "decimal", 1))
        self.assertIsNone(numeric_range_error("Tasa", Decimal("1.23"), Decimal(0), None, None, "decimal", 2))

    def test_legacy_call_without_kind_still_works(self):
        self.assertIsNone(numeric_range_error("X", Decimal("2.5"), Decimal(0), None))


class CardTemplateEntriesSchemaTests(unittest.TestCase):
    def test_max_below_min_is_rejected(self):
        with self.assertRaises(ValueError):
            CreateCardTemplateRequest(code="CT", label="x", min_entries=3, max_entries=2)

    def test_valid_range(self):
        ct = CreateCardTemplateRequest(code="CT", label="x", min_entries=1, max_entries=5)
        self.assertEqual((ct.min_entries, ct.max_entries), (1, 5))


class LoopEntriesTests(unittest.TestCase):
    def _run(self, question, template, count, gated_ids=()):
        question.card_template = template
        cards = {question.id: [object()] * count} if count else {}
        return SubmissionService._validate_loop_entries([question], cards, set(gated_ids))

    def _q(self, required=False):
        return SimpleNamespace(
            id=uuid4(), label="Cursos", required=required, is_loop=True, loop_references=[], source_question_id=None
        )

    def test_below_min_is_rejected(self):
        q = self._q()
        tpl = SimpleNamespace(question_id=q.id, min_entries=2, max_entries=None)
        with self.assertRaises(SubmissionInvalidError) as ctx:
            self._run(q, tpl, 1)
        self.assertIn("al menos 2", ctx.exception.message)

    def test_above_max_is_rejected(self):
        q = self._q()
        tpl = SimpleNamespace(question_id=q.id, min_entries=None, max_entries=2)
        with self.assertRaises(SubmissionInvalidError) as ctx:
            self._run(q, tpl, 3)
        self.assertIn("máximo 2", ctx.exception.message)

    def test_required_defaults_to_one(self):
        q = self._q(required=True)
        tpl = SimpleNamespace(question_id=q.id, min_entries=None, max_entries=None)
        with self.assertRaises(SubmissionInvalidError):
            self._run(q, tpl, 0)
        self._run(q, tpl, 1)

    def test_optional_without_min_accepts_zero(self):
        q = self._q()
        tpl = SimpleNamespace(question_id=q.id, min_entries=None, max_entries=None)
        self._run(q, tpl, 0)

    def test_conditional_question_skips_min_but_not_max(self):
        q = self._q(required=True)
        tpl = SimpleNamespace(question_id=q.id, min_entries=2, max_entries=3)
        self._run(q, tpl, 0, gated_ids=[q.id])
        with self.assertRaises(SubmissionInvalidError):
            self._run(q, tpl, 4, gated_ids=[q.id])


if __name__ == "__main__":
    unittest.main()
