"""Endpoints privados (Auth -> Core) protegidos con firma HMAC-SHA256."""

from uuid import UUID

from fastapi import APIRouter, Depends, Path

from shared.utils import verify_internal_request

from application.drive_sweeper import revoke_grants_for_session, revoke_grants_for_user

router = APIRouter(
    tags=["Archivos Internos"],
    prefix="/files",
    dependencies=[Depends(verify_internal_request)],
)


@router.post("/sessions/{session_id}/revoke")
async def revoke_session_grants(session_id: UUID = Path()):
    revoked = await revoke_grants_for_session(session_id)
    return {"revoked": revoked}


@router.post("/users/{user_id}/revoke")
async def revoke_user_grants(user_id: UUID = Path()):
    revoked = await revoke_grants_for_user(user_id)
    return {"revoked": revoked}
