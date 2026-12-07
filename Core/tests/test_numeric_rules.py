"""Pruebas de HU-31: reglas de rango de los campos numéricos al radicar y en la carga histórica."""

from __future__ import annotations

import os
import sys
import unittest
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

_CORE_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _CORE_SRC not in sys.path:
    sys.path.insert(0, _CORE_SRC)

from domain.services.errors import SubmissionInvalidError  # noqa: E402
from domain.services.numeric_rules import numeric_bounds, numeric_range_error  # noqa: E402
from domain.services.submissions import SubmissionService  # noqa: E402
from schemas.submissions import NumericAnswerIn  # noqa: E402


def _result(rows):
    res = MagicMock()
    res.all.return_value = rows
    return res


class NumericBoundsTests(unittest.TestCase):
    def test_default_min_is_zero_without_rules(self):
        self.assertEqual(numeric_bounds({}), (Decimal(0), None, None))

    def test_reads_rules(self):
        self.assertEqual(
            numeric_bounds({"min_value": "1", "max_value": "100.5", "unit": " personas "}),
            (Decimal("1"), Decimal("100.5"), "personas"),
        )

    def test_invalid_rule_values_fall_back(self):
        self.assertEqual(numeric_bounds({"min_value": "abc", "max_value": "NaN"}), (Decimal(0), None, None))


class NumericRangeErrorTests(unittest.TestCase):
    def test_negative_below_default_min(self):
        msg = numeric_range_error("Personas capacitadas", Decimal("-5"), Decimal(0), None, "personas")
        self.assertEqual(msg, "«Personas capacitadas» debe ser mayor o igual a 0 personas.")

    def test_above_max_uses_decimal_comma(self):
        msg = numeric_range_error("Porcentaje", Decimal("101"), Decimal(0), Decimal("99.5"), "%")
        self.assertEqual(msg, "«Porcentaje» debe ser menor o igual a 99,5 %.")

    def test_within_range_and_limits_are_inclusive(self):
        for v in ("0", "10", "99.5"):
            self.assertIsNone(numeric_range_error("X", Decimal(v), Decimal(0), Decimal("99.5")))


class SubmissionNumericRangeTests(unittest.IsolatedAsyncioTestCase):
    def _session(self, field_id, label, rules):
        session = MagicMock()
        session.execute = AsyncMock(
            side_effect=[
                _result([(field_id, label)]),
                _result([(field_id, code, value) for code, value in rules.items()]),
            ]
        )
        return session

    async def test_rejects_value_below_min_with_field_label(self):
        fid = uuid4()
        item = NumericAnswerIn(type="numeric", field_id=fid, value=Decimal("-3"))
        session = self._session(fid, "Número de cursos", {"min_value": "0", "unit": "cursos"})
        with self.assertRaises(SubmissionInvalidError) as ctx:
            await SubmissionService._validate_numeric_ranges(session, [item], {})
        self.assertIn("«Número de cursos» debe ser mayor o igual a 0 cursos.", ctx.exception.message)

    async def test_rejects_value_above_max_inside_card_and_names_the_card(self):
        fid = uuid4()
        item = NumericAnswerIn(type="numeric", field_id=fid, value=Decimal("500"))
        session = self._session(fid, "Horas", {"min_value": "0", "max_value": "200"})
        with self.assertRaises(SubmissionInvalidError) as ctx:
            await SubmissionService._validate_numeric_ranges(session, [item], {id(item): "Curso de datos"})
        self.assertIn("«Horas» debe ser menor o igual a 200 (ficha «Curso de datos»).", ctx.exception.message)

    async def test_missing_min_rule_defaults_to_zero(self):
        fid = uuid4()
        item = NumericAnswerIn(type="numeric", field_id=fid, value=Decimal("-1"))
        session = self._session(fid, "Campo antiguo", {})
        with self.assertRaises(SubmissionInvalidError):
            await SubmissionService._validate_numeric_ranges(session, [item], {})

    async def test_valid_values_pass(self):
        fid = uuid4()
        item = NumericAnswerIn(type="numeric", field_id=fid, value=Decimal("12.5"))
        session = self._session(fid, "Horas", {"min_value": "0", "max_value": "200"})
        await SubmissionService._validate_numeric_ranges(session, [item], {})

    async def test_no_numeric_items_skips_queries(self):
        session = MagicMock()
        session.execute = AsyncMock()
        await SubmissionService._validate_numeric_ranges(session, [SimpleNamespace(type="text")], {})
        session.execute.assert_not_called()


class HistoricalNumericTests(unittest.TestCase):
    def setUp(self):
        # El módulo histórico carga openpyxl y el resto de la aplicación: se importa solo aquí.
        from application.historical import QField, _convert

        self.QField = QField
        self.convert = _convert

    def _field(self, bounds):
        return self.QField(uuid4(), "Personas", "numeric", [], bounds)

    def test_out_of_range_cell_is_reported(self):
        value, err = self.convert(self._field((Decimal(0), Decimal(100), "personas")), "-2")
        self.assertIsNone(value)
        self.assertEqual(err, "«Personas» debe ser mayor o igual a 0 personas.")

    def test_in_range_cell_is_converted(self):
        value, err = self.convert(self._field((Decimal(0), Decimal(100), None)), "42")
        self.assertIsNone(err)
        self.assertEqual(value, Decimal("42"))


if __name__ == "__main__":
    unittest.main()
