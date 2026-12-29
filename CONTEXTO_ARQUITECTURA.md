# Contexto de arquitectura del proyecto IIP

Resumen para orientar cambios futuros. Se contrastó con la estructura, los puntos de entrada y la configuración presentes en el repositorio; las bitácoras y `Documentación/ARQUITECTURA_BACKEND.md` aportan contexto histórico, pero pueden describir estados anteriores.

## Qué resuelve

La plataforma del Índice de Innovación Pública (IIP) permite administrar entidades evaluadas (actores), diseñar formularios dinámicos, asignarlos, recibir radicados/respuestas y consultar resultados e históricos. El repositorio contiene backend y frontend en un monorepo.

## Mapa del sistema

```text
Navegador
  └─ Nginx del frontend (SPA, puerto interno 4287)
       ├─ /api/auth/* → Auth (4288)
       └─ /api/core/* → Core (4289)

Auth ─┬─ PostgreSQL
     └─ Valkey
Core ─┬─ PostgreSQL
     ├─ Valkey
     └─ Google Drive (flujos de archivos/configuración, según el caso)

Persistence (tareas puntuales) → PostgreSQL
```

En `compose.yaml`, el único puerto publicado directamente es el de `nginx` (mapeo `4290:443`). El frontend estático se sirve en su contenedor por `4287`; su Nginx reenvía las llamadas API por la red interna y bloquea `/private/`. Esto es importante al leer documentos antiguos que hablan de puertos públicos independientes o de otro proxy de borde. El proxy del frontend usa resolución DNS de Docker para reencontrar contenedores recreados.

## Componentes

- **`Auth/`**: API FastAPI de identidad y sesión. Incluye registro, login, renovación/revocación de sesión, consulta de perfil y administración de usuarios según los routers actuales. Usa PostgreSQL y Valkey.
- **`Core/`**: API FastAPI del dominio IIP. Sus áreas visibles incluyen actores/segmentos, formularios y parámetros, asignaciones, submissions/radicados, consultas históricas, resultados, archivos y solicitudes de reapertura. La lógica está repartida entre `routers/`, `application/`, `domain/` e `infrastructure/`.
- **`Packages/shared/`**: biblioteca interna consumida por servicios y herramientas. Centraliza modelos SQLAlchemy, esquemas comunes, enums, conexiones/sesiones, tokens, hashing, cifrado, logging y utilidades. Mantener aquí los conceptos verdaderamente compartidos evita duplicar definiciones entre servicios.
- **`Persistence/`**: herramientas operativas, no API de larga duración. `schemer` prepara esquemas, `migrator` ejecuta Alembic, `seeder` carga catálogos/usuarios y `populator` carga estructura y datos del instrumento. Revisar `Scripts/` y `launcher.sh` para los flujos de operación.
- **`indice-de-innovacion-publica/`**: SPA React 19 + TypeScript + Vite. Distingue portal administrativo y portal de entidades; tiene contextos de autenticación, aplicación y diligenciamiento, además de servicios HTTP. El Nginx incluido sirve el build y aplica el proxy API.
- **Infraestructura**: PostgreSQL 18 guarda el estado relacional; Valkey es compatible con Redis y se usa para datos de sesión/permisos. Docker Compose separa redes de base de datos, caché y proxy. Los secretos se inyectan como Docker secrets; no se deben copiar valores de `.env`, `Secrets/` o archivos cifrados a documentación ni commits.

## Organización y flujo de una petición

La intención arquitectónica es por capas: `router` valida y adapta HTTP → `application` coordina el caso de uso/transacción → `domain` concentra reglas y construcción de resultados → `infrastructure` implementa repositorios e integraciones. Los servicios usan esquemas Pydantic propios y el paquete `shared` para contratos/utilidades comunes. Los `Unit of Work` especializados agrupan sesión, repositorios y límites transaccionales; verificar el UoW concreto antes de añadir efectos secundarios.

Cada servicio monta una app raíz y superficies `/private` y `/public`, con middleware/configuración diferenciados. En el despliegue del frontend, las rutas `/api/auth/` y `/api/core/` se reescriben hacia los servicios; el proxy deniega explícitamente las rutas privadas. El cliente web debe seguir usando el proxy del mismo origen y el flujo de plataforma web/cookie de refresh configurado por el backend, evitando llamadas directas con TLS autofirmado desde el navegador.

## Modelo funcional que condiciona los cambios

- El formulario es una estructura jerárquica; la UI actual expresa **Formulario → Variables → Indicadores → Preguntas**, con preguntas de tarjeta/bucle y campos, opciones y reglas de dependencia. Hay datos históricos y formatos anteriores, así que revisar conversores y compatibilidad antes de cambiar el contrato.
- Los cambios de esquema deben reflejarse en los modelos compartidos y en migraciones Alembic. Los catálogos de referencia se cargan con seeds; no asumir que una base vacía o una imagen publicada ya incluye datos.
- La actualización de formularios tiene reglas de negocio ligadas a submissions. Revisar el servicio actual antes de cambiar reemplazo/edición; la bitácora de octubre de 2026 documenta restricciones y comportamiento, pero confirmar en código y migración vigentes.
- La SPA depende de endpoints reales y de contratos compartidos entre `services/` y Core/Auth. Distinguir una operación local de una persistida: no presentar como sincronizados datos que no llegaron al backend.
- Archivos tienen flujos propios en Core y conexión/integración con Google Drive en la infraestructura reciente; no asumir que el antiguo módulo de archivos de Auth es operativo (sus rutas están comentadas).

## Seguridad y despliegue

- JWT usa llaves configuradas mediante secretos; no aflojar validación de firma/expiración ni introducir llaves de desarrollo en el código.
- El refresh web se maneja mediante cookie y el access token acompaña las llamadas protegidas. El frontend reintenta tras renovar sesión; mantener coordinados el manejo de `401`, cookie, credenciales y proxy.
- Los routers Core usan dependencias de contexto de acceso. No inferir que autenticar equivale a autorizar cada acción: comprobar los chequeos concretos de usuario/rol/actor en el caso de uso antes de ampliar endpoints.
- Separar migración, seed y carga de estructura. En un entorno nuevo, definir secretos y ejecutar el pipeline de persistencia antes de esperar que el sistema tenga catálogos o administrador inicial.
- Compose tiene variantes (`compose.override.yaml`, `compose2.yaml`, copia); al investigar comportamiento de despliegue, identificar explícitamente qué archivo/combinación se usa. `compose.yaml` es el punto de referencia principal aquí.

## Pautas prácticas para futuras tareas

1. Localizar primero el endpoint, caso de uso, repositorio/UoW, modelo y esquema afectados; seguir el contrato hasta el frontend si aplica.
2. Si se altera persistencia, actualizar modelo + migración + seed/populator que corresponda; no editar una migración ya aplicada como sustituto de una nueva.
3. Mantener datos de ejemplo/credenciales fuera de código y documentación. Las bitácoras contienen valores de desarrollo que no deben replicarse.
4. Tratar `Documentación/ARQUITECTURA_BACKEND.md` y `cambios*.md` como contexto evolutivo, no como verdad absoluta: contrastar afirmaciones con el código/configuración actual.
5. Tener presente que hay funcionalidades descritas como pendientes en bitácoras; comprobar el estado actual antes de repetir ese diagnóstico.

## Fuentes de contexto en el repositorio

- `Readme.md`: visión del monorepo y arranque.
- `Documentación/ARQUITECTURA_BACKEND.md`: revisión de backend con fecha histórica indicada en el encabezado.
- `cambios.md` y `cambios-2026-10-20.md`: bitácoras de implementación, decisiones y pendientes.
- `compose.yaml`, `nginx.conf`, `indice-de-innovacion-publica/nginx.conf`: topología y proxy.
- Código actual bajo `Auth/src`, `Core/src`, `Packages/shared/src`, `Persistence/src` y `indice-de-innovacion-publica/src`.
