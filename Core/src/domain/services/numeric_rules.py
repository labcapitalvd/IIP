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


def numeric_spec(
    rules: Mapping[str, str | None],
) -> tuple[Decimal, Decimal | None, str | None, str, int | None]:
    """`numeric_bounds` + tipo de número (HU-32): (mín, máx, unidad, «integer»|«decimal», decimales)."""
    minimum, maximum, unit = numeric_bounds(rules)
    kind = "integer" if rules.get("numeric_kind") == "integer" else "decimal"
    raw = rules.get("decimals")
    decimals = int(raw) if raw and str(raw).isdigit() and int(raw) > 0 else None
    return minimum, maximum, unit, kind, decimals


def _fmt(value: Decimal) -> str:
    text = format(value.normalize(), "f")
    return text.replace(".", ",")


def numeric_range_error(
    label: str,
    value: Decimal,
    minimum: Decimal,
    maximum: Decimal | None,
    unit: str | None = None,
    kind: str = "decimal",
    decimals: int | None = None,
) -> str | None:
    """Mensaje en español si `value` incumple el tipo (HU-32) o está fuera de [mínimo, máximo]; `None` si cumple."""
    suffix = f" {unit}" if unit else ""
    if not value.is_finite():
        return f"«{label}» debe ser un número."
    if kind == "integer" and value != value.to_integral_value():
        return f"«{label}» debe ser un número entero (sin decimales)."
    if kind == "decimal" and decimals is not None and -value.as_tuple().exponent > decimals:
        # `1.50` se acepta con 1 decimal: se normaliza antes de contar.
        places = -value.normalize().as_tuple().exponent
        if places > decimals:
            return f"«{label}» admite máximo {decimals} decimal(es)."
    if value < minimum:
        return f"«{label}» debe ser mayor o igual a {_fmt(minimum)}{suffix}."
    if maximum is not None and value > maximum:
        return f"«{label}» debe ser menor o igual a {_fmt(maximum)}{suffix}."
    return None
