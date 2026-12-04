"""Pruebas unitarias para tokens (`exp` + `sid`), rotación reauth y hooks de revocación en Auth."""

from __future__ import annotations

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

# Garantiza secretos efímeros si el entorno de test no monta /run/secrets.
_SECRETS_DIR = Path("/run/secrets")
if not os.path.exists("/run/secrets/jwt_private_key"):
    from joserfc.jwk import OKPKey

    _SECRETS_DIR.mkdir(parents=True, exist_ok=True)
    _priv = OKPKey.generate_key("Ed25519")
    (_SECRETS_DIR / "jwt_private_key").write_bytes(_priv.as_pem(private=True))
    (_SECRETS_DIR / "jwt_public_key").write_bytes(_priv.as_pem(private=False))

os.environ.setdefault("FERNET_PASSWORD", "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=")
os.environ.setdefault("POSTGRES_PASSWORD", "test_pg_pass")
os.environ.setdefault("VALKEY_PASSWORD", "test_vk_pass")

AUTH_SRC = Path(__file__).resolve().parents[1] / "src"
if AUTH_SRC.exists() and str(AUTH_SRC) not in sys.path:
    sys.path.insert(0, str(AUTH_SRC))
elif "/api" not in sys.path:
    sys.path.insert(0, "/api")

from joserfc import jwt as jose_jwt  # noqa: E402
from shared.utils.tokens import config as tok_cfg  # noqa: E402
from shared.utils.tokens.errors import TokenExpiredError  # noqa: E402
from shared.utils.tokens.tokens import (  # noqa: E402
    decode_token,
    decode_token_allow_expired,
    generate_token,
)
from application.auth_app_service import AuthAppService  # noqa: E402
from schemas.auth import RequestUpdateUser  # noqa: E402


class _FakeUoW:
    def __init__(self) -> None:
        self.tokens = MagicMock()
        self.tokens.add = MagicMock()
        self.tokens.deactivate = AsyncMock()
        self.tokens.deactivate_by_session_id = AsyncMock(return_value=[uuid4()])
        self.tokens.deactivate_by_user_id = AsyncMock(return_value=[uuid4()])
        self.tokens.get_by_jti = AsyncMock()
        self.users = MagicMock()
        self.users.get_by_username = AsyncMock()
        self.users.get_by_email = AsyncMock()
        self.users.get_by_id = AsyncMock()
        self.users.get_with_details = AsyncMock()
        self.users.get_with_auth_context = AsyncMock()
        self.users.delete = AsyncMock()
        self.invalidated_jtis: list[str] = []
        self.revoked_sessions: list[UUID] = []
        self.revoked_users: list[UUID] = []
        self.synced_cache: list[str] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        return None

    def invalidate_session_cache(self, jti: str) -> None:
        self.invalidated_jtis.append(jti)

    def schedule_session_cache_sync(self, jti: str, permission_map, ttl_seconds: int = 3600) -> None:
        self.synced_cache.append(jti)

    def revoke_drive_session(self, session_id: UUID) -> None:
        self.revoked_sessions.append(session_id)

    def revoke_drive_user(self, user_id: UUID) -> None:
        self.revoked_users.append(user_id)


class TestDriveAuthSessions(unittest.IsolatedAsyncioTestCase):
    def test_expired_jwt_is_rejected_and_allow_expired_decodes_sid(self) -> None:
        uid = uuid4()
        sid = uuid4()
        token, _, _ = generate_token(uid, "entidad1", token_type="access", session_id=sid)
        decoded = decode_token(token, expected_type="access")
        self.assertEqual(decoded.claims["sid"], str(sid))

        now = datetime.now(timezone.utc)
        expired_claims = {
            "sub": str(uid),
            "username": "entidad1",
            "token_type": "access",
            "sid": str(sid),
            "iat": int((now - timedelta(minutes=60)).timestamp()),
            "exp": int((now - timedelta(minutes=30)).timestamp()),
        }
        expired_tok = jose_jwt.encode(
            {"typ": "JWT", "alg": "Ed25519"},
            expired_claims,
            tok_cfg.PRIVATE_KEY,
            registry=tok_cfg.REGISTRY,
        )
        with self.assertRaises(TokenExpiredError):
            decode_token(expired_tok, expected_type="access")

        tolerated = decode_token_allow_expired(expired_tok, expected_type="access")
        self.assertEqual(tolerated.claims["sid"], str(sid))

    async def test_login_creates_sid_and_reauth_preserves_same_sid(self) -> None:
        uid = uuid4()
        fake_uow = _FakeUoW()
        fake_user = SimpleNamespace(id=uid, username="entidad1", is_active=True)
        fake_auth_ctx = SimpleNamespace(
            id=uid,
            is_active=True,
            tier=SimpleNamespace(code="free"),
            system_role_links=[],
            actor_links=[],
        )
        fake_uow.users.get_by_username.return_value = fake_user
        fake_uow.users.get_with_auth_context.return_value = fake_auth_ctx

        svc = AuthAppService()
        with (
            patch("application.auth_app_service.AuthUoW", return_value=fake_uow),
            patch(
                "application.auth_app_service.UserDomainService.verify_credentials",
                return_value=fake_user,
            ),
            patch(
                "application.auth_app_service.PermissionCompiler.compile",
                return_value={"role": "entity"},
            ),
        ):
            access_1, refresh_1 = await svc.login("entidad1", "secret")

        sid_login = UUID(decode_token(access_1, expected_type="access").claims["sid"])
        self.assertEqual(
            decode_token(refresh_1, expected_type="refresh").claims["sid"],
            str(sid_login),
        )
        persisted_session_1 = fake_uow.tokens.add.call_args.args[0]
        self.assertEqual(persisted_session_1.session_id, sid_login)

        # Ahora simulamos reauth con rotación manteniendo sid_login.
        fake_uow_reauth = _FakeUoW()
        fake_uow_reauth.users.get_with_auth_context.return_value = fake_auth_ctx
        db_tok = SimpleNamespace(
            user_id=uid,
            jti=persisted_session_1.jti,
            session_id=sid_login,
            refresh_hash="hashed",
            is_active=True,
            expires_at=datetime.now(timezone.utc) + timedelta(days=1),
        )
        fake_uow_reauth.tokens.get_by_jti.return_value = db_tok

        with (
            patch("application.auth_app_service.AuthUoW", return_value=fake_uow_reauth),
            patch("application.auth_app_service.verify_token", return_value=True),
            patch(
                "application.auth_app_service.PermissionCompiler.compile",
                return_value={"role": "entity"},
            ),
        ):
            access_2, refresh_2 = await svc.reauth(refresh_1)

        self.assertEqual(
            decode_token(access_2, expected_type="access").claims["sid"],
            str(sid_login),
        )
        self.assertEqual(
            decode_token(refresh_2, expected_type="refresh").claims["sid"],
            str(sid_login),
        )
        persisted_session_2 = fake_uow_reauth.tokens.add.call_args.args[0]
        self.assertEqual(persisted_session_2.session_id, sid_login)
        self.assertNotEqual(persisted_session_2.jti, persisted_session_1.jti)

    async def test_logout_tolerates_expired_refresh_and_falls_back_to_bearer(self) -> None:
        uid = uuid4()
        sid = uuid4()
        now = datetime.now(timezone.utc)
        expired_refresh = jose_jwt.encode(
            {"typ": "JWT", "alg": "Ed25519"},
            {
                "sub": str(uid),
                "username": "entidad1",
                "token_type": "refresh",
                "jti": str(uuid4()),
                "sid": str(sid),
                "iat": int((now - timedelta(days=10)).timestamp()),
                "exp": int((now - timedelta(days=1)).timestamp()),
            },
            tok_cfg.PRIVATE_KEY,
            registry=tok_cfg.REGISTRY,
        )

        fake_uow = _FakeUoW()
        svc = AuthAppService()
        with patch("application.auth_app_service.AuthUoW", return_value=fake_uow):
            await svc.logout(client_refresh_token=expired_refresh)

        fake_uow.tokens.deactivate_by_session_id.assert_awaited_once_with(sid)
        self.assertEqual(fake_uow.revoked_sessions, [sid])

        # Fallback por header Bearer si no llegó cookie refresh.
        access_tok, _, _ = generate_token(uid, "entidad1", token_type="access", session_id=sid)
        fake_uow_2 = _FakeUoW()
        with patch("application.auth_app_service.AuthUoW", return_value=fake_uow_2):
            await svc.logout(client_refresh_token=None, access_token=f"Bearer {access_tok}")

        fake_uow_2.tokens.deactivate_by_session_id.assert_awaited_once_with(sid)
        self.assertEqual(fake_uow_2.revoked_sessions, [sid])

    async def test_deactivate_and_delete_user_revoke_drive_grants(self) -> None:
        admin_id = uuid4()
        target_id = uuid4()
        fake_uow = _FakeUoW()
        target_user = SimpleNamespace(id=target_id, is_active=True, details=None)
        fake_uow.users.get_with_details.return_value = target_user
        fake_uow.users.get_by_id.return_value = target_user

        svc = AuthAppService()
        with (
            patch("application.auth_app_service.AuthUoW", return_value=fake_uow),
            patch.object(svc, "_require_admin", AsyncMock()),
        ):
            await svc.update_user(
                admin_id, target_id, RequestUpdateUser(is_active=False)
            )
            self.assertFalse(target_user.is_active)
            self.assertEqual(fake_uow.revoked_users, [target_id])

            fake_uow.revoked_users.clear()
            await svc.delete_user(admin_id, target_id)
            fake_uow.users.delete.assert_awaited_once_with(target_user)
            self.assertEqual(fake_uow.revoked_users, [target_id])


if __name__ == "__main__":
    unittest.main()
