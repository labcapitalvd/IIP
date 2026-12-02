"""Endpoints públicos para subida directa a Google Drive y acceso temporal."""

from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Header, Path, status
from fastapi.responses import FileResponse
from shared.schemas import ResponseMessageSchema
from shared.utils import AccessContext, get_claims

from application.files import FileAppService
from schemas.files import (
    RequestCompleteDriveUpload,
    RequestInitDriveUpload,
    ResponseFileAccess,
    ResponseInitDriveUpload,
    ResponseUploadedFile,
)

router = APIRouter(tags=["Archivos"], prefix="/files")


def get_file_service() -> FileAppService:
    return FileAppService()


def _identity(ctx: AccessContext) -> tuple[UUID, UUID | None]:
    claims = get_claims(token=ctx.access_token)
    user_id = UUID(str(claims["sub"]))
    raw_sid = claims.get("sid")
    session_id = UUID(str(raw_sid)) if raw_sid else None
    return user_id, session_id


@router.post(
    "/uploads/init",
    response_model=ResponseInitDriveUpload,
    operation_id="init_drive_support_upload",
    summary="Abre una sesión de subida directa hacia Google Drive para un campo `file`",
)
async def init_drive_upload(
    body: RequestInitDriveUpload,
    origin: str | None = Header(default=None, alias="Origin"),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    user_id, session_id = _identity(ctx)
    return await service.init_drive_upload(
        user_id=user_id,
        session_id=session_id,
        origin=origin,
        payload=body,
    )


@router.post(
    "/uploads/{upload_id}/complete",
    response_model=ResponseUploadedFile,
    operation_id="complete_drive_support_upload",
    summary="Verifica en Google Drive la subida completada y registra el soporte en BD",
)
async def complete_drive_upload(
    upload_id: UUID = Path(),
    body: RequestCompleteDriveUpload | None = Body(default=None),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    user_id, session_id = _identity(ctx)
    return await service.complete_drive_upload(
        user_id=user_id,
        session_id=session_id,
        upload_id=upload_id,
        replace_file_id=body.replace_file_id if body else None,
    )


@router.delete(
    "/uploads/{upload_id}",
    response_model=ResponseMessageSchema,
    operation_id="cancel_drive_support_upload",
    summary="Cancela una subida directa en curso y limpia residuos en Google Drive",
)
async def cancel_drive_upload(
    upload_id: UUID = Path(),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    user_id, session_id = _identity(ctx)
    await service.cancel_drive_upload(
        user_id=user_id,
        session_id=session_id,
        upload_id=upload_id,
    )
    return ResponseMessageSchema(message="ok")


@router.post(
    "/{file_id}/access",
    response_model=ResponseFileAccess,
    operation_id="request_support_file_access",
    summary="Habilita temporalmente acceso de lectura en Drive para ver/descargar el soporte",
)
async def request_file_access(
    file_id: UUID = Path(),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    user_id, session_id = _identity(ctx)
    return await service.request_file_access(
        user_id=user_id,
        session_id=session_id,
        file_id=file_id,
    )


@router.post(
    "",
    include_in_schema=False,
    operation_id="upload_support_file_deprecated",
)
async def upload_file_deprecated():
    raise HTTPException(
        status_code=status.HTTP_410_GONE,
        detail="La carga directa al backend fue retirada; usa /public/files/uploads/init.",
    )


@router.get(
    "/{file_id}",
    response_class=FileResponse,
    operation_id="download_support_file",
    summary="Descarga un soporte legado almacenado en disco local",
)
async def download_file(
    file_id: UUID = Path(),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    user_id, _ = _identity(ctx)
    path, name, mime = await service.open(user_id=user_id, file_id=file_id)
    return FileResponse(path, media_type=mime, filename=name)
