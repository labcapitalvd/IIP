from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Path, UploadFile
from fastapi.responses import FileResponse
from shared.utils import AccessContext, get_claims

from application.files import FileAppService
from schemas.files import ResponseUploadedFile

router = APIRouter(tags=["Archivos"], prefix="/files")


def get_file_service() -> FileAppService:
    return FileAppService()


def _user(ctx: AccessContext) -> UUID:
    return UUID(get_claims(token=ctx.access_token)["sub"])


@router.post(
    "",
    response_model=ResponseUploadedFile,
    operation_id="upload_support_file",
    summary="Sube un soporte para un campo `file` (valida tipo y tamaño del campo)",
)
async def upload_file(
    field_id: UUID = Form(..., description="Campo `file` al que pertenece el soporte."),
    file: UploadFile = File(..., description="Archivo a subir"),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    return await service.upload(user_id=_user(ctx), field_id=field_id, upload=file)


@router.get(
    "/{file_id}",
    response_class=FileResponse,
    operation_id="download_support_file",
    summary="Descarga un soporte (quien lo subió, su entidad o un administrador)",
)
async def download_file(
    file_id: UUID = Path(),
    ctx: AccessContext = Depends(),
    service: FileAppService = Depends(get_file_service),
):
    path, name, mime = await service.open(user_id=_user(ctx), file_id=file_id)
    return FileResponse(path, media_type=mime, filename=name)
