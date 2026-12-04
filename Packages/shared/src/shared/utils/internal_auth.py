"""Firma HMAC-SHA256 con ventana de tiempo para llamadas internas Auth -> Core."""

import hashlib
import hmac
import os
import time

from fastapi import HTTPException, Request

INTERNAL_AUTH_WINDOW_SECONDS = 60
_FERNET_KEY_FILE = "/run/secrets/fernet_password"


def _get_internal_secret() -> bytes:
    env_key = os.getenv("FERNET_PASSWORD")
    if env_key:
        return env_key.strip().encode("utf-8")
    if os.path.exists(_FERNET_KEY_FILE):
        with open(_FERNET_KEY_FILE, "rb") as f:
            key = f.read().strip()
            if key:
                return key
    raise RuntimeError(
        "Internal HMAC secret not configured (FERNET_PASSWORD or /run/secrets/fernet_password)."
    )


def _compute_signature(secret: bytes, method: str, path: str, timestamp: str) -> str:
    message = f"{method.upper()}:{path}:{timestamp}".encode("utf-8")
    return hmac.new(secret, message, hashlib.sha256).hexdigest()


def sign_internal_request(
    method: str, path: str, *, timestamp: int | None = None
) -> dict[str, str]:
    """Genera los headers HMAC-SHA256 para autenticar peticiones internas."""
    ts = str(int(time.time()) if timestamp is None else int(timestamp))
    sig = _compute_signature(_get_internal_secret(), method, path, ts)
    return {
        "X-Internal-Timestamp": ts,
        "X-Internal-Signature": sig,
    }


async def verify_internal_request(request: Request) -> None:
    """Dependencia FastAPI que valida la firma HMAC-SHA256 y ventana temporal (±60 s)."""
    ts_raw = request.headers.get("X-Internal-Timestamp")
    provided_sig = request.headers.get("X-Internal-Signature")
    if not ts_raw or not provided_sig:
        raise HTTPException(status_code=403, detail="Forbidden internal request")

    try:
        ts = int(ts_raw)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="Forbidden internal request") from exc

    if abs(int(time.time()) - ts) > INTERNAL_AUTH_WINDOW_SECONDS:
        raise HTTPException(status_code=403, detail="Forbidden internal request")

    expected_sig = _compute_signature(
        _get_internal_secret(), request.method, request.url.path, ts_raw
    )
    if not hmac.compare_digest(expected_sig, provided_sig):
        raise HTTPException(status_code=403, detail="Forbidden internal request")
