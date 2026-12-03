import os
from uuid import UUID

import httpx

from shared.db import UnitOfWork
from shared.infrastructure import valkey_client
from shared.utils.internal_auth import sign_internal_request
from shared.utils.logger import getLogger

from ..repositories import (
    ActorRepository,
    RefreshTokenRepository,
    ResourceRoleRepository,
    SystemRoleRepository,
    TierRepository,
    UserRepository,
)

logger = getLogger(__name__)


class AuthUoW(UnitOfWork):
    users: UserRepository
    system_roles: SystemRoleRepository
    resource_roles: ResourceRoleRepository
    tiers: TierRepository
    tokens: RefreshTokenRepository
    actors: ActorRepository

    def _init_repositories(self) -> None:
        if self.session is None:
            raise RuntimeError(
                "Session is not initialized. Ensure UnitOfWork is used within an 'async with' block."
            )

        self.users = UserRepository(self.session)
        self.system_roles = SystemRoleRepository(self.session)
        self.resource_roles = ResourceRoleRepository(self.session)
        self.tiers = TierRepository(self.session)
        self.tokens = RefreshTokenRepository(self.session)
        self.actors = ActorRepository(self.session)

    def schedule_session_cache_sync(
        self, jti: str, permission_map: dict[str, str], ttl_seconds: int = 3600
    ) -> None:
        """Schedules Valkey dump hook post-commit."""

        async def valkey_write_operation() -> None:
            cache_key = f"session:{jti}:permissions"
            async with valkey_client.pipeline(transaction=True) as pipe:
                pipe.hset(cache_key, mapping=permission_map)
                pipe.expire(cache_key, ttl_seconds)
                await pipe.execute()

        self.add_post_commit_hook(valkey_write_operation)

    def invalidate_session_cache(self, jti: str) -> None:
        """Schedule session deletion from Valkey post-commit."""

        async def valkey_delete_operation() -> None:
            cache_key = f"session:{jti}:permissions"
            await valkey_client.delete(cache_key)

        self.add_post_commit_hook(valkey_delete_operation)

    def _schedule_core_revoke(self, path: str) -> None:
        async def core_revoke_operation() -> None:
            host = os.getenv("HOST_CORE", "core")
            port = os.getenv("PORT_CORE", "4289")
            url = f"http://{host}:{port}{path}"
            headers = sign_internal_request("POST", path)
            try:
                async with httpx.AsyncClient(timeout=5.0) as client:
                    resp = await client.post(url, headers=headers)
                    if resp.status_code >= 400:
                        logger.warning(
                            "Core drive revoke failed (%s) for %s: %s",
                            resp.status_code,
                            path,
                            resp.text,
                        )
            except Exception as exc:
                logger.warning("Core drive revoke unreachable for %s: %s", path, exc)

        self.add_post_commit_hook(core_revoke_operation)

    def revoke_drive_session(self, session_id: UUID) -> None:
        """Schedules Drive temporary access revocation for a session post-commit."""
        self._schedule_core_revoke(f"/private/files/sessions/{session_id}/revoke")

    def revoke_drive_user(self, user_id: UUID) -> None:
        """Schedules Drive temporary access revocation for all sessions of a user post-commit."""
        self._schedule_core_revoke(f"/private/files/users/{user_id}/revoke")
