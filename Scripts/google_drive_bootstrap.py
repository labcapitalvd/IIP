#!/usr/bin/env python3
"""
Script de configuración única (bootstrap) para OAuth2 de Google Drive API v3 (HU-04).

Uso:
    python3 Scripts/google_drive_bootstrap.py \
        --client-id "TU_CLIENT_ID" \
        --client-secret "TU_CLIENT_SECRET"

Si no se pasan argumentos, los solicita de forma interactiva (o lee
GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET del entorno).
"""

from __future__ import annotations

import argparse
import getpass
import http.server
import json
import os
import secrets
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files"
DEFAULT_SCOPE = "https://www.googleapis.com/auth/drive.file"


def _http_json(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    data: bytes | None = None,
) -> dict:
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code} al llamar {url}: {body}") from exc


def _exchange_code(
    *,
    code: str,
    client_id: str,
    client_secret: str,
    redirect_uri: str,
) -> dict:
    payload = urllib.parse.urlencode(
        {
            "code": code,
            "client_id": client_id,
            "client_secret": client_secret,
            "redirect_uri": redirect_uri,
            "grant_type": "authorization_code",
        }
    ).encode("utf-8")
    return _http_json(
        "POST",
        TOKEN_URL,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        data=payload,
    )


def _escape_q(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


def _find_or_create_root_folder(access_token: str, folder_name: str) -> str:
    escaped = _escape_q(folder_name)
    query = (
        f"name = '{escaped}' and "
        "mimeType = 'application/vnd.google-apps.folder' and "
        "'root' in parents and trashed = false"
    )
    params = urllib.parse.urlencode(
        {
            "q": query,
            "fields": "files(id, name)",
            "spaces": "drive",
            "pageSize": "5",
        }
    )
    headers = {"Authorization": f"Bearer {access_token}"}
    listed = _http_json("GET", f"{DRIVE_FILES_URL}?{params}", headers=headers)
    existing = listed.get("files") or []
    if existing:
        return str(existing[0]["id"])

    created = _http_json(
        "POST",
        f"{DRIVE_FILES_URL}?fields=id,name",
        headers={
            **headers,
            "Content-Type": "application/json; charset=UTF-8",
        },
        data=json.dumps(
            {
                "name": folder_name,
                "mimeType": "application/vnd.google-apps.folder",
            }
        ).encode("utf-8"),
    )
    return str(created["id"])


def _run_oauth_flow(
    *,
    client_id: str,
    scope: str,
    port: int,
) -> tuple[str, str]:
    state = secrets.token_urlsafe(32)
    redirect_uri = f"http://localhost:{port}/callback"
    result: dict[str, str | None] = {"code": None, "error": None}
    done = threading.Event()

    class CallbackHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return

            qs = urllib.parse.parse_qs(parsed.query)
            recv_state = (qs.get("state") or [""])[0]
            if recv_state != state:
                result["error"] = "Estado CSRF (state) inválido en el callback OAuth2."
                self._respond(400, "Error de seguridad: state inválido.")
                done.set()
                return

            if "error" in qs:
                result["error"] = (qs.get("error") or ["unknown_error"])[0]
                self._respond(400, f"Autorización rechazada: {result['error']}")
                done.set()
                return

            code = (qs.get("code") or [""])[0]
            if not code:
                result["error"] = "Google no devolvió parámetro 'code'."
                self._respond(400, "Falta el código de autorización.")
                done.set()
                return

            result["code"] = code
            self._respond(
                200,
                "Autorización recibida correctamente. Ya puedes cerrar esta pestaña y volver a la terminal.",
            )
            done.set()

        def _respond(self, status_code: int, message: str) -> None:
            html = (
                "<!doctype html><html lang='es'><meta charset='utf-8'>"
                "<body style='font-family:system-ui;padding:2rem'>"
                f"<h2>{message}</h2></body></html>"
            ).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)

    server = http.server.HTTPServer(("127.0.0.1", port), CallbackHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    auth_params = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": scope,
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
        }
    )
    full_auth_url = f"{AUTH_URL}?{auth_params}"

    print("\n=== Autorización OAuth2 de Google Drive ===")
    print("Abre la siguiente URL en tu navegador si no se abre automáticamente:\n")
    print(full_auth_url)
    print()

    try:
        webbrowser.open(full_auth_url)
    except Exception:
        pass

    try:
        if not done.wait(timeout=300):
            raise TimeoutError("Tiempo de espera agotado (300 s) esperando el callback OAuth2.")
    finally:
        server.shutdown()
        server.server_close()

    if result["error"]:
        raise RuntimeError(f"Error en autorización OAuth2: {result['error']}")
    assert result["code"] is not None
    return result["code"], redirect_uri


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Bootstrap OAuth2 refresh_token y carpeta raíz en Google Drive (HU-04)."
    )
    parser.add_argument("--client-id", default=os.getenv("GOOGLE_DRIVE_CLIENT_ID", ""))
    parser.add_argument("--client-secret", default=os.getenv("GOOGLE_DRIVE_CLIENT_SECRET", ""))
    parser.add_argument("--scope", default=DEFAULT_SCOPE)
    parser.add_argument("--root-folder-name", default="IIP_2027_Soportes")
    parser.add_argument("--output", default="Secrets/google_drive_oauth.json")
    parser.add_argument("--port", type=int, default=8085)
    args = parser.parse_args()

    print(
        "\n[AVISO IMPORTANTE] Antes de continuar, asegúrate en Google Cloud Console -> "
        "Google Auth Platform -> Audience que la aplicación esté en estado 'In Production'.\n"
        "Si queda en estado 'Testing', el refresh_token expirará cada 7 días.\n"
    )

    client_id = args.client_id.strip() or input("Google OAuth Client ID: ").strip()
    client_secret = args.client_secret.strip() or getpass.getpass("Google OAuth Client Secret: ").strip()

    if not client_id or not client_secret:
        print("Error: client_id y client_secret son obligatorios.", file=sys.stderr)
        return 1

    code, redirect_uri = _run_oauth_flow(
        client_id=client_id,
        scope=args.scope,
        port=args.port,
    )

    token_data = _exchange_code(
        code=code,
        client_id=client_id,
        client_secret=client_secret,
        redirect_uri=redirect_uri,
    )
    refresh_token = token_data.get("refresh_token")
    access_token = token_data.get("access_token")
    if not refresh_token or not access_token:
        print(
            "Error: Google no devolvió refresh_token/access_token. "
            "Revoca el acceso previo de la app en tu cuenta Google e intenta de nuevo.",
            file=sys.stderr,
        )
        return 1

    root_folder_id = _find_or_create_root_folder(access_token, args.root_folder_name)

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    secret_payload = {
        "client_id": client_id,
        "client_secret": client_secret,
        "refresh_token": refresh_token,
    }
    output_path.write_text(json.dumps(secret_payload, indent=2) + "\n", encoding="utf-8")
    os.chmod(output_path, 0o600)

    print("\n=== Configuración completada ===")
    print(f"Archivo de credenciales guardado (0600): {output_path.resolve()}")
    print(f"Carpeta raíz en Drive '{args.root_folder_name}' ID: {root_folder_id}")
    print("\nAgrega/verifica estas variables en tu archivo .env:")
    print(f"GOOGLE_DRIVE_ROOT_FOLDER_ID={root_folder_id}")
    print("FRONTEND_ORIGIN=https://localhost:4290")
    print("\nRecuerda también respaldar el contenido de Secrets/google_drive_oauth.json en secrets.yaml con sops.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
