from uuid import UUID
from shared.db import BaseRepository
from shared.models import RefreshSession
from sqlalchemy import select, update


class RefreshTokenRepository(BaseRepository[RefreshSession]):
    model = RefreshSession

    @staticmethod
    def _to_uuid(val: UUID | str) -> UUID:
        return UUID(val) if isinstance(val, str) else val

    async def get_by_jti(
        self, user_id: UUID | str, jti: UUID | str
    ) -> RefreshSession | None:
        """
        Gets a token from the db with JTI and checks if ownership
        corresponds to user.
        """
        stmt = select(RefreshSession).where(
            RefreshSession.user_id == self._to_uuid(user_id),
            RefreshSession.jti == self._to_uuid(jti),
        )
        result = await self.session.execute(stmt)
        return result.scalar_one_or_none()

    async def deactivate(self, user_id: UUID | str, jti: UUID | str) -> None:
        """
        Marks a token as inactive. Better than deleting if you want to track 'revoked' tokens for security audits.
        """
        stmt = (
            update(RefreshSession)
            .where(
                RefreshSession.user_id == self._to_uuid(user_id),
                RefreshSession.jti == self._to_uuid(jti),
            )
            .values(is_active=False)
        )
        await self.session.execute(stmt)

    async def deactivate_by_session_id(self, session_id: UUID | str) -> list[UUID]:
        """Deactivates all refresh sessions sharing `session_id` and returns affected JTIs."""
        stmt = (
            update(RefreshSession)
            .where(
                RefreshSession.session_id == self._to_uuid(session_id),
                RefreshSession.is_active.is_(True),
            )
            .values(is_active=False)
            .returning(RefreshSession.jti)
        )
        result = await self.session.execute(stmt)
        return list(result.scalars().all())

    async def deactivate_by_user_id(self, user_id: UUID | str) -> list[UUID]:
        """Deactivates all active refresh sessions for a user and returns affected JTIs."""
        stmt = (
            update(RefreshSession)
            .where(
                RefreshSession.user_id == self._to_uuid(user_id),
                RefreshSession.is_active.is_(True),
            )
            .values(is_active=False)
            .returning(RefreshSession.jti)
        )
        result = await self.session.execute(stmt)
        return list(result.scalars().all())
