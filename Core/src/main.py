import asyncio
import os
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from shared.utils import (
    configure_logging,
    getLogger,
    BaseDomainError,
    domain_exception_handler,
    universal_exception_handler,
)


from application.drive_sweeper import run_drive_sweeper_loop
from infrastructure.google_drive import drive_client, get_public_cors_origins
from shared.db import UnitOfWork
from routers.actors import router_actors
from routers.actors import router_actor_segments
from routers.submissions import router as router_submissions
from routers.forms import router as router_forms
from routers.historical import router as router_historical
from routers.assignments import router as router_assignments
from routers.parameters import router as router_parameters
from routers.files import router as router_files
from routers.files_private import router as router_files_private

configure_logging()

VERSION = "0.1.0"
PRODUCTION_MODE = os.getenv("PRODUCTION_MODE", "false").lower() in ("1", "true", "yes")
COOKIES_SECURE = False if not PRODUCTION_MODE else True


PUBLIC = os.getenv("PUBLIC_ORIGINS", "*")
PRIVATE = os.environ["PRIVATE_ORIGINS"]

logger = getLogger(__name__)

if not PRODUCTION_MODE:
    # Browsers must use X-Platform: web (httpOnly refresh cookie), which needs
    # credentialed CORS and therefore explicit origins (never "*").
    PUBLIC_ORIGINS = get_public_cors_origins()
    PUBLIC_METHODS = ["*"]
    PUBLIC_HEADERS = ["*"]

    PRIVATE_ORIGINS = ["*"]
    PRIVATE_ALLOWED_HOSTS = ["*"]

else:
    PUBLIC_ORIGINS = get_public_cors_origins()
    PUBLIC_METHODS = ["GET", "POST", "PUT", "DELETE", "OPTIONS"]
    PUBLIC_HEADERS = [
        "Authorization",
        "Content-Type",
        "Cookie",
        "Accept",
        "Origin",
        "Access-Control-Request-Method",
        "Access-Control-Request-Headers",
        "X-Platform",
    ]
    PRIVATE_ORIGINS = [item.strip() for item in PRIVATE.split(",") if item.strip()]
    PRIVATE_ALLOWED_HOSTS = list(
        dict.fromkeys(["frontend", "auth", os.getenv("HOST_CORE", "core")])
    )

##############################################################################################
# Context Manager
##############################################################################################


@asynccontextmanager
async def root_lifespan(app: FastAPI):
    await drive_client.start()
    try:
        async with UnitOfWork() as uow:
            await drive_client.reload_from_db(uow.session)
    except Exception as exc:
        logger.warning(f"No se pudo cargar configuración de Drive desde BD al iniciar: {exc}")
    sweeper_task = asyncio.create_task(run_drive_sweeper_loop())
    try:
        yield
    finally:
        sweeper_task.cancel()
        with suppress(asyncio.CancelledError):
            await sweeper_task
        await drive_client.close()


##############################################################################################
# APIS
##############################################################################################

api = FastAPI(
    title="Main API",
    description="API para consumo de la data del HUB.",
    version=VERSION,
    lifespan=root_lifespan,
)

api_private = FastAPI(
    title="API privada.",
    description="""API PRIVADA para consumo de la data del HUB.
    Aquí encontrará todos los métodos que la Veeduría Distrital pone a su disposición para la consulta de los datos relacionados con el HUB.

Algunos de los métodos disponibles son:

    - Obtener información sobre los resultados en el HUB de una entidad Distrital.
    - Consultar las respuestas dadas por las entidades distritales.
    - Comparar historicos de resultados en el HUB de una entidad Distrital.

Tenga en cuenta que algunos endpoints están protegidos por autenticación y autorización. Por favor escribanos a labcapital@veeduriadistrital.gov.co para obtener más información.
""",
    version=VERSION,
    openapi_tags=[
        {"name": "Autenticación", "description": "Endpoints para autenticación"},
    ],
)

api_public = FastAPI(
    title="API publica.",
    description="""API PUBLICA para consumo de la data del HUB.
    Aquí encontrará todos los métodos que la Veeduría Distrital pone a su disposición para la consulta de los datos relacionados con el HUB.

Algunos de los métodos disponibles son:

    - Obtener información sobre los resultados en el HUB de una entidad Distrital.
    - Consultar las respuestas dadas por las entidades distritales.
    - Comparar historicos de resultados en el HUB de una entidad Distrital.

Tenga en cuenta que algunos endpoints están protegidos por autenticación y autorización. Por favor escribanos a labcapital@veeduriadistrital.gov.co para obtener más información.
""",
    version=VERSION,
    openapi_tags=[
        {
            "name": "Autenticación",
            "description": "Endpoints for user authentication.",
        },
    ],
)


##############################################################################################
# MIDDLEWARE
##############################################################################################

# TrustedHostMiddleware must be added before CORSMiddleware so that CORS is the outer-most
# layer and handles OPTIONS requests correctly.
api_private.add_middleware(TrustedHostMiddleware, allowed_hosts=PRIVATE_ALLOWED_HOSTS)

api_private.add_middleware(
    CORSMiddleware,
    allow_origins=PRIVATE_ORIGINS,
    allow_credentials=COOKIES_SECURE,
    allow_methods=["*"],
    allow_headers=["*"],
    max_age=86400,
)

api_public.add_middleware(
    CORSMiddleware,
    allow_origins=PUBLIC_ORIGINS,
    allow_credentials=True,
    allow_methods=PUBLIC_METHODS,
    allow_headers=PUBLIC_HEADERS,
    max_age=86400,
)

##############################################################################################
# LOGS
##############################################################################################

logger.info(f"Client app CORS origins: {PUBLIC_ORIGINS}")
logger.info(f"Client app allow_credentials: {COOKIES_SECURE}")
logger.info(f"Node app CORS origins: {PRIVATE_ORIGINS}")
logger.info(f"Node app allow_credentials: {COOKIES_SECURE}")


##############################################################################################
# Montaje de frontend en la aplicación principal
##############################################################################################
public_routers = [router_actors, router_actor_segments, router_submissions, router_assignments, router_historical, router_forms, router_parameters, router_files]

private_routers = [router_files_private]

all_routers = public_routers + private_routers

# Register routers to the Public API
for r in public_routers:
    api_public.include_router(r)

# Register routers to the Private API (if any)
for r in private_routers:
    api_private.include_router(r)

for app_instance in [api, api_private, api_public]:
    app_instance.add_exception_handler(BaseDomainError, domain_exception_handler)
    app_instance.add_exception_handler(Exception, universal_exception_handler)


##############################################################################################
# Montaje de frontend en la aplicación principal
##############################################################################################

api.mount("/private", api_private)
api.mount("/public", api_public)

##############################################################################################
# Tests
##############################################################################################


@api.get("/")
async def main():
    """Base path"""
    return {
        "message": "Main app is working",
        "cors": f"conditional_credentials: {COOKIES_SECURE}",
    }
