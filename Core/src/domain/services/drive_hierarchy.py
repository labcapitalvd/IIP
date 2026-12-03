"""Resolución y creación en caché de la jerarquía de carpetas HU-04 en Google Drive."""

from __future__ import annotations

import os
import re
import unicodedata
from datetime import datetime, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared.models import (
    Actor,
    CardTemplate,
    DriveFolder,
    Field,
    FieldGroup,
    Form,
    Question,
    Section,
)

from domain.services.errors import FileUploadError
from infrastructure.google_drive import GoogleDriveClient

_UNSAFE_SEGMENT_CHARS = re.compile(r'[/\\:*?"<>|\x00-\x1f\x7f]')
_WHITESPACE_RUN = re.compile(r"\s+")
_LEVEL_INDEX_RE = re.compile(r"(?:^|_)[CVIQ](\d+)$", re.IGNORECASE)


def sanitize_segment(raw: str, max_len: int = 80) -> str:
    """Limpia un nombre de carpeta para hacerlo válido y legible en Drive."""
    normalized = unicodedata.normalize("NFKC", (raw or "").strip())
    cleaned = _UNSAFE_SEGMENT_CHARS.sub(" ", normalized)
    cleaned = _WHITESPACE_RUN.sub(" ", cleaned).strip(" .")
    if not cleaned:
        return "Sin nombre"
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .")
    return cleaned or "Sin nombre"


def _format_tree_segment(prefix: str, obj, fallback: str) -> str:
    """Genera nombres cortos tipo árbol (`Componente1`, `Variable2`, `Indicador1`, `Pregunta6`)."""
    if obj is None:
        return fallback
    code = (getattr(obj, "code", None) or "").strip()
    match = _LEVEL_INDEX_RE.search(code)
    if match:
        return f"{prefix}{match.group(1)}"
    order = getattr(obj, "display_order", None)
    if isinstance(order, int) and order > 0:
        return f"{prefix}{order}"
    return sanitize_segment(code or getattr(obj, "label", None) or fallback, max_len=40)


def _format_root_code(code: str | None, label: str | None, fallback: str) -> str:
    """Usa el código corto formateado con guiones bajos (`_`) para entidad y formulario."""
    raw = (code or "").strip() or (label or "").strip() or fallback
    cleaned = sanitize_segment(raw, max_len=50)
    underscored = re.sub(r"[\s\-]+", "_", cleaned)
    underscored = re.sub(r"_+", "_", underscored).strip("_")
    return underscored or fallback


def make_drive_filename(original_name: str) -> str:
    """Genera nombre `nombre_original_dd_mm_aaaa_HH_MM_SS.xxx` preservando extensión."""
    base = os.path.basename((original_name or "").replace("\x00", "")).strip()
    stem, ext = os.path.splitext(base)
    safe_stem = re.sub(r"\s+", "_", sanitize_segment(stem or "soporte", max_len=150))
    safe_ext = re.sub(r"[^a-zA-Z0-9.]", "", ext.lower())[:16]
    try:
        now_local = datetime.now(ZoneInfo("America/Bogota"))
    except Exception:
        now_local = datetime.now(timezone.utc)
    stamp = now_local.strftime("%d_%m_%Y_%H_%M_%S")
    return f"{safe_stem}_{stamp}{safe_ext}"


async def resolve_hu04_segments(
    session: AsyncSession,
    actor: Actor | None,
    field_id: UUID,
    loop_name: str | None = None,
) -> tuple[list[str], UUID]:
    """
    Construye los segmentos de la jerarquía HU-04:
      /{entidad}/{formulario}/ComponenteX/VariableX/IndicadorX/PreguntaX/[{nombre_bucle}/]soporte
    Devuelve `(segments, form_id)`.
    """
    row = (
        await session.execute(
            select(Field, Question, Section, Form)
            .join(FieldGroup, FieldGroup.id == Field.field_group_id)
            .join(CardTemplate, CardTemplate.id == FieldGroup.card_template_id)
            .join(Question, Question.id == CardTemplate.question_id)
            .join(Section, Section.id == Question.section_id)
            .join(Form, Form.id == Section.form_id)
            .where(Field.id == field_id)
        )
    ).first()
    if row is None:
        raise FileUploadError("El campo indicado no pertenece a un formulario válido.")

    _, question, leaf_section, form = row

    all_sections = (
        await session.execute(
            select(Section)
            .options(selectinload(Section.type))
            .where(Section.form_id == form.id)
        )
    ).scalars().all()
    by_id = {s.id: s for s in all_sections}

    by_level: dict[str, Section] = {}
    cursor: Section | None = by_id.get(leaf_section.id) or leaf_section
    seen: set[UUID] = set()
    while cursor is not None and cursor.id not in seen:
        seen.add(cursor.id)
        level_code = (cursor.type.code if cursor.type else "").upper()
        if level_code in ("C", "V", "I") and level_code not in by_level:
            by_level[level_code] = cursor
        cursor = by_id.get(cursor.parent_id) if cursor.parent_id else None

    entity_seg = (
        _format_root_code(actor.code, actor.label, "Entidad")
        if actor is not None
        else "Administracion"
    )
    form_seg = _format_root_code(form.code, form.label, "Formulario")
    comp_seg = _format_tree_segment("Componente", by_level.get("C"), "Sin componente")
    var_seg = _format_tree_segment("Variable", by_level.get("V"), "Sin variable")
    ind_seg = _format_tree_segment("Indicador", by_level.get("I"), "Sin indicador")
    q_seg = _format_tree_segment("Pregunta", question, "Pregunta")

    segments = [entity_seg, form_seg, comp_seg, var_seg, ind_seg, q_seg]
    if getattr(question, "is_loop", False):
        raw_loop = (loop_name or "").strip() or "Bucle"
        loop_seg = re.sub(r"\s+", "_", sanitize_segment(raw_loop, max_len=60))
        segments.append(loop_seg)
    segments.append("soporte")

    return segments, form.id


async def ensure_folder_hierarchy(
    session: AsyncSession,
    drive: GoogleDriveClient,
    root_folder_id: str,
    segments: list[str],
) -> tuple[str, str]:
    """
    Asegura toda la ruta en Google Drive usando caché persistente `files.drive_folders`
    y advisory locks transaccionales para evitar carpetas duplicadas bajo concurrencia.
    """
    current_parent_id = root_folder_id
    current_path = ""
    is_pg = bool(session.bind and session.bind.dialect.name == "postgresql")

    for segment in segments:
        current_path = f"{current_path}/{segment}"
        if is_pg:
            await session.execute(
                text("SELECT pg_advisory_xact_lock(hashtext(:p))"),
                {"p": f"drive_folder:{current_path}"},
            )

        cached = await session.scalar(
            select(DriveFolder).where(DriveFolder.full_path == current_path)
        )
        if cached is not None:
            current_parent_id = cached.drive_folder_id
            continue

        folder_id = await drive.find_or_create_folder(current_parent_id, segment)
        session.add(
            DriveFolder(
                parent_drive_id=current_parent_id,
                segment_name=segment,
                full_path=current_path,
                drive_folder_id=folder_id,
            )
        )
        await session.flush()
        current_parent_id = folder_id

    return current_parent_id, current_path


async def invalidate_folder_cache(session: AsyncSession, full_path: str) -> None:
    """Invalida la caché de la ruta y todos sus prefijos si faltó una carpeta en Drive."""
    parts = [p for p in full_path.strip("/").split("/") if p]
    prefixes = []
    acc = ""
    for part in parts:
        acc = f"{acc}/{part}"
        prefixes.append(acc)
    if prefixes:
        await session.execute(
            delete(DriveFolder).where(DriveFolder.full_path.in_(prefixes))
        )
        await session.flush()
