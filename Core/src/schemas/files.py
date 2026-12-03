from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID
from annotated_types import Len
from pydantic import BaseModel, Field
from fastapi import UploadFile

from shared.schemas import UuidSchema

##############################################################################################
# Requests
##############################################################################################


class RequestFile(UuidSchema):
    """Request body for getting a file."""


class RequestCreateFile:
    """Request body for creating a file."""

    file: UploadFile = Field(..., description="Archivo a subir")


class RequestEditFile(UuidSchema):
    """Request body for editing a file."""

    filename: str = Field(
        ...,
        min_length=1,
        max_length=256,
        description="Recibe el nuevo nombre del archivo",
    )


class RequestDeleteFile(UuidSchema):
    """Request body for deleting a file."""


##############################################################################################
# Responses
##############################################################################################


class ResponseFile(UuidSchema):
    """Modelo para representar un archivo de respuesta."""


class ResponseFiles(ResponseFile):
    """Modelo para representar un listado de archivos de respuesta."""

    files: Annotated[list[str], Len(min_length=1, max_length=512)] = Field(
        ..., description="Lista de archivos"
    )


class ResponseUploadedFile(UuidSchema):
    """Archivo ya almacenado; su `id` se envía como valor de la respuesta `file`."""

    filename: str
    size: int = Field(..., description="Tamaño en bytes")
    mime_type: str
    filehash: str | None = None


class RequestInitDriveUpload(BaseModel):
    """Solicitud ligera para abrir una sesión de subida directa hacia Google Drive."""

    field_id: UUID
    filename: str = Field(..., min_length=1, max_length=255)
    mime_type: str = Field(default="application/octet-stream", min_length=1, max_length=255)
    size: int = Field(..., gt=0, description="Tamaño exacto del archivo en bytes")
    loop_name: str | None = Field(default=None, max_length=255)
    filehash: str | None = Field(
        default=None, min_length=64, max_length=64, pattern=r"^[a-fA-F0-9]{64}$"
    )
    existing_file_ids: list[UUID] | None = Field(default=None, max_length=50)


class RequestCompleteDriveUpload(BaseModel):
    """Confirmación opcional de subida con identificador de soporte previo a sobrescribir."""

    replace_file_id: UUID | None = None


class ResponseInitDriveUpload(BaseModel):
    """URL resumable temporal de Google Drive para subida directa desde el navegador."""

    upload_id: UUID
    upload_url: str
    chunk_size: int
    expires_at: datetime


class ResponseFileAccess(BaseModel):
    """Enlace temporal para visualizar/descargar el soporte tras validar sesión y política."""

    storage_provider: Literal["google_drive", "local"]
    view_url: str
    download_url: str
    filename: str
    mime_type: str
    size: int
    expires_at: datetime | None = None


class RequestDriveOAuthStart(BaseModel):
    """Inicia flujo OAuth2 de Google Drive desde el panel administrativo."""

    client_id: str = Field(..., min_length=5, max_length=255)
    client_secret: str = Field(..., min_length=5, max_length=255)
    redirect_uri: str = Field(..., min_length=5, max_length=512)
    root_folder_name: str = Field(default="IIP_2027_Soportes", min_length=1, max_length=255)
    root_folder_id: str | None = Field(default=None, max_length=128)
    allowed_origins: str | None = Field(default=None, max_length=2048)


class ResponseDriveOAuthStart(BaseModel):
    auth_url: str


class RequestDriveOAuthCallback(BaseModel):
    code: str = Field(..., min_length=1, max_length=2048)
    state: str = Field(..., min_length=8, max_length=255)


class RequestDriveManualConfig(BaseModel):
    """Permite registrar manualmente credenciales OAuth2 (client_id, secret, refresh_token)."""

    client_id: str = Field(..., min_length=5, max_length=255)
    client_secret: str = Field(..., min_length=5, max_length=255)
    refresh_token: str = Field(..., min_length=5, max_length=2048)
    root_folder_name: str = Field(default="IIP_2027_Soportes", min_length=1, max_length=255)
    root_folder_id: str | None = Field(default=None, max_length=128)
    allowed_origins: str | None = Field(default=None, max_length=2048)


class RequestDriveAllowedOrigins(BaseModel):
    allowed_origins: str | None = Field(default=None, max_length=2048)


class ResponseDriveConfigStatus(BaseModel):
    configured: bool
    source: Literal["database", "secret", "env"] | None = None
    connected_email: str | None = None
    root_folder_id: str | None = None
    root_folder_name: str | None = None
    allowed_origins: str | None = None
    client_id_masked: str | None = None
    updated_at: datetime | None = None


class ResponseDriveTest(BaseModel):
    ok: bool
    connected_email: str | None = None
    root_folder_id: str | None = None
    root_folder_name: str | None = None
