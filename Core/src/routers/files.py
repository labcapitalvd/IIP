"""Endpoints públicos para subida directa a Google Drive y acceso temporal."""

from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Header, Path, status
from fastapi.responses import FileResponse
from shared.schemas import ResponseMessageSchema
from shared.utils import AccessContext, get_claims

from application.drive_admin import DriveAdminAppService
from application.files import FileAppService
from schemas.files import (
    RequestCompleteDriveUpload,
    RequestDriveAllowedOrigins,
    RequestDriveManualConfig,
    RequestDriveOAuthCallback,
    RequestDriveOAuthStart,
    RequestInitDriveUpload,
    ResponseDriveConfigStatus,
    ResponseDriveOAuthStart,
    ResponseDriveTest,
    ResponseFileAccess,
    ResponseInitDriveUpload,
    ResponseUploadedFile,
)

router = APIRouter(tags=["Archivos"], prefix="/files")


def get_file_service() -> FileAppService:
    return FileAppService()


def get_drive_admin_service() -> DriveAdminAppService:
    return DriveAdminAppService()


def _identity(ctx: AccessContext) -> tuple[UUID, UUID | None]:
    claims = get_claims(token=ctx.access_token)
    user_id = UUID(str(claims["sub"]))
    raw_sid = claims.get("sid")
    session_id = UUID(str(raw_sid)) if raw_sid else None
    return user_id, session_id


@router.get(
    "/admin/drive/status",
    response_model=ResponseDriveConfigStatus,
    operation_id="get_drive_admin_status",
    summary="Estado actual de la integración de Google Drive (solo admin)",
)
async def get_drive_admin_status(
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    return await service.get_status(user_id)


@router.post(
    "/admin/drive/oauth/start",
    response_model=ResponseDriveOAuthStart,
    operation_id="start_drive_admin_oauth",
    summary="Genera URL de autorización OAuth2 de Google Drive (solo admin)",
)
async def start_drive_admin_oauth(
    body: RequestDriveOAuthStart,
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    return await service.start_oauth(user_id, body)


@router.post(
    "/admin/drive/oauth/callback",
    response_model=ResponseDriveConfigStatus,
    operation_id="complete_drive_admin_oauth",
    summary="Intercambia código OAuth2, cifra credenciales y las guarda en BD (solo admin)",
)
async def complete_drive_admin_oauth(
    body: RequestDriveOAuthCallback,
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    return await service.complete_oauth(user_id, body)


@router.post(
    "/admin/drive/config",
    response_model=ResponseDriveConfigStatus,
    operation_id="save_drive_admin_manual_config",
    summary="Guarda manualmente credenciales OAuth2 cifradas en BD (solo admin)",
)
async def save_drive_admin_manual_config(
    body: RequestDriveManualConfig,
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    return await service.save_manual_config(user_id, body)


@router.post(
    "/admin/drive/test",
    response_model=ResponseDriveTest,
    operation_id="test_drive_admin_connection",
    summary="Prueba la conexión activa con Google Drive (solo admin)",
)
async def test_drive_admin_connection(
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    return await service.test_connection(user_id)


@router.put(
    "/admin/drive/origins",
    response_model=ResponseDriveConfigStatus,
    operation_id="update_drive_admin_origins",
    summary="Actualiza orígenes permitidos para subida directa a Drive (solo admin)",
)
async def update_drive_admin_origins(
    body: RequestDriveAllowedOrigins,
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    return await service.update_allowed_origins(user_id, body)


@router.delete(
    "/admin/drive/config",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="disconnect_drive_admin",
    summary="Desvincula la cuenta de Google Drive guardada en BD (solo admin)",
)
async def disconnect_drive_admin(
    ctx: AccessContext = Depends(),
    service: DriveAdminAppService = Depends(get_drive_admin_service),
):
    user_id, _ = _identity(ctx)
    await service.disconnect(user_id)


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
