import hmac
import os
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from uuid_utils import uuid7
from sqlalchemy import select

from domain import PermissionCompiler, TokenDomainService, UserDomainService
from domain import (
    ActorNotFoundError,
    AdminRequiredError,
    AdminRegistrationDisabled,
    DefaultRoleDoesntExist,
    InvalidAdminRegistrationKey,
    InvalidCredentials,
    InvalidUserOperation,
    TokenMalformed,
    UserInactive,
    UserNotFound,
)
from shared.enums import SystemRolesEnum
from shared.models import RefreshSession, User, UserActorLink, UserDetails, UserSystemRoleLink
from shared.utils.hashing import hash_token, verify_token
from shared.utils.logger import getLogger
from shared.utils.tokens import decode_token, decode_token_allow_expired, generate_token

from infrastructure.uow import AuthUoW
from schemas.auth import (
    RequestUpdateUser,
    ResponseMe,
    ResponseMeActorLink,
    ResponseUserListItem,
)

logger = getLogger(__name__)


class AuthAppService:
    """Application orchestrator managing transactions, DB access, and side effects."""

    async def register(
        self,
        username: str,
        email: str,
        password: str,
        actor_id: str | None = None,
        contact_person: str | None = None,
        phone: str | None = None,
    ) -> User:
        async with AuthUoW() as uow:
            existing_user = await uow.users.get_by_username(username)
            default_tier = await uow.tiers.get_default()

            user = UserDomainService.register_user(
                username=username,
                email=email,
                password=password,
                existing_user=existing_user,
                default_tier=default_tier,
            )

            # Every account gets the platform-wide "standard_user" role so it can
            # be told apart from privileged accounts (which are provisioned
            # separately, never through public self-registration).
            default_role = await uow.system_roles.get_by_code(
                SystemRolesEnum.STANDARD_USER.code
            )
            if not default_role:
                raise DefaultRoleDoesntExist()
            user.system_role_links.append(UserSystemRoleLink(system_role=default_role))

            # Optional entity membership (ReBAC): links the new account to the
            # Actor (distrital entity) it represents, if one was selected.
            if actor_id:
                actor = await uow.actors.get_by_id(id=UUID(actor_id))
                if not actor:
                    raise ActorNotFoundError()
                user.actor_links.append(UserActorLink(actor=actor))

            # Optional contact profile — only created when actually provided, so
            # UserDetails' NOT NULL columns are never touched with empty data.
            if contact_person:
                user.details = UserDetails(
                    name=contact_person,
                    phone=phone,
                    email_pro=email,
                )

            uow.users.add(user)
            return user

    async def register_admin(
        self,
        username: str,
        email: str,
        password: str,
        registration_key: str,
        contact_person: str | None = None,
    ) -> User:
        # Admin self-registration only exists where the operator opted in by
        # setting ADMIN_REGISTRATION_KEY; without it the endpoint is closed.
        expected_key = os.getenv("ADMIN_REGISTRATION_KEY", "")
        if not expected_key:
            raise AdminRegistrationDisabled()
        if not hmac.compare_digest(registration_key.encode(), expected_key.encode()):
            raise InvalidAdminRegistrationKey()

        async with AuthUoW() as uow:
            existing_user = await uow.users.get_by_username(
                username
            ) or await uow.users.get_by_email(email)
            admin_tier = await uow.tiers.get_by_code("admin")

            user = UserDomainService.register_user(
                username=username,
                email=email,
                password=password,
                existing_user=existing_user,
                default_tier=admin_tier,
            )
            user.is_verified = True

            admin_role = await uow.system_roles.get_by_code(
                SystemRolesEnum.PLATFORM_ADMIN.code
            )
            if not admin_role:
                raise DefaultRoleDoesntExist()
            user.system_role_links.append(UserSystemRoleLink(system_role=admin_role))

            if contact_person:
                user.details = UserDetails(name=contact_person, email_pro=email)

            uow.users.add(user)
            return user

    async def get_me(self, user_id: UUID) -> ResponseMe:
        """
        Builds the authenticated user's profile straight from the database —
        this is the single source of truth the frontend should hydrate from
        instead of caching profile data locally.
        """
        async with AuthUoW() as uow:
            user = await uow.users.get_with_auth_context(user_id)
            if not user:
                raise UserNotFound()

            return ResponseMe(
                id=user.id,
                username=user.username,
                email=user.email,
                is_active=user.is_active,
                is_verified=user.is_verified,
                tier=user.tier.code if user.tier else None,
                system_roles=[
                    link.system_role.code
                    for link in user.system_role_links
                    if link.system_role
                ],
                actor_links=[
                    ResponseMeActorLink(
                        actor_id=link.actor_id,
                        actor_label=link.actor.label if link.actor else "",
                        resource_role=link.resource_role.code
                        if link.resource_role
                        else None,
                    )
                    for link in user.actor_links
                ],
                name=user.details.name if user.details else None,
                phone=user.details.phone if user.details else None,
            )

    # -------------------------------------------------------------------------
    # Administración de usuarios (solo administradores)
    # -------------------------------------------------------------------------

    @staticmethod
    async def _require_admin(uow: AuthUoW, requester_id: UUID) -> None:
        if not await uow.users.is_admin(requester_id):
            raise AdminRequiredError()

    @staticmethod
    def _to_list_item(user: User) -> ResponseUserListItem:
        link = user.actor_links[0] if user.actor_links else None
        actor = link.actor if link else None
        segment = actor.actor_segment if actor else None
        return ResponseUserListItem(
            id=user.id,
            username=user.username,
            email=user.email,
            is_active=user.is_active,
            updated_at=user.updated_at,
            system_roles=[
                l.system_role.code for l in user.system_role_links if l.system_role
            ],
            actor_id=actor.id if actor else None,
            actor_label=actor.label if actor else None,
            actor_segment_label=segment.label if segment else None,
            resource_role_code=link.resource_role.code if link and link.resource_role else None,
            contact_person=user.details.name if user.details else None,
            phone=user.details.phone if user.details else None,
        )

    async def list_users(self, requester_id: UUID) -> list[ResponseUserListItem]:
        async with AuthUoW() as uow:
            await self._require_admin(uow, requester_id)
            users = await uow.users.list_with_links()
            return [self._to_list_item(u) for u in users]

    async def update_user(
        self, requester_id: UUID, user_id: UUID, data: RequestUpdateUser
    ) -> None:
        async with AuthUoW() as uow:
            await self._require_admin(uow, requester_id)
            user = await uow.users.get_with_details(user_id)
            if not user:
                raise UserNotFound()
            if data.is_active is not None:
                user.is_active = data.is_active
                if data.is_active is False:
                    jtis = await uow.tokens.deactivate_by_user_id(user_id)
                    for j in jtis:
                        uow.invalidate_session_cache(jti=str(j))
                    uow.revoke_drive_user(user_id)
            if data.contact_person is not None or data.phone is not None:
                if user.details is None:
                    if not data.contact_person:
                        raise InvalidUserOperation("contact_person is required to create the profile.")
                    user.details = UserDetails(
                        name=data.contact_person, phone=data.phone, email_pro=user.email
                    )
                else:
                    if data.contact_person is not None:
                        user.details.name = data.contact_person
                    if data.phone is not None:
                        user.details.phone = data.phone
            if data.resource_role_code is not None:
                actor_link = await uow.session.scalar(
                    select(UserActorLink).where(UserActorLink.user_id == user_id)
                )
                resource_role = await uow.resource_roles.get_by_code(data.resource_role_code)
                if actor_link is None or resource_role is None:
                    raise InvalidUserOperation("Entity role can only be set for a linked account.")
                actor_link.resource_role_id = resource_role.id

    async def delete_user(self, requester_id: UUID, user_id: UUID) -> None:
        async with AuthUoW() as uow:
            await self._require_admin(uow, requester_id)
            if requester_id == user_id:
                raise InvalidUserOperation("An administrator cannot delete their own account.")
            user = await uow.users.get_by_id(id=user_id)
            if not user:
                raise UserNotFound()
            jtis = await uow.tokens.deactivate_by_user_id(user_id)
            for j in jtis:
                uow.invalidate_session_cache(jti=str(j))
            uow.revoke_drive_user(user_id)
            await uow.users.delete(user)

    async def login(self, username: str, password: str) -> tuple[str, str]:
        async with AuthUoW() as uow:
            user = await uow.users.get_by_username(username)
            if user is None and "@" in username:
                user = await uow.users.get_by_email(username.lower())
            user = UserDomainService.verify_credentials(user=user, password=password)

            session_id = UUID(bytes=uuid7().bytes)
            return await self._issue_tokens_internal(
                user_id=user.id,
                username=user.username,
                uow=uow,
                session_id=session_id,
            )

    async def reauth(self, client_refresh_token: str) -> tuple[str, str]:
        async with AuthUoW() as uow:
            db_token, decoded = await self._verify_and_deactivate_session(
                client_refresh_token=client_refresh_token, uow=uow
            )

            # Defensive narrowing for static analyzers when ignore_missing is False
            assert db_token is not None

            return await self._issue_tokens_internal(
                user_id=db_token.user_id,
                username=decoded["username"],
                uow=uow,
                session_id=db_token.session_id,
            )

    @staticmethod
    def _extract_session_id_for_logout(
        client_refresh_token: str | None, access_token: str | None
    ) -> UUID | None:
        if client_refresh_token:
            try:
                dec = decode_token_allow_expired(
                    token=client_refresh_token, expected_type="refresh"
                )
                raw_sid = dec.claims.get("sid") or dec.claims.get("jti")
                if raw_sid:
                    return UUID(str(raw_sid))
            except Exception as exc:
                logger.warning("Could not decode refresh token during logout: %s", exc)

        if access_token:
            raw = access_token.strip()
            if raw.lower().startswith("bearer "):
                raw = raw[7:].strip()
            if raw:
                try:
                    dec = decode_token_allow_expired(
                        token=raw, expected_type="access"
                    )
                    raw_sid = dec.claims.get("sid")
                    if raw_sid:
                        return UUID(str(raw_sid))
                except Exception as exc:
                    logger.warning("Could not decode access token during logout: %s", exc)

        return None

    async def logout(
        self, client_refresh_token: str | None, access_token: str | None = None
    ) -> None:
        session_id = self._extract_session_id_for_logout(
            client_refresh_token=client_refresh_token,
            access_token=access_token,
        )
        if session_id is None:
            return

        async with AuthUoW() as uow:
            jtis = await uow.tokens.deactivate_by_session_id(session_id)
            for j in jtis:
                uow.invalidate_session_cache(jti=str(j))
            uow.revoke_drive_session(session_id)

    async def delete_account(self, username: str, password: str) -> User:
        async with AuthUoW() as uow:
            user = await uow.users.get_by_username(username)
            user = UserDomainService.verify_credentials(user=user, password=password)

            jtis = await uow.tokens.deactivate_by_user_id(user.id)
            for j in jtis:
                uow.invalidate_session_cache(jti=str(j))
            uow.revoke_drive_user(user.id)
            await uow.users.delete(user)
            return user

    # -------------------------------------------------------------------------
    # Private Helpers
    # -------------------------------------------------------------------------

    async def _verify_and_deactivate_session(
        self, client_refresh_token: str, uow: AuthUoW, ignore_missing: bool = False
    ) -> tuple[RefreshSession | None, dict[str, Any]]:
        """Extracts, verifies, and revokes a refresh session atomically within a UoW context."""
        try:
            dec = decode_token(token=client_refresh_token, expected_type="refresh")
            decoded = dec.claims
            jti = UUID(str(decoded["jti"]))
            user_id = UUID(str(decoded["sub"]))
        except Exception as e:
            logger.warning("Invalid refresh token payload: %s", e)
            raise TokenMalformed() from e

        raw_session = await uow.tokens.get_by_jti(user_id=user_id, jti=jti)

        if raw_session is None and ignore_missing:
            return None, decoded

        # Domain validation: raises TokenRevoked or TokenExpired if invalid
        db_token = TokenDomainService.validate_refresh_session(
            session=raw_session, current_time=datetime.now(timezone.utc)
        )

        # Cryptographic verification
        try:
            verify_token(token=client_refresh_token, hashed_token=db_token.refresh_hash)
        except Exception as e:
            logger.warning("Cryptographic hash mismatch for jti=%s: %s", jti, e)
            raise InvalidCredentials() from e

        # Deactivate session & queue Valkey cache purge
        await uow.tokens.deactivate(user_id=user_id, jti=jti)
        uow.invalidate_session_cache(jti=str(jti))

        return db_token, decoded

    async def _issue_tokens_internal(
        self,
        user_id: UUID,
        username: str,
        uow: AuthUoW,
        session_id: UUID,
    ) -> tuple[str, str]:
        """Generates JWTs, persists session tracking model, and schedules cache sync."""
        client_access_token, _, _ = generate_token(
            user_id=user_id,
            username=username,
            token_type="access",
            session_id=session_id,
        )
        client_refresh_token, expr, jti = generate_token(
            user_id=user_id,
            username=username,
            token_type="refresh",
            session_id=session_id,
        )
        assert jti is not None, "Refresh token must have a JTI"

        user_context = await uow.users.get_with_auth_context(user_id)
        if not user_context or not user_context.is_active:
            raise UserInactive()

        parsed_jti = UUID(jti) if isinstance(jti, str) else jti

        db_token = RefreshSession(
            jti=parsed_jti,
            session_id=session_id,
            user_id=user_id,
            refresh_hash=hash_token(token=client_refresh_token),
            is_active=True,
            expires_at=datetime.fromtimestamp(expr, tz=timezone.utc),
        )
        uow.tokens.add(db_token)

        permission_map = PermissionCompiler.compile(user_context)
        ttl = max(0, expr - int(datetime.now(timezone.utc).timestamp()))

        uow.schedule_session_cache_sync(
            jti=str(parsed_jti), permission_map=permission_map, ttl_seconds=ttl
        )

        return client_access_token, client_refresh_token
