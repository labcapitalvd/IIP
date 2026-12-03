"""Pruebas unitarias para HU-04 (HMAC interno, jerarquía Drive, upload/access, sweeper e IDOR)."""

from __future__ import annotations

import os
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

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
os.environ.setdefault("GOOGLE_DRIVE_ROOT_FOLDER_ID", "root_folder_123")

CORE_SRC = Path(__file__).resolve().parents[1] / "src"
if CORE_SRC.exists() and str(CORE_SRC) not in sys.path:
    sys.path.insert(0, str(CORE_SRC))
elif "/api" not in sys.path:
    sys.path.insert(0, "/api")

from fastapi import HTTPException  # noqa: E402
from shared.models import DriveAccessGrant, DriveFolder, DriveUploadSession, File  # noqa: E402
from shared.utils import decrypt, encrypt  # noqa: E402
from shared.utils.internal_auth import sign_internal_request, verify_internal_request  # noqa: E402

from application.drive_sweeper import (  # noqa: E402
    _revoke_for_drive_file,
    sweep_expired_grants_and_uploads,
)
from application.files import FileAppService  # noqa: E402
from domain.services.drive_hierarchy import (  # noqa: E402
    ensure_folder_hierarchy,
    make_drive_filename,
    resolve_hu04_segments,
    sanitize_segment,
)
from domain.services.errors import (  # noqa: E402
    DriveIntegrationError,
    DriveNotFoundError,
    FileAccessError,
    FileAuthSessionError,
    FileUploadError,
    SubmissionInvalidError,
)
from domain.services.submissions import SubmissionService  # noqa: E402
from schemas.files import RequestInitDriveUpload  # noqa: E402
from schemas.submissions import FileAnswerIn  # noqa: E402


class _FakeResult:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return list(self._rows)

    def first(self):
        return self._rows[0] if self._rows else None

    def scalars(self):
        rows = self._rows

        class _Scalars:
            def __iter__(self):
                return iter(rows)

            def all(self):
                return list(rows)

        return _Scalars()


class _FakeUoW:
    def __init__(self, session) -> None:
        self.session = session

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        return None


class TestInternalAuth(unittest.IsolatedAsyncioTestCase):
    async def test_sign_and_verify_internal_request(self) -> None:
        path = "/private/files/sessions/11111111-1111-1111-1111-111111111111/revoke"
        headers = sign_internal_request("POST", path)
        req = SimpleNamespace(
            method="POST",
            url=SimpleNamespace(path=path),
            headers=headers,
        )
        await verify_internal_request(req)

        bad_req = SimpleNamespace(
            method="POST",
            url=SimpleNamespace(path=path),
            headers={**headers, "X-Internal-Signature": "0" * 64},
        )
        with self.assertRaises(HTTPException) as ctx:
            await verify_internal_request(bad_req)
        self.assertEqual(ctx.exception.status_code, 403)

        stale_headers = sign_internal_request("POST", path, timestamp=int(time.time()) - 120)
        stale_req = SimpleNamespace(
            method="POST",
            url=SimpleNamespace(path=path),
            headers=stale_headers,
        )
        with self.assertRaises(HTTPException) as ctx2:
            await verify_internal_request(stale_req)
        self.assertEqual(ctx2.exception.status_code, 403)


class TestDriveHierarchy(unittest.IsolatedAsyncioTestCase):
    def test_sanitize_and_drive_filename(self) -> None:
        self.assertEqual(sanitize_segment(' Entidad / A: "Test"?  '), "Entidad A Test")
        self.assertEqual(sanitize_segment("   ...   "), "Sin nombre")
        fname = make_drive_filename("Mi Soporte Final (2027).PDF")
        self.assertRegex(
            fname,
            r"^Mi_Soporte_Final_\(2027\)_\d{2}_\d{2}_\d{4}_\d{2}_\d{2}_\d{2}\.pdf$",
        )

    async def test_resolve_hu04_segments_and_cache(self) -> None:
        form_id = uuid4()
        sec_c_id, sec_v_id, sec_i_id = uuid4(), uuid4(), uuid4()
        sec_c = SimpleNamespace(
            id=sec_c_id,
            parent_id=None,
            code="C1",
            label="Cultura",
            type=SimpleNamespace(code="C"),
        )
        sec_v = SimpleNamespace(
            id=sec_v_id,
            parent_id=sec_c_id,
            code="C1_V1",
            label="Liderazgo",
            type=SimpleNamespace(code="V"),
        )
        sec_i = SimpleNamespace(
            id=sec_i_id,
            parent_id=sec_v_id,
            code="C1_V1_I2",
            label="Adopción",
            type=SimpleNamespace(code="I"),
        )
        form = SimpleNamespace(id=form_id, code="IIP 2027-V1", label="Índice 2027")
        question = SimpleNamespace(id=uuid4(), code="C1_V1_I2_Q24", label="Actores involucrados", is_loop=False)
        field = SimpleNamespace(id=uuid4())
        actor = SimpleNamespace(code="ENT 01", label="Veeduría Distrital")

        session = MagicMock()
        session.execute = AsyncMock(
            side_effect=[
                _FakeResult([(field, question, sec_i, form)]),
                _FakeResult([sec_c, sec_v, sec_i]),
            ]
        )
        segments, resolved_form = await resolve_hu04_segments(session, actor, field.id)
        self.assertEqual(resolved_form, form_id)
        self.assertEqual(
            segments,
            [
                "ENT_01",
                "IIP_2027_V1",
                "Componente1",
                "Variable1",
                "Indicador2",
                "Pregunta24",
                "soporte",
            ],
        )

        # Pregunta bucle -> agrega subcarpeta con el nombre de la ficha antes de /soporte.
        loop_question = SimpleNamespace(id=uuid4(), code="C1_V1_I2_Q9", label="Iniciativas", is_loop=True)
        loop_session = MagicMock()
        loop_session.execute = AsyncMock(
            side_effect=[
                _FakeResult([(field, loop_question, sec_i, form)]),
                _FakeResult([sec_c, sec_v, sec_i]),
            ]
        )
        loop_segments, _ = await resolve_hu04_segments(
            loop_session, actor, field.id, loop_name="Iniciativa Alpha 1"
        )
        self.assertEqual(
            loop_segments,
            [
                "ENT_01",
                "IIP_2027_V1",
                "Componente1",
                "Variable1",
                "Indicador2",
                "Pregunta9",
                "Iniciativa_Alpha_1",
                "soporte",
            ],
        )

        # ensure_folder_hierarchy: caché hit vs miss.
        drive = MagicMock()
        drive.find_or_create_folder = AsyncMock(side_effect=["f_1", "f_2"])
        cache_session = MagicMock()
        cache_session.bind = None
        cache_session.scalar = AsyncMock(
            side_effect=[SimpleNamespace(drive_folder_id="cached_ent"), None]
        )
        cache_session.add = MagicMock()
        cache_session.flush = AsyncMock()

        folder_id, full_path = await ensure_folder_hierarchy(
            cache_session, drive, "root_folder_123", ["Entidad", "Form"]
        )
        self.assertEqual(folder_id, "f_1")
        self.assertEqual(full_path, "/Entidad/Form")
        drive.find_or_create_folder.assert_awaited_once_with("cached_ent", "Form")


class TestFileAppServiceAndSweeper(unittest.IsolatedAsyncioTestCase):
    async def test_init_complete_integrity_and_cancel(self) -> None:
        uid, sid, fid, aid, ft_id = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
        drive = MagicMock()
        drive.get_root_folder_id.return_value = "root_123"
        drive.generate_file_id = AsyncMock(return_value="drive_fid_1")
        drive.init_resumable_upload = AsyncMock(
            side_effect=[
                DriveNotFoundError(),
                "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc",
            ]
        )
        drive.get_file_metadata = AsyncMock(
            return_value={
                "id": "drive_fid_1",
                "size": "999",  # Mismatch con expected_size=1024 -> CA #9 debe rechazar y limpiar
                "parents": ["soporte_folder_1"],
                "trashed": False,
            }
        )
        drive.cancel_resumable_upload = AsyncMock()
        drive.delete_file = AsyncMock()

        field = SimpleNamespace(
            id=fid,
            field_type=SimpleNamespace(code="file"),
        )
        file_type = SimpleNamespace(
            id=ft_id,
            code="jpeg",
            extension=".jpg",
            mime_type="image/jpeg",
            max_size=Decimal(5 * 1024 * 1024),
        )
        actor = SimpleNamespace(id=aid, code="E1", label="Entidad Uno")
        rule = SimpleNamespace(rule=SimpleNamespace(code="file_types"), rule_value="jpeg")

        session = MagicMock()
        session.scalar = AsyncMock(
            side_effect=[
                True,  # user_active
                True,  # refresh session exists
                field,
                SimpleNamespace(actor=actor),
                0,  # pending_count
            ]
        )
        session.execute = AsyncMock(
            side_effect=[
                _FakeResult([rule]),
                _FakeResult([file_type]),
                _FakeResult([]),  # existing submission statuses
            ]
        )
        added: list = []
        session.add = lambda obj: (setattr(obj, "id", getattr(obj, "id", None) or uuid4()), added.append(obj))
        session.flush = AsyncMock()

        svc = FileAppService(drive=drive)

        # Origen inválido rechazado.
        with self.assertRaises(FileUploadError):
            await svc.init_drive_upload(
                user_id=uid,
                session_id=sid,
                origin="https://evil.example.com",
                payload=RequestInitDriveUpload(
                    field_id=fid, filename="foto.jpeg", mime_type="image/jpeg", size=1024
                ),
            )

        with (
            patch("application.files.UnitOfWork", return_value=_FakeUoW(session)),
            patch("application.files.is_admin", AsyncMock(return_value=False)),
            patch(
                "application.files.resolve_hu04_segments",
                AsyncMock(return_value=(["E1", "F1", "C", "V", "I", "Q", "soporte"], uuid4())),
            ),
            patch(
                "application.files.ensure_folder_hierarchy",
                AsyncMock(return_value=("soporte_folder_1", "/E1/F1/C/V/I/Q/soporte")),
            ),
            patch("application.files.invalidate_folder_cache", AsyncMock()) as inv_mock,
        ):
            init_res = await svc.init_drive_upload(
                user_id=uid,
                session_id=sid,
                origin="https://localhost:4290",
                payload=RequestInitDriveUpload(
                    field_id=fid, filename="foto.jpeg", mime_type="image/jpeg", size=1024
                ),
            )

        inv_mock.assert_awaited_once()
        self.assertIn("upload_id=abc", init_res.upload_url)
        upload_row = next(x for x in added if isinstance(x, DriveUploadSession))
        self.assertEqual(decrypt(upload_row.drive_session_uri_enc), init_res.upload_url)
        self.assertEqual(upload_row.drive_file_id, "drive_fid_1")

        # Complete con size mismatch -> debe cancelar sesión, borrar en Drive y lanzar 422.
        session_complete = MagicMock()
        session_complete.scalar = AsyncMock(
            side_effect=[
                True,
                True,
                upload_row,
            ]
        )
        with patch("application.files.UnitOfWork", return_value=_FakeUoW(session_complete)):
            with self.assertRaises(FileUploadError):
                await svc.complete_drive_upload(
                    user_id=uid, session_id=sid, upload_id=upload_row.id
                )
        self.assertIsNotNone(upload_row.cancelled_at)
        drive.cancel_resumable_upload.assert_awaited_once()
        drive.delete_file.assert_awaited_once_with("drive_fid_1")

        # Complete exitoso cuando Drive confirma size exacto.
        upload_row.cancelled_at = None
        drive.get_file_metadata = AsyncMock(
            return_value={
                "id": "drive_fid_1",
                "size": "1024",
                "parents": ["soporte_folder_1"],
                "trashed": False,
                "sha256Checksum": "abc123",
                "webViewLink": "https://drive.google.com/file/d/drive_fid_1/view",
                "webContentLink": "https://drive.google.com/uc?id=drive_fid_1&export=download",
            }
        )
        session_ok = MagicMock()
        session_ok.scalar = AsyncMock(
            side_effect=[True, True, upload_row, file_type, True]
        )
        ok_added: list = []
        session_ok.add = lambda obj: (setattr(obj, "id", getattr(obj, "id", None) or uuid4()), ok_added.append(obj))
        session_ok.flush = AsyncMock()
        with patch("application.files.UnitOfWork", return_value=_FakeUoW(session_ok)):
            uploaded = await svc.complete_drive_upload(
                user_id=uid, session_id=sid, upload_id=upload_row.id
            )
        self.assertEqual(uploaded.filename, "foto.jpeg")
        self.assertEqual(uploaded.size, 1024)
        created_file = next(x for x in ok_added if isinstance(x, File))
        self.assertEqual(created_file.storage_provider, "google_drive")
        self.assertEqual(created_file.drive_file_id, "drive_fid_1")

        # Reemplazo: debe borrar el soporte anterior de borrador en BD y en Drive.
        old_file_id = uuid4()
        old_file = SimpleNamespace(
            id=old_file_id,
            storage_provider="google_drive",
            drive_file_id="old_drive_fid",
        )
        upload_row.completed_at = None
        upload_row.cancelled_at = None
        drive.delete_file = AsyncMock()
        s_rep = MagicMock()
        s_rep.scalar = AsyncMock(
            side_effect=[
                True,
                True,
                upload_row,
                file_type,
                False,     # Question.is_loop
                old_file,  # replace_file_id match
                None,      # not in submitted
            ]
        )
        s_rep.execute = AsyncMock(return_value=_FakeResult([]))
        s_rep.add = lambda obj: setattr(obj, "id", getattr(obj, "id", None) or uuid4())
        s_rep.flush = AsyncMock()
        s_rep.delete = AsyncMock()
        with patch("application.files.UnitOfWork", return_value=_FakeUoW(s_rep)):
            await svc.complete_drive_upload(
                user_id=uid,
                session_id=sid,
                upload_id=upload_row.id,
                replace_file_id=old_file_id,
            )
        s_rep.delete.assert_awaited_once_with(old_file)
        drive.delete_file.assert_awaited_once_with("old_drive_fid")

    async def test_request_access_reuses_permission_and_blocks_inactive_session(self) -> None:
        uid, admin_uid, sid1, sid2, fid, ft_id = (
            uuid4(),
            uuid4(),
            uuid4(),
            uuid4(),
            uuid4(),
            uuid4(),
        )
        drive = MagicMock()
        drive.grant_anyone_reader = AsyncMock(return_value="perm_anyone_1")

        file_row = SimpleNamespace(
            id=fid,
            file_type_id=ft_id,
            uploaded_by_user_id=uid,
            actor_id=uuid4(),
            filename="soporte.pdf",
            filesize=Decimal(2048),
            storage_provider="google_drive",
            drive_file_id="df_99",
            drive_web_view_link="https://drive.google.com/file/d/df_99/view",
            drive_web_content_link="https://drive.google.com/uc?id=df_99&export=download",
        )
        file_type = SimpleNamespace(id=ft_id, mime_type="application/pdf")
        svc = FileAppService(drive=drive)

        # Sesión inactiva -> 401 FileAuthSessionError
        s_bad = MagicMock()
        s_bad.scalar = AsyncMock(side_effect=[True, False])
        with patch("application.files.UnitOfWork", return_value=_FakeUoW(s_bad)):
            with self.assertRaises(FileAuthSessionError):
                await svc.request_file_access(user_id=uid, session_id=sid1, file_id=fid)

        # Primera apertura: llama grant_anyone_reader una sola vez.
        s1 = MagicMock()
        s1.bind = None
        s1.scalar = AsyncMock(
            side_effect=[
                True,
                True,
                file_row,
                file_type,
                None,  # existing_for_session
                None,  # other_active
            ]
        )
        grants: list[DriveAccessGrant] = []
        s1.add = lambda g: grants.append(g)
        with patch("application.files.UnitOfWork", return_value=_FakeUoW(s1)):
            res1 = await svc.request_file_access(user_id=uid, session_id=sid1, file_id=fid)
        self.assertEqual(res1.storage_provider, "google_drive")
        drive.grant_anyone_reader.assert_awaited_once_with("df_99")
        self.assertEqual(len(grants), 1)

        # Segunda sesión (admin): reutiliza drive_permission_id sin llamar a Drive.
        s2 = MagicMock()
        s2.bind = None
        s2.scalar = AsyncMock(
            side_effect=[
                True,
                True,
                file_row,
                file_type,
                None,  # existing_for_session para sid2
                grants[0],  # other_active
            ]
        )
        s2.add = lambda g: grants.append(g)
        with (
            patch("application.files.UnitOfWork", return_value=_FakeUoW(s2)),
            patch("application.files.is_admin", AsyncMock(return_value=True)),
        ):
            await svc.request_file_access(user_id=admin_uid, session_id=sid2, file_id=fid)
        drive.grant_anyone_reader.assert_awaited_once()
        self.assertEqual(grants[1].drive_permission_id, "perm_anyone_1")

        # Tercera entidad ajena -> 404 FileAccessError
        stranger_uid = uuid4()
        s3 = MagicMock()
        s3.scalar = AsyncMock(
            side_effect=[
                True,
                True,
                file_row,
                SimpleNamespace(actor=SimpleNamespace(id=uuid4())),  # actor distinto
            ]
        )
        with (
            patch("application.files.UnitOfWork", return_value=_FakeUoW(s3)),
            patch("application.files.is_admin", AsyncMock(return_value=False)),
        ):
            with self.assertRaises(FileAccessError):
                await svc.request_file_access(user_id=stranger_uid, session_id=sid2, file_id=fid)

    async def test_reference_counting_and_sweeper(self) -> None:
        drive = MagicMock()
        drive.revoke_anyone_reader = AsyncMock()
        drive.cancel_resumable_upload = AsyncMock()
        drive.delete_file = AsyncMock()

        g1 = SimpleNamespace(
            id=uuid4(),
            drive_file_id="df_1",
            drive_permission_id="perm_1",
            revoked_at=None,
        )
        # Caso 1: queda 1 grant activo -> NO llama revoke_anyone_reader
        s_rem1 = MagicMock()
        s_rem1.bind = None
        s_rem1.execute = AsyncMock(return_value=_FakeResult([g1]))
        s_rem1.flush = AsyncMock()
        s_rem1.scalar = AsyncMock(return_value=1)
        with patch("application.drive_sweeper.UnitOfWork", return_value=_FakeUoW(s_rem1)):
            count = await _revoke_for_drive_file(
                drive_file_id="df_1", grant_ids=[g1.id], drive=drive
            )
        self.assertEqual(count, 1)
        drive.revoke_anyone_reader.assert_not_awaited()

        # Caso 2: quedan 0 grants activos -> SÍ llama revoke_anyone_reader
        g1.revoked_at = None
        s_rem0 = MagicMock()
        s_rem0.bind = None
        s_rem0.execute = AsyncMock(return_value=_FakeResult([g1]))
        s_rem0.flush = AsyncMock()
        s_rem0.scalar = AsyncMock(return_value=0)
        with patch("application.drive_sweeper.UnitOfWork", return_value=_FakeUoW(s_rem0)):
            count0 = await _revoke_for_drive_file(
                drive_file_id="df_1", grant_ids=[g1.id], drive=drive
            )
        self.assertEqual(count0, 1)
        drive.revoke_anyone_reader.assert_awaited_once_with("df_1", "perm_1")

        # Caso 3: sweeper limpia upload expirado
        up_row = SimpleNamespace(
            id=uuid4(),
            drive_file_id="df_expired",
            drive_session_uri_enc=encrypt("https://upload.example.com/1"),
            completed_at=None,
            cancelled_at=None,
        )
        s_sweep_1 = MagicMock()
        s_sweep_1.execute = AsyncMock(
            side_effect=[_FakeResult([]), _FakeResult([up_row])]
        )
        s_sweep_2 = MagicMock()
        s_sweep_2.scalar = AsyncMock(return_value=up_row)
        with patch(
            "application.drive_sweeper.UnitOfWork",
            side_effect=[_FakeUoW(s_sweep_1), _FakeUoW(s_sweep_2)],
        ):
            stats = await sweep_expired_grants_and_uploads(drive=drive)
        self.assertEqual(stats, {"revoked_grants": 0, "cleaned_uploads": 1})
        self.assertIsNotNone(up_row.cancelled_at)
        drive.cancel_resumable_upload.assert_awaited_once_with("https://upload.example.com/1")
        drive.delete_file.assert_awaited_once_with("df_expired")

    async def test_submission_validate_blocks_cross_tenant_idor(self) -> None:
        form_id, field_id, q_id, ct_id = uuid4(), uuid4(), uuid4(), uuid4()
        actor_a, actor_b, user_b, file_a_id = uuid4(), uuid4(), uuid4(), uuid4()

        session = MagicMock()
        session.execute = AsyncMock(
            side_effect=[
                _FakeResult([(field_id, "file", q_id, ct_id)]),
                _FakeResult([]),
                _FakeResult(
                    [
                        SimpleNamespace(
                            id=file_a_id,
                            actor_id=actor_a,
                            uploaded_by_user_id=uuid4(),
                            field_id=field_id,
                        )
                    ]
                ),
            ]
        )
        uow = SimpleNamespace(session=session)
        sub_svc = SubmissionService()
        items = [FileAnswerIn(type="file", field_id=field_id, value=file_a_id)]

        with self.assertRaises(SubmissionInvalidError):
            await sub_svc._validate(
                uow,
                form_id,
                items,
                actor_id=actor_b,
                user_id=user_b,
                as_draft=True,
            )

        # Misma entidad + distinto field_id también debe rechazarse.
        session2 = MagicMock()
        session2.execute = AsyncMock(
            side_effect=[
                _FakeResult([(field_id, "file", q_id, ct_id)]),
                _FakeResult([]),
                _FakeResult(
                    [
                        SimpleNamespace(
                            id=file_a_id,
                            actor_id=actor_b,
                            uploaded_by_user_id=user_b,
                            field_id=uuid4(),
                        )
                    ]
                ),
            ]
        )
        with self.assertRaises(SubmissionInvalidError):
            await sub_svc._validate(
                SimpleNamespace(session=session2),
                form_id,
                items,
                actor_id=actor_b,
                user_id=user_b,
                as_draft=True,
            )

    async def test_multi_file_answer_factory_and_max_files_validation(self) -> None:
        from domain.factories.answer_factory import AnswerFactory

        form_id, field_id, q_id, ct_id = uuid4(), uuid4(), uuid4(), uuid4()
        actor_id, user_id = uuid4(), uuid4()
        f1, f2, f3 = uuid4(), uuid4(), uuid4()

        # AnswerFactory.create_answers deduplica y crea un AnswerFile por archivo.
        item = FileAnswerIn(type="file", field_id=field_id, value=[f1, f2, f1])
        built = AnswerFactory.create_answers(item)
        self.assertEqual([a.value_id for a in built], [f1, f2])

        # Si max_files es 2 y se envían 3 archivos, _validate debe rechazar.
        session = MagicMock()
        session.execute = AsyncMock(
            side_effect=[
                _FakeResult([(field_id, "file", q_id, ct_id)]),
                _FakeResult([(field_id, "2")]),
            ]
        )
        sub_svc = SubmissionService()
        with self.assertRaises(SubmissionInvalidError):
            await sub_svc._validate(
                SimpleNamespace(session=session),
                form_id,
                [FileAnswerIn(type="file", field_id=field_id, value=[f1, f2, f3])],
                actor_id=actor_id,
                user_id=user_id,
                as_draft=True,
            )

    async def test_resolve_custom_extensions(self) -> None:
        from domain.services.forms import FormService
        from domain.services.errors import InvalidFileFieldError

        svc = FormService()
        session = MagicMock()
        session.add = MagicMock()
        session.flush = AsyncMock()
        # 1) .pdf ya existe -> reutiliza su código; 2) .sav no existe -> crea ext_sav;
        #    verificación de colisión de código -> None.
        session.scalar = AsyncMock(
            side_effect=[
                SimpleNamespace(code="pdf"),
                None,
                None,
            ]
        )
        uow = SimpleNamespace(session=session)
        codes = await svc._resolve_custom_extensions(
            uow, ["pdf", " .SAV "], 5 * 1024 * 1024
        )
        self.assertEqual(codes, ["pdf", "ext_sav"])
        session.add.assert_called_once()

        with self.assertRaises(InvalidFileFieldError):
            await svc._resolve_custom_extensions(uow, ["..bad!"], 5 * 1024 * 1024)

    async def test_drive_client_reload_from_db_with_fernet(self) -> None:
        from shared.utils import encrypt
        from infrastructure.google_drive import GoogleDriveClient

        client = GoogleDriveClient()
        row = SimpleNamespace(
            client_id_enc=encrypt("cid-123"),
            client_secret_enc=encrypt("sec-456"),
            refresh_token_enc=encrypt("rtok-789"),
            root_folder_id="root-xyz",
            allowed_origins="https://iip.example.gov.co, https://localhost:4290/",
        )
        session = MagicMock()
        session.scalar = AsyncMock(return_value=row)

        loaded = await client.reload_from_db(session)
        self.assertTrue(loaded)
        creds = client._load_credentials()
        self.assertEqual(creds.client_id, "cid-123")
        self.assertEqual(creds.client_secret, "sec-456")
        self.assertEqual(creds.refresh_token, "rtok-789")
        self.assertEqual(client.get_root_folder_id(), "root-xyz")
        self.assertEqual(
            client.get_runtime_allowed_origins(),
            {"https://iip.example.gov.co", "https://localhost:4290"},
        )

        client.clear_runtime_config()
        self.assertIsNone(client._runtime_creds)
        self.assertIsNone(client._runtime_root_folder_id)

    async def test_cleanup_replaced_files_preserves_multi_file_field(self) -> None:
        svc = FileAppService(drive=MagicMock())
        session = MagicMock()
        # 1) is_loop = False, 2) max_files = "2" -> no debe consultar ni borrar archivos previos.
        session.scalar = AsyncMock(side_effect=[False, "2"])
        session.execute = AsyncMock()

        deleted = await svc._cleanup_replaced_files(
            session=session,
            user_id=uuid4(),
            actor_id=uuid4(),
            field_id=uuid4(),
            new_file_id=uuid4(),
            replace_file_id=None,
            now=datetime.now(timezone.utc),
        )
        self.assertEqual(deleted, [])
        session.execute.assert_not_called()

    async def test_duplicate_filehash_blocked_in_same_multi_file_field(self) -> None:
        form_id, f1_field, f2_field, q_id, ct_id = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
        actor_id, user_id = uuid4(), uuid4()
        file_a, file_b = uuid4(), uuid4()
        same_hash = "a" * 64

        # 1) Mismo hash dentro del mismo campo multi-archivo -> rechazado.
        session = MagicMock()
        session.execute = AsyncMock(
            side_effect=[
                _FakeResult([(f1_field, "file", q_id, ct_id)]),
                _FakeResult([(f1_field, "2")]),
                _FakeResult(
                    [
                        SimpleNamespace(
                            id=file_a,
                            actor_id=actor_id,
                            uploaded_by_user_id=user_id,
                            field_id=f1_field,
                            filehash=same_hash,
                        ),
                        SimpleNamespace(
                            id=file_b,
                            actor_id=actor_id,
                            uploaded_by_user_id=user_id,
                            field_id=f1_field,
                            filehash=same_hash,
                        ),
                    ]
                ),
            ]
        )
        sub_svc = SubmissionService()
        with self.assertRaises(SubmissionInvalidError):
            await sub_svc._validate(
                SimpleNamespace(session=session),
                form_id,
                [FileAnswerIn(type="file", field_id=f1_field, value=[file_a, file_b])],
                actor_id=actor_id,
                user_id=user_id,
                as_draft=True,
            )

        # 2) Mismo hash en dos campos distintos -> permitido.
        session2 = MagicMock()
        session2.execute = AsyncMock(
            side_effect=[
                _FakeResult(
                    [
                        (f1_field, "file", q_id, ct_id),
                        (f2_field, "file", q_id, ct_id),
                    ]
                ),
                _FakeResult([(f1_field, "1"), (f2_field, "1")]),
                _FakeResult(
                    [
                        SimpleNamespace(
                            id=file_a,
                            actor_id=actor_id,
                            uploaded_by_user_id=user_id,
                            field_id=f1_field,
                            filehash=same_hash,
                        ),
                        SimpleNamespace(
                            id=file_b,
                            actor_id=actor_id,
                            uploaded_by_user_id=user_id,
                            field_id=f2_field,
                            filehash=same_hash,
                        ),
                    ]
                ),
            ]
        )
        await sub_svc._validate(
            SimpleNamespace(session=session2),
            form_id,
            [
                FileAnswerIn(type="file", field_id=f1_field, value=file_a),
                FileAnswerIn(type="file", field_id=f2_field, value=file_b),
            ],
            actor_id=actor_id,
            user_id=user_id,
            as_draft=True,
        )


if __name__ == "__main__":
    unittest.main()
