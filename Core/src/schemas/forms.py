from datetime import datetime
from decimal import Decimal
from typing import Annotated, Optional, List
from uuid import UUID
from annotated_types import Len
from pydantic import Field

from shared.schemas import BaseSchema, UuidSchema

##############################################################################################
# Requests
##############################################################################################


class RequestForm(UuidSchema):
    """Modelo para representar una solicitud de índice."""

    detailed: bool = Field(
        False,
        description="Determinar si se desea obtener información detallada o simple.",
    )


class ChoiceTextInputSchema(BaseSchema):
    """Configuración opcional de texto libre asociado a una opción de selección."""

    is_required: bool = Field(
        default=False, description="Si el texto es obligatorio al elegir esta opción"
    )
    placeholder: str | None = Field(
        default=None, max_length=255, description="Texto de ayuda en el input"
    )
    max_length: int | None = Field(
        default=None, ge=1, le=10000, description="Longitud máxima permitida"
    )


class CreateFieldChoiceRequest(BaseSchema):
    """Modelo para crear opciones de campo (tabla `forms.field_choices`)."""

    code: str = Field(
        ..., min_length=1, max_length=50, description="Código único dentro del campo"
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Etiqueta visible de la opción"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción de la opción"
    )
    display_order: int = Field(default=0, ge=0, description="Orden de visualización")
    text_input: ChoiceTextInputSchema | None = Field(
        default=None,
        description="Si se envía, habilita un cuadro de texto libre al elegir esta opción",
    )


class CreateFieldRequest(BaseSchema):
    """Modelo para crear campos dentro de un grupo (tabla `forms.fields`)."""

    code: str = Field(
        ..., min_length=1, max_length=50, description="Código único dentro del grupo"
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Etiqueta visible del campo"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción del campo"
    )
    required: bool = Field(default=True, description="Si el campo es requerido")
    field_type_id: str | None = Field(
        default=None,
        description="UUID del tipo de campo (tabla reference.field_types). "
        "Alternativa: `field_type_code`.",
    )
    field_type_code: str | None = Field(
        default=None,
        max_length=50,
        description="Código del tipo de campo (boolean, text, numeric, date, "
        "single_choice, multi_choice, file). Alternativa a `field_type_id`.",
    )
    display_order: int = Field(default=0, ge=0, description="Orden de visualización")
    allowed_file_type_codes: list[str] = Field(
        default_factory=list,
        description="Solo para campos `file`: códigos de reference.file_types permitidos",
    )
    custom_file_extensions: list[str] = Field(
        default_factory=list,
        description="Solo para campos `file`: extensiones adicionales con punto (ej. .csv, .sav)",
    )
    max_file_size: int | None = Field(
        default=None,
        gt=0,
        description="Solo para campos `file`: tamaño máximo en bytes (<= máximo de cada tipo)",
    )
    max_files: int | None = Field(
        default=None,
        ge=1,
        le=50,
        description="Solo para campos `file`: cantidad máxima de archivos permitidos (por defecto 1)",
    )
    unit: str | None = Field(
        default=None,
        max_length=50,
        description="Solo para campos `numeric`: unidad de medida (obligatoria)",
    )
    min_value: Decimal | None = Field(
        default=None,
        description="Solo para campos `numeric`: valor mínimo (por defecto 0)",
    )
    max_value: Decimal | None = Field(
        default=None,
        description="Solo para campos `numeric`: valor máximo (opcional)",
    )
    field_choices: list["CreateFieldChoiceRequest"] = Field(
        default_factory=list,
        description="Opciones del campo (solo aplica a tipos de selección)",
    )


class CreateFieldGroupRequest(BaseSchema):
    """Modelo para crear grupos de campos (tabla `forms.field_groups`)."""

    code: str = Field(
        ...,
        min_length=1,
        max_length=50,
        description="Código único dentro del card template",
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Etiqueta visible del grupo"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción del grupo"
    )
    display_order: int = Field(default=0, ge=0, description="Orden de visualización")
    fields: list["CreateFieldRequest"] = Field(
        default_factory=list, description="Campos del grupo"
    )


class CreateCardTemplateRequest(BaseSchema):
    """
    Modelo para la plantilla de tarjeta de una pregunta (tabla `forms.card_templates`).
    Toda pregunta tiene exactamente una, se use o no `is_loop`.
    """

    code: str = Field(
        ..., min_length=1, max_length=50, description="Código único dentro de la pregunta"
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Etiqueta visible de la tarjeta"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción de la tarjeta"
    )
    helper: str | None = Field(
        default=None, description="Texto de ayuda para la tarjeta"
    )
    field_groups: list["CreateFieldGroupRequest"] = Field(
        default_factory=list, description="Grupos de campos de la tarjeta"
    )


class QuestionDependencyRequest(BaseSchema):
    """Condición para mostrar una pregunta (típicamente una pregunta bucle)."""

    question_code: str = Field(
        ...,
        min_length=1,
        max_length=50,
        description="Código de la pregunta Sí/No (misma sección) de la que depende",
    )
    expected_value: bool = Field(
        default=True, description="Valor de la pregunta padre que habilita esta pregunta"
    )


class CreateQuestionRequest(BaseSchema):
    """Modelo para crear preguntas dentro de secciones (tabla `forms.questions`)."""

    code: str = Field(
        ..., min_length=1, max_length=50, description="Código único dentro de la sección"
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Etiqueta visible de la pregunta"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción de la pregunta"
    )
    helper: str | None = Field(None, description="Texto de ayuda para la pregunta")
    required: bool = Field(default=True, description="Si la pregunta es requerida")
    is_loop: bool = Field(
        default=False,
        description="Si la pregunta captura tarjetas repetibles (usa card_template.field_groups en bucle)",
    )
    display_order: int = Field(default=0, ge=0, description="Orden de visualización")
    weight: Decimal = Field(
        default=Decimal("0"),
        ge=0,
        le=100,
        max_digits=5,
        decimal_places=2,
        description="Peso de la pregunta en la calificación manual (puntos sobre 100 en todo el "
        "formulario). Se guarda como criterio de calificación (`grading.criteria`).",
    )
    grading_guide: str | None = Field(
        default=None,
        max_length=4096,
        description="Guía para el calificador: qué debe verificar para puntuar esta pregunta.",
    )
    source_question_code: str | None = Field(
        default=None,
        min_length=1,
        max_length=50,
        description="Código de otra pregunta bucle del formulario (en cualquier componente) "
        "de cuyas tarjetas cuelgan las de esta: cada tarjeta de esta pregunta se refiere a una "
        "tarjeta de la pregunta origen (se muestra su nombre). Requiere `is_loop`.",
    )
    depends_on: "QuestionDependencyRequest | None" = Field(
        default=None,
        description="Si se envía, la pregunta solo se muestra cuando la pregunta padre "
        "tiene el valor esperado (p. ej. bucle 1.1 depende de 1 = Sí)",
    )
    card_template: "CreateCardTemplateRequest" = Field(
        ..., description="Plantilla de tarjeta de la pregunta (obligatoria)"
    )


class CreateSectionRequest(BaseSchema):
    """Modelo para crear secciones del formulario (tabla `forms.sections`)."""

    code: str = Field(
        ..., min_length=1, max_length=50, description="Código único dentro del formulario"
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Etiqueta visible de la sección"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción de la sección"
    )
    helper: str | None = Field(None, description="Texto de ayuda para la sección")
    display_order: int = Field(default=0, ge=0, description="Orden de visualización")
    section_type_id: str | None = Field(
        None, description="UUID del tipo de sección (tabla reference.section_types)"
    )
    section_type_code: str | None = Field(
        None,
        max_length=50,
        description="Código del tipo de sección (V = Variable, I = Indicador). "
        "Alternativa a `section_type_id`.",
    )
    icon: str | None = Field(
        None, max_length=50, description="Nombre del ícono de la sección"
    )
    questions: list["CreateQuestionRequest"] = Field(
        default_factory=list, description="Preguntas de la sección"
    )
    children: list["CreateSectionRequest"] = Field(
        default_factory=list, description="Subsecciones anidadas"
    )


CreateSectionRequest.model_rebuild()


class CreateFormRequest(BaseSchema):
    """Modelo para crear un formulario completo con su estructura (tabla `forms.forms`)."""

    code: str = Field(
        ..., min_length=1, max_length=50, description="Código único del formulario"
    )
    label: str = Field(
        ..., min_length=1, max_length=255, description="Nombre del formulario"
    )
    description: str | None = Field(
        default=None, max_length=4096, description="Descripción del formulario"
    )
    year: int | None = Field(default=None, ge=1900, le=2999, description="Vigencia")
    version: str | None = Field(default=None, max_length=20, description="Versión")
    is_active: bool = Field(default=True, description="Si el formulario está activo")
    sections: list["CreateSectionRequest"] = Field(
        ..., min_length=1, description="Secciones del formulario"
    )


##############################################################################################
# Responses
##############################################################################################


class ResponseFileType(BaseSchema):
    """Tipo de archivo que un campo `file` puede aceptar."""

    code: str
    label: str
    extension: str
    mime_type: str
    category: str
    max_size: int = Field(..., description="Tamaño máximo permitido por el tipo, en bytes")


class ResponseFormStatus(UuidSchema):
    """Estado de un formulario ya creado en el backend."""

    code: str
    label: str
    updated_at: datetime
    has_submissions: bool = Field(..., description="True si ya existen respuestas")
    edition_closed_at: datetime | None = Field(
        default=None, description="Fecha de cierre de la edición (la estructura ya no se puede modificar)."
    )


class ResponseFormCreate(UuidSchema):
    """Modelo de respuesta para la creación/actualización de un formulario."""

    updated_at: datetime | None = Field(default=None, description="Última actualización")

    code: str = Field(..., description="Código del formulario")
    label: str = Field(..., description="Nombre del formulario")
    description: str | None = Field(default=None, description="Descripción del formulario")


class ResponseFormSummary(UuidSchema):
    """Fila de la lista de formularios (GET /forms)."""

    code: str
    label: str
    description: str | None = None
    year: int | None = None
    version: str | None = None
    is_active: bool
    updated_at: datetime
    has_submissions: bool = Field(..., description="True si ya existen respuestas")
    edition_closed_at: datetime | None = Field(
        default=None,
        description="Fecha en que se terminó la edición de la estructura (habilita las cargas históricas).",
    )


class ResponseFieldChoiceTree(UuidSchema):
    code: str
    label: str
    description: str | None = None
    display_order: int
    text_input: ChoiceTextInputSchema | None = None


class ResponseFieldTree(UuidSchema):
    code: str
    label: str
    description: str | None = None
    required: bool
    field_type_code: str
    display_order: int
    allowed_file_type_codes: list[str] = Field(default_factory=list)
    max_file_size: int | None = None
    max_files: int | None = None
    unit: str | None = None
    min_value: float | None = None
    max_value: float | None = None
    field_choices: list[ResponseFieldChoiceTree] = Field(default_factory=list)


class ResponseFieldGroupTree(UuidSchema):
    code: str
    label: str
    description: str | None = None
    display_order: int
    fields: list[ResponseFieldTree] = Field(default_factory=list)


class ResponseCardTemplateTree(UuidSchema):
    code: str
    label: str
    description: str | None = None
    helper: str | None = None
    field_groups: list[ResponseFieldGroupTree] = Field(default_factory=list)


class ResponseQuestionDependency(BaseSchema):
    question_id: UUID = Field(..., description="Pregunta Sí/No (misma sección) de la que depende")
    expected_value: bool


class ResponseQuestionTree(UuidSchema):
    code: str
    label: str
    description: str | None = None
    helper: str | None = None
    required: bool
    is_loop: bool
    display_order: int
    weight: float = Field(default=0, description="Suma de los pesos de sus criterios de calificación")
    grading_guide: str | None = None
    source_question_id: UUID | None = Field(
        default=None, description="Pregunta bucle de cuyas tarjetas cuelgan las de esta."
    )
    depends_on: ResponseQuestionDependency | None = None
    card_template: ResponseCardTemplateTree | None = None


class ResponseSectionTree(UuidSchema):
    code: str
    label: str
    description: str | None = None
    helper: str | None = None
    display_order: int
    section_type_code: str | None = None
    icon: str | None = None
    questions: list[ResponseQuestionTree] = Field(default_factory=list)
    children: list["ResponseSectionTree"] = Field(default_factory=list)


ResponseSectionTree.model_rebuild()


class ResponseFormTree(ResponseFormSummary):
    """Formulario completo (GET /forms/{form_id}), mismo árbol que CreateFormRequest más ids."""

    sections: list[ResponseSectionTree] = Field(default_factory=list)


class ResponseForm(UuidSchema):
    """Modelo para representar un formulario de forma resumida."""

    code: str = Field(..., min_length=1, max_length=50, description="Código del formulario")
    label: str | None = Field(
        None, min_length=1, max_length=512, description="Nombre del formulario"
    )
    description: str | None = Field(
        None, min_length=1, max_length=4096, description="Descripción del formulario"
    )


class ResponseForms(BaseSchema):
    """Modelo para representar una lista de formularios de forma resumida."""

    forms: Annotated[list[ResponseForm], Len(min_length=0, max_length=512)] = Field(
        ..., description="Lista de formularios"
    )
