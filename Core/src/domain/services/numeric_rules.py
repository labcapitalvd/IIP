"""Regla de rango de los campos numéricos (HU-31).

El constructor guarda en `rules.field_rules` la unidad (`unit`), el mínimo (`min_value`) y el máximo
opcional (`max_value`) de cada campo numérico. Sin regla de mínimo se asume 0, igual que en el
constructor y en el portal de la entidad.
"""

from decimal import Decimal, InvalidOperation
from typing import Mapping

DEFAULT_MIN = Decimal(0)


def _to_decimal(raw: str | None) -> Decimal | None:
    if raw in (None, ""):
        return None
    try:
        value = Decimal(str(raw))
    except InvalidOperation:
        return None
    return value if value.is_finite() else None


def numeric_bounds(rules: Mapping[str, str | None]) -> tuple[Decimal, Decimal | None, str | None]:
    """(mínimo, máximo, unidad) a partir de las reglas `{código: valor}` de un campo."""
    minimum = _to_decimal(rules.get("min_value"))
    return (
        DEFAULT_MIN if minimum is None else minimum,
        _to_decimal(rules.get("max_value")),
        (rules.get("unit") or "").strip() or None,
    )


def _fmt(value: Decimal) -> str:
    text = format(value.normalize(), "f")
    return text.replace(".", ",")


def numeric_range_error(
    label: str,
    value: Decimal,
    minimum: Decimal,
    maximum: Decimal | None,
    unit: str | None = None,
) -> str | None:
    """Mensaje en español si `value` está fuera de [mínimo, máximo]; `None` si cumple."""
    suffix = f" {unit}" if unit else ""
    if not value.is_finite():
        return f"«{label}» debe ser un número."
    if value < minimum:
        return f"«{label}» debe ser mayor o igual a {_fmt(minimum)}{suffix}."
    if maximum is not None and value > maximum:
        return f"«{label}» debe ser menor o igual a {_fmt(maximum)}{suffix}."
    return None
