# Plan de extracción de `client/` a `kairos-mem`

> **Bloque:** K8 de la iniciativa `identity-oauth` de Kairos (CA-72 a CA-75 y CA-78 a CA-81). Usa también los bloques K4 y K5 (CA-28 a CA-48) para los tokens OAuth.
> **Spec:** `docs/roadmap/2026-12-16-identity-oauth/spec.md` del repo `daycry/kairos`, rama `feat/oauth-identity`. Su `design.md` se está escribiendo; este plan se ajustará a él.
> **Origen:** `client/` del monorepo `daycry/kairos`, paquete `@daycry/kairos` 0.4.2, estudiado en la rama `feat/access-control-close` (`c1668fb`) el 2026-12-16.
> **Estado:** borrador para revisión. Todavía no se copia código de `client/`. **Replanificado el 2026-12-17** por el reparto de la memoria (spec `7edf6a6`): `kairos-mem` 1.0 es local primero y absorbe el journal de custom-agents (§5.4, §9).

## 0. Decisiones que este plan da por fijas

| Decisión | Origen |
|---|---|
| `kairos-mem` es un repositorio propio, público, y un plugin instalable en Claude Code, Codex y OpenCode, con o sin custom-agents | Usuario, 2026-12-16 (spec, «Decisiones del usuario») |
| **La primera publicación es la v1.0.0.** No es compatible con el cliente 0.4.x: no conserva alias, comandos ni rutas que un diseño limpio no necesite | Usuario, vía la sesión kairos, 2026-12-16 |
| **No hay clave `mp_` ni modo de respaldo.** custom-agents v5.0.0 depende de `kairos-mem` | Usuario, vía la sesión kairos, 2026-12-16 |
| **No hay convivencia.** El monorepo solo deja una nota de traslado | Usuario, vía la sesión kairos, 2026-12-16 |
| **`kairos-mem` se instala y funciona sola**, con su propio marketplace y la misma experiencia con o sin custom-agents. El marketplace `daycry` también la lista, por comodidad | Usuario, vía la sesión kairos, 2026-12-16 (§6 y §6.1) |
| **La CLI de contrato es `token`, `call` y `version`**, más `status` como añadido acordado con custom-agents (§5.2) | CA-73; acuerdo con custom-agents del 2026-12-16 |
| Descubrimiento por `KAIROS_MEM_BIN`, después el `PATH` y después `~/.kairos/install.json`. El fichero de credenciales no es interfaz | CA-73 |
| La memoria de agentes tiene **un solo dueño, `kairos-mem`**, local y en la nube. custom-agents 5.0.0 no captura sesiones ni guarda journal propio; a Kairos solo envía, a través del proveedor de memoria, el canon curado, los hitos y las relaciones del ledger | CA-74; usuario, 2026-12-17 («Reparto de la memoria») |
| **Local primero, como claude-mem.** Sin cuenta, `kairos-mem` guarda, busca e inyecta contexto con un almacén en el disco del usuario. Con el login de Google sincroniza con Kairos | CA-78; usuario, 2026-12-17 |
| `kairos-mem` absorbe el journal de custom-agents (captura de turnos, entrada por sesión, reinyección, búsqueda, candidatas), **portado a Node**, y lo mejora según CA-79 | CA-79; usuario, 2026-12-17 |
| Curación de memoria propia (validar, corregir, promover, deduplicar, sustituir, olvidar). **Nunca escribe el canon** `docs/knowledge/approved/`: solo propone candidatas a `knowledge-curator` | CA-80 |
| custom-agents habla con «el proveedor de memoria» por un contrato versionado, que `kairos-mem` cumple de forma nativa y claude-mem con un adaptador de custom-agents (§5.5) | CA-81 |
| Los contratos se generan en Kairos con su commit. `kairos-mem` los vendoriza con commit y hash, y su CI ejecuta `kairos-it` contra la imagen del servidor fijada por digest en GHCR | CA-74 |
| Login solo con Google mediante el servidor OAuth de Kairos. Tokens opacos `mpo_` de 90, 180 o 365 días, sin refresco. Al caducar se reconecta | P-02, P-05, P-09 de la spec |
| Los clientes MCP interactivos se conectan **sin cabecera**, con su propio OAuth (`claude mcp add --transport http`, `codex mcp login`, `opencode mcp auth`) | P-06 de la spec |
| La redacción, la cola y `doctor` se quedan en el cliente. En Kairos no hay `diagnose` | P-15 de la spec |

## 1. Qué hay hoy en `client/`

61 ficheros versionados y unas 8.600 líneas. Node ≥ 20.12, ESM y **ninguna dependencia npm**. Licencia MIT. 102 commits en `client/` y 3 más en su ruta anterior, `packages/kairos-cli/` (movida en `ba954b4`, T-61).

| Módulo | Líneas | Qué hace |
|---|---:|---|
| `bin/kairos.mjs`, `lib/cli.mjs` | 154 | CLI `kairos`: `install`, `doctor`, `recover`, `mcp`, `hook`, `daemon`, `sync`, `status`, `queue-retry` y `queue-retire` |
| `lib/install.mjs`, `lib/config.mjs`, `lib/files.mjs` | 690 | Instalador por proyecto. Copia el runtime a `.kairos/runtime/<versión>/`, fusiona `.mcp.json`, `.codex/config.toml` y `opencode.json` (V1/V2), y guarda copias de seguridad, un diario y `recover`. Hace escrituras atómicas, usa locks y comprueba los permisos de la clave |
| `lib/hooks.mjs`, `lib/opencode.mjs` | 195 | Handlers de hooks de Claude y Codex, y adaptador de plugin de OpenCode |
| `lib/capture.mjs`, `lib/lifecycle.mjs`, `lib/lifecycle-config.mjs` | 406 | Captura `summary`/`full`, contexto automático, dispatcher en segundo plano e IPC v2 con AES-256-GCM. Aquí vive `credential.json` |
| `lib/outbox.mjs`, `lib/dispatcher.mjs` | 643 | Outbox v2 con journal, límites, reintentos y conciliación por `event_status` |
| `lib/privacy.mjs` | 1.519 | Redacción local, verificada contra `docs/contracts/redaction-cases.json` |
| `lib/mcp.mjs`, `lib/mcp-write-tools.json` | 342 | Puente stdio a `/mcp/` con `Bearer` leído de un fichero de clave, y `doctor --online`. El JSON lo **genera** `scripts/export-contracts.py` del monorepo |
| `lib/code-analysis.mjs`, `lib/code-worker.mjs`, `lib/vendor/tree-sitter/` | 133 y binarios WASM | Herramientas locales `code_*`, apagadas por defecto. No son memoria |
| `tests/` | ~4.900 | `node --test` sobre 9 ficheros, `release-check` sin red, smoke de `npx` y fixtures que también usa el servidor |
| `Dockerfile.test`, `Dockerfile.parser` | — | Contenedor de pruebas aislado y descarga reproducible de `tree-sitter-wasm` |

### 1.1 Hilos con el resto del monorepo

Son lo que impide mover `client/` sin más.

| Hilo | Sentido | Dónde |
|---|---|---|
| Contrato de redacción | cliente ← `docs/contracts/redaction-cases.json` | `tests/redaction-cases.test.mjs:6`, `tests/redaction-capture-fixture.mjs:10`, `Dockerfile.test:4` |
| Mensajes de límite del MCP | cliente ← `mcp/tests/limit-messages.json` | `tests/mcp.test.mjs:30`, `Dockerfile.test:5` |
| Herramientas de escritura | `scripts/export-contracts.py:159` → `client/lib/mcp-write-tools.json` → `server/.../test_limits.py:96` | Lo genera el servidor, lo usa el cliente y el servidor lo vuelve a leer |
| Casos de presupuesto de privacidad | `client/tests/privacy-budget-cases.json` debe ser **idéntico** byte a byte a la copia del servidor | `scripts/tests/test_privacy_budget_cases.py` |
| Código del cliente dentro de la imagen del servidor | `server/memory_platform/Dockerfile:82-87` copia `client/lib`, `package.json` y dos fixtures `.mjs` | `test_redaction_routes.py:608`, `lifecycle_probe.py:108` (ejecuta `client/tests/lifecycle-live.mjs`) |
| Versión de los componentes | `deploy-memory.py:release_version` etiqueta las imágenes con la versión de `client/package.json`; `test_versions.py` lee `client/lib/config.mjs` y busca `@daycry/kairos` en los CHANGELOG | `scripts/deploy-memory.py:99`, `server/.../test_versions.py:148-169` |
| Scripts que ejecutan la CLI | `accept-native-clients.py`, `measure-request-profile.py`, `rehearse-access-capture.mjs`, `deploy-memory.py` (`--roundtrip` con `kairos mcp`) | `scripts/` |
| CI | Job `client` (`npm test` y `release:check`); `test_ci_workflow.py:249` lo comprueba | `.github/workflows/ci.yml:77-93` |
| Documentación | `docs/install.md`, `docs/release-cli.md`, `docs/code-analysis.md`, `docs/operations.md` (`kairos doctor`), `docs/RAG-INDEX.md` y `docs/index.md` | `docs/` |
| Otros | `.gitignore:14` (`client/artifacts/`), `scripts/frozen-source-gate.py:50` (lista de componentes) | — |

## 2. Qué se mueve y qué se queda

### 2.1 Se mueve a `kairos-mem`, con su historia

- `client/bin`, `client/lib` (salvo lo que se decide en §2.4), `client/tests`, `README.md` y `LICENSE`.
- `docs/release-cli.md` y la parte de `docs/install.md` que habla del cliente. Se reescriben para la v1.0.0.

### 2.2 Se queda en el monorepo de Kairos

Esto lo hace la sesión kairos; este repositorio no toca el monorepo.

- **Las pruebas de contrato del servidor:** `test_contract_additive.py`, `export-contracts.py` y todo `docs/contracts/`. Es la fuente de verdad que `kairos-mem` vendoriza.
- **Una nota de traslado**, `client/MOVED.md` o una sección en `docs/install.md`, que apunta a `daycry/kairos-mem` y al commit de la extracción. **No hay periodo de convivencia:** `client/` se borra en el mismo PR.
- **Cambios en el monorepo, confirmados por la sesión kairos el 2026-12-16:**
  - `export-contracts.py` escribe `mcp-write-tools.json` en `docs/contracts/`, y `test_limits.py` lo lee de ahí.
  - La fuente de verdad de `privacy-budget-cases.json` y `redaction-cases.json` sigue siendo el servidor, en `docs/contracts/`. `kairos-mem` los vendoriza con hash.
  - `lifecycle_probe.py` y las fixtures `.mjs` que hoy corren dentro de la imagen del servidor se sustituyen por **eventos de captura de referencia («golden») en JSON**. Los genera la CI de `kairos-mem` y el monorepo los vendoriza con commit y hash. El servidor deja de ejecutar Node del cliente.
  - La prueba de extremo a extremo cliente↔servidor (`lifecycle-live.mjs`) pasa a la CI de `kairos-mem` (§7).
  - `server/VERSION` es la única fuente de la versión del servidor, para `deploy-memory.py`, `test_versions.py` y las imágenes. Los CHANGELOG del monorepo dejan de nombrar `@daycry/kairos`. `kairos-mem` lleva su versión aparte.
  - El job `client` sale de `ci.yml` y de `test_ci_workflow.py`, y `client/` sale de `frozen-source-gate.py`.
  - Los scripts que ejecutan la CLI se retiran o pasan a llamar a un `kairos-mem` instalado, descubierto como en CA-73.

### 2.3 Dependencias entre los dos repositorios

| Sentido | Qué | Cómo se fija |
|---|---|---|
| Kairos → `kairos-mem` | Contratos de `docs/contracts/` (`kairos-mcp.json`, `memory-platform.openapi.json`, los esquemas `*.v1`, `redaction-cases.json`, `privacy-budget-cases.json`, `mcp-write-tools.json`, el contrato OAuth de CA-48), `mcp/tests/limit-messages.json` (o su sucesor en `docs/contracts/`), `scripts/kairos-it.py` e imagen del servidor | `vendor/kairos/SOURCE.json`: commit de Kairos, sha256 de cada fichero y digest de la imagen en GHCR |
| `kairos-mem` → Kairos | **Solo los eventos de captura de referencia en JSON**, que son fixtures de prueba | El monorepo los vendoriza con el commit y el hash de `kairos-mem`. Es la única dependencia en sentido inverso, aceptada por la sesión kairos porque no es código que se ejecute |

No hay ciclo en la CI: cada lado fija la versión del otro con un hash y la actualiza con un PR propio.

### 2.4 Lo que no entra en la v1.0.0

En un diseño limpio estas piezas sobran. Siguen en la historia del repositorio.

| Pieza 0.4.x | Destino en 1.0.0 | Motivo |
|---|---|---|
| Puente stdio `kairos mcp --key-file` | **Se retira** | Los clientes interactivos hablan directamente con `<url>/mcp` usando su propio OAuth (P-06). Para procesos sin cabeza está `kairos-mem call` |
| `--key-file` y `key_file_too_open`/`key_file_synced` | **Se retira** y se sustituye por el almacén de tokens (§5.3) | No hay claves `mp_` |
| `credential.json` de `doctor --online` (prefijo, `key_id`, `expires_at`) | Se reutiliza su idea en el almacén de tokens | Ya no hay que adivinar la caducidad: el token la trae |
| Instalador por proyecto con copia del runtime en `.kairos/runtime/<v>/` y la lista `COMPATIBLE_VERSIONS` | **Se retira.** El código vive en el plugin o en el paquete global | Lo instala el gestor de plugins de cada runtime o `npm i -g` |
| Fusión de hooks en `.claude/settings.json` y `.codex/hooks.json` | Se sustituye por los hooks **del propio plugin** | Un plugin declara sus hooks. Sin plugin, `kairos-mem setup` hace la fusión como hoy |
| Fusión segura de JSON y TOML con copias, diario y `recover` | **Se conserva** | La necesita `kairos-mem setup` para registrar el MCP sin plugin y para OpenCode |
| Herramientas `code_*` con tree-sitter (unos 3 MB de WASM) | **Fuera de 1.0.0** (pregunta U-1) | No son memoria y dependían del puente stdio, que se retira |
| Outbox, dispatcher, IPC, redacción, captura y contexto | **Se conservan** | Son el núcleo del plugin |

**Alcance frente a claude-mem** (visión del usuario, 2026-12-17: `kairos-mem` es a Kairos lo que claude-mem es a cmem.ai; acordado con la sesión kairos):

| Pieza | Versión | Notas |
|---|---|---|
| Etiquetas `<private>…</private>` | **1.0.0** | El cliente las quita antes de redactar y de encolar (§5.1). Kairos las descarta también, como defensa en profundidad (T-107/CA-77), y los casos entran en `redaction-cases.json`, que comparten los dos lados |
| Skill de búsqueda en tres capas (`search` → `timeline` → `details`) | **1.0.0** | `skills/kairos-memory`. No toca el servidor: `search` ya devuelve `excerpt` y no el cuerpo, `timeline` acepta `anchor_ref`, `details` hasta 20 `refs` con `max_chars`. La skill controla el presupuesto con `limit` y `max_chars` |
| Hooks de `SessionStart`, `UserPromptSubmit` y `SessionEnd` | **1.0.0** | El 0.4.x registraba seis eventos. `PostToolUse`, `PreCompact` y `Stop` se quitaron el 2026-12-22: no hacían nada y arrancaban un proceso Node, el primero en cada uso de herramienta |
| Más clientes (Cursor primero) | **1.1** | Un adaptador por runtime en `lib/runtimes/<cliente>.mjs` desde la 1.0, para que añadir uno sea aditivo. Sin cambios en el servidor |
| Compresión de observaciones en el cliente con el agente del usuario | **1.x, opcional y nunca por defecto** | Gasta tokens del usuario, añade latencia a `Stop` y `SessionEnd`, solo es natural en Claude Code y pasaría el texto en claro por otro LLM antes de redactarlo. Necesitará `summary_source` en el evento y que el servidor no vuelva a extraer lo que llega resumido (en «Fuera» de la spec de Kairos). **Hecho en `ci/1.9` (2026-12-25)**, sin tocar el contrato: el resultado de la sesión, sin IA y encendido, y el resumen con `claude`, apagado, con el texto redactado antes de salir |

## 3. Cómo se conserva la historia

**Herramienta: `git filter-repo`, no `git subtree split`.** `subtree split` solo sigue un prefijo y perdería los commits de `packages/kairos-cli/` anteriores a T-61. `filter-repo` reescribe las dos rutas a la raíz en una sola pasada.

Procedimiento. Se ejecuta en una copia desechable y nunca en el clon de trabajo del monorepo:

```bash
git clone --no-local --single-branch --branch main https://github.com/daycry/kairos.git kairos-extract
cd kairos-extract
git filter-repo \
  --path client/ --path packages/kairos-cli/ \
  --path docs/release-cli.md \
  --path-rename client/: --path-rename packages/kairos-cli/: \
  --path-rename docs/release-cli.md:docs/release.md
git log --oneline | wc -l          # se espera unos 105 commits
git tag extract/source-<sha-corto-de-main>
```

Después, en este repositorio:

```bash
git fetch ../kairos-extract main:import/client-history
git merge --allow-unrelated-histories --no-ff import/client-history \
  -m "Import the Kairos client history from daycry/kairos@<sha>"
```

Comprobaciones antes de hacer push. Ninguna se salta:

1. **Secretos:** `gitleaks detect` sobre toda la historia importada. Las fixtures de prueba usan valores falsos; se revisa cada aviso.
2. **Autores:** los 104 commits usan `7590335+daycry@users.noreply.github.com`; no se expone ningún correo nuevo. El monorepo ya es público.
3. **Fines de línea:** el monorepo usa `* -text` en `.gitattributes`, es decir, los bytes tal cual. `kairos-mem` adopta el mismo fichero en el commit de importación. Hay que comprobar que `git ls-files --eol` da el mismo reparto que en el origen (49 `lf`, 6 `crlf` y 6 binarios).
4. **Trazabilidad:** el commit de merge nombra el SHA de origen. Ese SHA queda en `docs/release.md` y en la nota de traslado del monorepo.

El fichero `docs/install.md` del monorepo no entra con su historia: mezcla servidor y cliente. Su parte de cliente se reescribe aquí.

## 4. Paquete, nombres y versiones

| Elemento | Valor |
|---|---|
| Paquete npm | `@daycry/kairos-mem` |
| Ejecutable | `kairos-mem` (sin alias `kairos`) |
| Versión inicial | **1.0.0**. Antes de publicar habrá prereleases `1.0.0-alpha.N`, solo como tags de git, sin npm |
| Versión del contrato CLI | `contract: "1"`. Independiente de la del paquete: solo sube con un cambio incompatible de `token`, `call` o `version` |
| Node | ≥ 20.12, sin dependencias npm, como hoy |
| Licencia | MIT |
| Datos de usuario | `~/.kairos/`, con `install.json` y `tokens/` (§5.3) |
| Estado privado (outbox y dispatcher) | `%LOCALAPPDATA%/kairos-mem/` en Windows y `${XDG_STATE_HOME:-~/.local/state}/kairos-mem/` en Linux y macOS. Una partición por `resource` y proyecto |
| Enlace del proyecto | `.kairos/project.json` en la raíz del proyecto, **sin secretos y versionable**: `{schema: 1, url, project_id, capture, context}` |

Las versiones de `kairos-mem` y del servidor son independientes. La compatibilidad se declara con la versión del contrato MCP y la imagen fijada por digest en la CI (§7), no con versiones gemelas.

## 5. CLI de `kairos-mem`

### 5.1 Comandos para personas

| Comando | Qué hace |
|---|---|
| `kairos-mem login [--url URL] [--device] [--scope read\|write] [--days 90\|180\|365]` | OAuth con PKCE S256 y redirección a `http://127.0.0.1:<puerto efímero>/callback`. La ruta tiene que ser exactamente `/callback`, la registrada para el cliente `kairos-mem`; solo si no puede escuchar en IPv4 usa `[::1]` (contrato OAuth de Kairos §3, RFC 8252 y RFC 9700). Con `--device`, o sin navegador, usa RFC 8628. Guarda el token en el almacén (§5.3). El `resource` es `<url>`, el de `/v1`, según el contrato OAuth de Kairos (`docs/contracts/kairos-oauth-clients.md` §2). Kairos acepta ese token también en `/mcp`. Como el consentimiento empieza sin ningún proyecto marcado (CA-34), `login` le indica al usuario qué proyecto del enlace debe marcar. Después consulta `/v1/auth/me` y avisa si ese proyecto no está entre los permitidos. El consentimiento lo decide el usuario en el portal (CA-34) |
| `kairos-mem logout [--url URL]` | `/oauth/revoke` (RFC 7009) y borra el token local |
| `kairos-mem setup [--client claude\|codex\|opencode\|all] [--project ID] [--capture off\|summary\|full] [--context off\|auto] [--dry-run\|--yes]` | Escribe `.kairos/project.json` y, **sin plugin**, registra el MCP HTTP y los hooks en cada cliente con la fusión segura que ya existe. Con plugin solo escribe el enlace del proyecto. Por defecto muestra una vista previa |
| `kairos-mem doctor [--online] [--json]` | Instalación, plugin o global, enlace, token (avisa 14 días antes de que caduque y, con un 401, dice «token caducado: ejecuta `kairos-mem login`», CA-47), cola y, con `--online`, `/v1/auth/me` y `tools/list` |
| `kairos-mem status`, `sync`, `queue retry\|retire --event-id` | Lo de hoy, agrupado bajo `queue` |
| `kairos-mem memory journal status\|replay\|recover\|latest\|select\|import\|depurar\|purge` (hecho en L2 y L4) y `kairos-mem memory search\|show\|forget\|validate\|promote` (L6 y L7) | La memoria local (§5.4) para personas: buscar, ver, depurar con vista previa, importar una vez el journal de custom-agents y curar. Las operaciones del contrato de memoria (§5.5) son los mismos subcomandos con `--json` |
| `kairos-mem hook --runtime R --event E` | Punto de entrada de los hooks; no es para personas. **Privacidad:** antes de la redacción y de la cola, quita todo lo que haya entre `<private>` y `</private>` en cualquier campo de texto del evento (prompt, entrada y salida de herramientas, resumen). Una etiqueta sin cerrar descarta el texto hasta el final. Lo privado nunca llega a disco |

### 5.2 CLI de contrato v1 (para custom-agents y otros plugins)

Es estable y versionada. Sus esquemas JSON están publicados en [`contracts/cli/v1/`](../contracts/cli/v1/README.md), y custom-agents los vendoriza con commit y hash como fuente de su doble (su tarea T-35). **Acordada con la sesión custom-agents el 2026-12-16.** stdout lleva solo el resultado o el error en JSON; los diagnósticos van por stderr.

| Comando | Entrada | Salida correcta (stdout, exit 0) |
|---|---|---|
| `kairos-mem version --json` | — | `{"version": "1.0.0", "contract": "1"}`. `contract` es una cadena con el número mayor. Un consumidor que espere otro mayor da un error claro y no llama |
| `kairos-mem status --json [--root DIR]` | — | `{"logged_in", "resource", "project_id", "scopes", "expires_at", "capture", "kind", "permissions", "features", "checked_at"}`. `capture` dice si **este proyecto** tiene la captura de sesiones activa en `kairos-mem` (CA-74). `kind`, `permissions` (los del proyecto del enlace) y `features` salen de la última respuesta de `/v1/auth/me`; `--online` la vuelve a pedir. Así custom-agents sabe si puede publicar sin tener el token. Nunca incluye el token. **Añadido al contrato de CA-73** a petición de custom-agents |
| `kairos-mem call <tool> --json [--root DIR] [--project ID] [--timeout-ms N]` | Argumentos de la herramienta como objeto JSON por stdin | El resultado de `tools/call` tal cual, `{"content": […], "structuredContent": {…}, "isError": false}`. Un `isError: true` de la herramienta también sale con exit 0: es un resultado, no un fallo del transporte. `--root` elige el enlace del proyecto (por defecto, el cwd). `--project`, si no coincide con el enlace, falla con `resource_mismatch` sin enviar nada. `--timeout-ms` impone el plazo del consumidor (custom-agents usa 5 s en lectura y 40 s en escritura) |
| `kairos-mem token --resource <url>` | — | `{"token": "mpo_…", "expires_at": "2027-03-16T10:00:00Z"}`. **Comando avanzado:** custom-agents no lo usa (§8). Se mantiene porque es parte de CA-73 |

**Errores tipados.** Van por stdout, `{"error": {"code", "message", "http_status"?, "server_code"?, "retry_after"?}}`, y el código de salida es fijo:

| Exit | `code` | Cuándo | Qué hace el consumidor |
|---:|---|---|---|
| 2 | `not_logged_in` | No hay token para ese `resource` | `kairos-mem login` |
| 3 | `expired` | El token ha caducado, localmente o por un 401 `invalid_token` | `kairos-mem login` |
| 4 | `resource_mismatch` | El `resource` o el `--project` no coinciden con el token o con el enlace; no se envía nada | Corregir la configuración |
| 5 | `transient` | Red antes de enviar, 5xx de una lectura, 429 o 503 con `retry_after` si viene | Reintentar más tarde |
| 6 | `insufficient_scope` | El token no tiene el nivel que necesita la operación | `kairos-mem login --scope write` |
| 7 | `rejected` | Rechazo permanente del servidor: 403, 404, 409, 422 o similar. Un 403 o un 404 en un proyecto quieren decir que el token ya no llega a él. `server_code` y `http_status` vienen del servidor | Dead-letter, sin reintento |
| 8 | `uncertain` | Una **escritura** (herramientas de `mcp-write-tools.json`) se cortó después de enviar el cuerpo: timeout, conexión cortada, 502 o 504 | Conciliar con `event_status` antes de reintentar. Nunca descartar |
| 64 | `usage` | Argumentos o JSON de entrada inválidos | Corregir la llamada |

Reglas: **ningún mensaje, log ni error contiene el token**. `token` es el único comando que lo escribe, y solo en stdout. La forma del almacén de tokens no es interfaz. Es CA-73 con dos ampliaciones acordadas, `status` y los códigos 5, 7 y 8: hay que reflejarlas en la spec de `identity-oauth` (lo hace la sesión kairos).

### 5.3 Almacén de tokens

- Un token por `resource` canónico, en `~/.kairos/tokens/<sha256(resource)[:16]>.json`, con `{resource, token, expires_at, scope, client_id, issued_at}`.
- Permisos: `0600` en Linux y macOS, y en Windows una ACL solo para el usuario. Se rechaza un fichero demasiado abierto (lo que hoy hace `key_file_too_open`) y se avisa si está en una carpeta sincronizada (lo que hoy hace `key_file_synced`, con la misma lista de proveedores).
- `~/.kairos/install.json` guarda `{bin, node, version, contract, installed_via: plugin|npm, installs}`; `installs` son todas las instalaciones conocidas (una por perfil), y arriba va la de versión más alta que exista. Lo escribe el hook `SessionStart` del plugin, solo si cambia, porque una instalación de plugin no pone nada en el `PATH`. Sirve para el descubrimiento de CA-73 y no contiene secretos. Si `bin` acaba en `.mjs`, `.cjs` o `.js`, el consumidor lo ejecuta con Node (`lib/discover.mjs`, exportado como `@daycry/kairos-mem/discover`).
- `kairos-mem token` solo entrega el token de `kairos-mem login`. Con `KAIROS_MEM_TOKEN` definido responde `not_logged_in`: esa credencial ya es del llamante y repetirla solo copiaría un secreto.
- **CI y procesos sin usuario:** la variable `KAIROS_MEM_TOKEN`, con su `resource` en `KAIROS_MEM_RESOURCE`, acepta una credencial que no sale de `login`. Puede ser el token de CI emitido en el portal (`mpo_`, `kind=ci`, CA-42) o la credencial de servicio que emite `memory-admin` en la pila aislada de la CI. `kairos-mem` no la guarda ni mira su formato; la valida el servidor. No es un modo de respaldo con `mp_`: no hay ningún comando para guardar una clave, y fuera de la CI el único camino es `login`.

### 5.4 Memoria local primero (CA-78 a CA-80)

**Modelo.** Una sola canalización: todo lo capturado o guardado va primero al **almacén local**. La sincronización con Kairos es un consumidor más de ese almacén, no otro camino. Así el modo sin cuenta y el modo con cuenta son el mismo programa, y la cola de 0.4.x pasa a leer del almacén.

```text
hooks / memory save ──► redacción + <private> ──► filtros CA-79 ──► almacén local ──► contexto, búsqueda, curación
                                                                        │
                                                                        └─(tras login)──► outbox ──► Kairos (event_id idempotente)
```

**Almacén.** Vive en el estado privado (§4), fuera del repositorio, con una partición por proyecto: el `project_id` del enlace o, sin enlace, un identificador derivado de la raíz git. Formato: ficheros JSONL de solo añadir, con un índice compacto reconstruible (área, ficheros, kind, fechas y raíces de texto) y un cerrojo por partición. Es suficiente para miles de entradas por proyecto con Node 20.12 y sin dependencias (pregunta U-3 sobre `node:sqlite`). Entradas con `id` estable (`km_` + ULID), `source` para la idempotencia, `validation_status` y `superseded_by`.

**Journal portado de custom-agents.** El origen es la rama `feat/kairos-cliente` de `daycry/custom-agents`, no la v4.2.0, porque la Fase 4 de esa iniciativa ya trae el filtro de subagentes por `agent_id`, el de las sesiones de un turno sin cambios, el resumen sin cita, el `replay` que purga los logs antes de `done/` y `depurar`. Se porta a Node el comportamiento de `journal.py`, `journal-prompt.py`, `journal-capture.py`, `journal-io.py`, `hooks/session-context.py` y la parte del journal de `knowledge-view.py` (unas 4.400 líneas de Python en la v4.2.0). Sus pruebas sirven como especificación: custom-agents da la lista de casos que hay que reproducir. Se conservan:
- la captura del turno **sin el texto**: solo decisiones y pendientes extraídos en memoria;
- el `event_id` determinista y el envelope de `SessionEnd` sin git, sin IA y sin red;
- `replay` y `recover` para las sesiones huérfanas;
- los ficheros tocados según git;
- el resumen determinista;
- `latest` y `select`;
- las candidatas (≥ 2 sesiones, ≥ 2 raíces, Jaccard ≥ 0,6).

Se une con la captura de 0.4.x (`capture.mjs`, `privacy.mjs`, `outbox.mjs`) cuando llegue `client/` (F1).

**Pruebas de paridad** (las fija custom-agents). Hay que reproducir sus casos, y una tabla caso a caso cierra L2:
- en `agent-kits/shared/`: `test_journal.py`, `test_journal_selection.py`, `test_journal_io_deadline.py`, `test_journal_payloads_redactados.py`, `test_journal_plazo_desde_el_arranque_del_proceso.py`, `test_journal_espera_minima_desde_la_primera_espera_real.py`, `test_journal_curation_handoff.py`, `test_journal_filtro_de_sesiones.py`, `test_journal_resumen_sin_cita.py` y `test_journal_depuracion.py` (con la salvedad de `depurar`);
- en `tests/`: `test_journal_capture_refuses_shared_paths_and_keeps_every_capture.py`, `test_journal_initiative_at_capture.py`, `test_journal_single_current_initiative_rule.py`, `test_session_context.py` (solo la memoria), `test_hook_network_egress.py` (los hooks de captura no tocan la red), `test_memory_local_recovery.py` y `test_memory_recovery_protocol.py`.

**Filtros y resumen (CA-79).** No crean entrada: las sesiones de subagentes, las peticiones internas de la app y las sesiones de un turno sin cambios en el repo. El resumen nunca es el texto de un turno: es el determinista, salvo que el usuario active la opción de IA (pregunta U-4). `kairos-mem memory depurar` aplica los mismos filtros al almacén existente, con vista previa, y funciona **por lista blanca**: solo descarta lo que tiene firma positiva de basura. Esa firma es la del formato nuevo con `resumen_por: determinista`, como mucho 1 turno, sin ficheros, tareas, decisiones ni pendientes, sin aviso de conservación, y con la marca de escritura del filtro. El `depurar` actual de custom-agents borra entradas sin marca escritas con la captura apagada, un defecto conocido que no se porta. `kairos-mem memory import-journal` importa una sola vez `docs/knowledge/journal/` de custom-agents, pasando por los filtros y la redacción. No repite una entrada ya importada (la reconoce por el `session_id` de su frontmatter) y conserva la marca «conservada: …» de `## Avisos`. El directorio queda como histórico de solo lectura; borrarlo lo decide el usuario. **Si una sesión la capturaron los dos plugins** (instalación de kairos-mem antes de custom-agents 5.0.0), gana la entrada de kairos-mem: la importación no pisa una sesión que ya está en el almacén. Lo cuenta en su informe como «ya capturada» y no crea duplicados.

**Doble captura durante la transición.** custom-agents 4.x captura con sus propios hooks hasta la 5.0.0, salvo que tenga `sesion.journal: false` o `sesion.captura: false`. `kairos-mem doctor` y `kairos-mem memory status` avisan si detectan esa captura activa en el proyecto: logs `.claude/session-prompts-*.log` recientes, o entradas de `docs/knowledge/journal/` posteriores a la instalación de kairos-mem. El remedio que indican es poner esas dos claves a `false` en `.claude/dev.json`. custom-agents, por su parte, silenciará esos hooks cuando el proveedor anuncie `capture: true` (iniciativa `memoria-proveedor`). **Nada se sincroniza con Kairos sin pasar estos filtros.**

**Contexto y búsqueda.** En `SessionStart` (`startup` y `resume`; desde la 1.11, también `clear` y `compact`), el hook inyecta las últimas entradas y las decisiones abiertas con un presupuesto en caracteres. La búsqueda es por texto, área, ID o fichero, en tres capas: índice compacto, entradas vecinas y detalle acotado. Funciona sin red. Con sesión, `scope: all` añade los resultados de Kairos.

**Curación (CA-80).** Sobre el almacén: validar o corregir (`validation_status`), promover a regla o flujo importante, deduplicar, sustituir lo obsoleto (`superseded_by`) y olvidar (borrado local más `forget` en Kairos si estaba sincronizado). Lo que se cura en el portal de Kairos vuelve al almacén en la siguiente sincronización. Las candidatas se ofrecen a `knowledge-curator` por el contrato de memoria (`candidates` y `candidates ack`); `kairos-mem` nunca escribe `docs/knowledge/approved/`.

**Sincronización (necesita H3).** Tras `login`, sube las entradas que han pasado los filtros a través de la outbox, con `event_id` idempotente y conciliación con `event_status`. Las herramientas son `remember` y `observation_record_event`, según el `kind`. Sin servidor accesible, la cola guarda y reenvía. Desde otra máquina, `scope: all` encuentra lo subido. Aceptación (CA-78): sin login, una sesión deja su entrada y la siguiente la recibe como contexto; tras el login, esa entrada aparece una sola vez en Kairos y se encuentra desde una segunda máquina.

### 5.5 Contrato del proveedor de memoria (CA-81)

Borrador en [`contracts/memory/v1/`](../contracts/memory/v1/README.md), **acordado con custom-agents el 2026-12-17**. `save` admite `category` y `relations` (predicados CA-70), así que los hitos y las relaciones del ledger dejan de ir por `call`. Las candidatas traen lo que necesita `knowledge-curation.py propose`. Tiene cinco operaciones, `memory status`, `save`, `search`, `context` y `candidates` (con `ack`), con el transporte, los errores y los códigos de salida de la CLI v1. `version --json` añade `contracts.memory`. Todas funcionan sin cuenta. Lo cumplen `kairos-mem` de forma nativa y claude-mem con un adaptador del lado de custom-agents, que declara en `capabilities` lo que no puede hacer. La redacción y la cola existen en los dos plugins de forma deliberada, y los dos pasan `redaction-cases.json`.

## 6. Estructura del plugin multirruntime

```text
kairos-mem/
├── .claude-plugin/
│   ├── plugin.json            # Claude Code: name y version (obligatoria para los tags, §6.1)
│   └── marketplace.json       # marketplace propio, con un solo plugin y source "./"
├── .mcp.json                  # solo si se adopta la URL parametrizada (§6, «El MCP de Kairos»)
├── .codex-plugin/plugin.json  # Codex: skills, hooks, interface
├── .agents/plugins/marketplace.json   # marketplace propio para Codex
├── opencode/
│   └── kairos-mem.js          # plugin de OpenCode (hoy lib/opencode.mjs, V1 y V2)
├── hooks/
│   ├── hooks.json             # Claude Code: SessionStart, UserPromptSubmit, SessionEnd → `kairos-mem hook`
│   └── codex-hooks.json       # Codex: los mismos eventos con sus tiempos (3 s en SessionEnd)
├── skills/
│   ├── kairos-memory/SKILL.md # búsqueda en tres capas (search → timeline → details), context, remember, privacidad y <private>
│   └── kairos-setup/SKILL.md  # login, setup y doctor guiados
├── bin/kairos-mem.mjs
├── lib/                       # cli, auth (oauth, device, tokens), capture, outbox, dispatcher, privacy, setup, doctor
├── contracts/cli/v1/          # esquemas JSON de token, call, version y error (los publica kairos-mem)
├── vendor/kairos/             # contratos de Kairos vendorizados + SOURCE.json {repo, commit, sha256 por fichero}
├── tests/
└── docs/
```

Comportamiento:

- **Con plugin**, en cualquiera de los tres runtimes, los hooks vienen del plugin y apuntan a `node <raíz del plugin>/bin/kairos-mem.mjs hook …`. Si el proyecto no tiene `.kairos/project.json` o tiene `capture: off`, el hook no hace nada y sale enseguida. La política de captura del servidor sigue mandando: gana la más restrictiva.
- **Sin plugin** (el `.tgz` de la release con `npm i -g`), `kairos-mem setup` escribe hooks y MCP en los ficheros de cada cliente con la fusión segura de 0.4.x.
- **El MCP de Kairos** se registra como servidor **HTTP remoto**, `<url>/mcp`, y cada cliente hace su propio OAuth (P-06). El plugin no sabe la URL de cada instalación, así que el registro lo hace `kairos-mem setup` con el mecanismo de cada cliente (`claude mcp add --transport http --scope user`, `[mcp_servers.kairos]` con `url` en `~/.codex/config.toml` y `mcp` remoto en `opencode.json`). Después indica el comando de login nativo. En Claude Code, un `.mcp.json` de plugin expande variables de entorno en `url` (documentado: `"url": "${API_BASE_URL:-https://api.example.com}/mcp"`). Se descarta como vía principal porque obliga a exportar la URL antes de abrir el cliente; se decide en F2. En Codex, según la sesión kairos, `${CLAUDE_PLUGIN_ROOT}` no se expande en su `.mcp.json` (issue openai/codex#19582, por verificar).
- **Solo, sin custom-agents** (requisito del usuario, 2026-12-16): `kairos-mem` se basta para todo lo de la memoria. Login, registro del MCP, captura de sesiones, cola, redacción, `doctor` y las skills (buscar, pedir `context`, recordar y publicar) funcionan sin custom-agents. Nada de esto lo exige.
- **Con custom-agents** la experiencia es la misma. custom-agents solo añade lo suyo (curación, hitos y relaciones del ledger) a través de la CLI de contrato y no sustituye ninguna pieza de `kairos-mem` (§8).
- Los manifiestos copian el patrón que ya funciona en custom-agents para los tres runtimes (`.claude-plugin`, `.codex-plugin` y `.agents/plugins`). Los formatos de Codex y OpenCode se comprueban contra su documentación vigente en F2.

### 6.1 Distribución y releases

**Verificado** en la documentación oficial de Claude Code (marketplace-reference, dependencies, cli-reference y manifest-reference, consultada el 2026-12-16). Lo de Codex y OpenCode está **por verificar**.

| Canal | Cómo se instala | Notas |
|---|---|---|
| Marketplace propio (Claude Code) | `claude plugin marketplace add daycry/kairos-mem`, después `claude plugin install kairos-mem@kairos-mem` | `.claude-plugin/marketplace.json` en este repo, con un solo plugin y `source: "./"`. **No depende del marketplace de custom-agents** |
| Marketplace `daycry` (Claude Code) | Desde el marketplace de custom-agents | Por comodidad, custom-agents añade en su 5.0.0 una entrada con `{"source": "github", "repo": "daycry/kairos-mem", "ref": "kairos-mem--v1.0.0", "sha": "<40 hex>"}`; la documentación admite `ref` y `sha` |
| Codex | Marketplace propio en `.agents/plugins/marketplace.json`, y también en el de `daycry` | Por verificar en F2. Sin dependencias oficiales conocidas |
| OpenCode | El `.tgz` de la release con `npm i -g`, y `kairos-mem setup --client opencode`, que añade su carpeta a `plugins` (V2) o `plugin` (V1) de `opencode.json` | Con el paquete en npm bastará el nombre `@daycry/kairos-mem` |
| Sin plugin | El `.tgz` de la release con `npm i -g`, y `kairos-mem setup` | También sirve para el descubrimiento por `PATH` |

**Dependencia de custom-agents.** custom-agents declara `"dependencies": [{"name": "kairos-mem", "version": "^1.0"}]` en su `plugin.json`. La documentación lo matiza en dos puntos:

- Un nombre sin marketplace se resuelve en el **mismo marketplace** que el plugin que lo declara. Por eso hace falta la entrada en `daycry`.
- **Por defecto, Claude Code no instala una dependencia de otro marketplace**, salvo que el usuario ya la tenga instalada o que el marketplace raíz lo permita con `allowCrossMarketplaceDependenciesOn`. Quien instale `kairos-mem` desde su marketplace propio y después custom-agents desde `daycry` ya la tiene, así que la dependencia queda satisfecha. Hay que confirmarlo con una prueba de instalación en F3.

**Releases.**

1. `version` en `.claude-plugin/plugin.json`, en `.codex-plugin/plugin.json` y en `package.json` es la misma, `1.0.0`. La documentación solo exige `name`, pero los tags se construyen con `version`. El job `plugin-manifests` comprueba que coincidan.
2. El tag de la release es **`kairos-mem--v1.0.0`** (formato `<plugin>--v<versión>`), creado con `claude plugin tag --push`, con `--dry-run` primero. Contra este tag se resuelve el rango `^1.0` de custom-agents.
3. `release.yml` crea el tag y una release de GitHub con el `.tgz` y su `SHA256SUMS`. npm va aparte y puede esperar: `npm-publish.yml` sube ese mismo fichero como `@daycry/kairos-mem@1.0.0`, con provenance, después de comprobar su sha256 y que coincide con lo que empaqueta el tag.
4. Después, custom-agents fija ese `sha` y ese `ref` en el marketplace `daycry`.
5. Las prereleases `1.0.0-alpha.N` solo tienen tag git (`kairos-mem--v1.0.0-alpha.N`). No se publican en npm ni se listan en `daycry`.

**Prueba de aceptación de la distribución.** En F3, sobre máquinas o perfiles limpios: se instala `kairos-mem` **sola** en Claude Code, Codex y OpenCode, se hace login, se captura una sesión y se busca en la memoria, todo correcto. Después se repite en Claude Code con custom-agents instalado desde `daycry` y se comprueba que la dependencia se resuelve y que solo hay un dueño de la captura.

## 7. CI

GitHub Actions, con las acciones fijadas por SHA como en el monorepo y `persist-credentials: false`.

| Job | Qué comprueba |
|---|---|
| `test` | `npm test` en una matriz de Ubuntu, Windows y macOS × Node 20.12 y 22. Incluye las pruebas de OAuth y del flujo de dispositivo contra un **servidor de autorización simulado**, local y sin Google |
| `contract-cli` | Las salidas de `token`, `call`, `version` y `status` y los errores validan contra `contracts/cli/v1/`, y los códigos de salida son los de §5.2 |
| `vendor` | Cada fichero de `vendor/kairos/` coincide con el sha256 de `SOURCE.json`; los tests de redacción usan el `redaction-cases.json` vendorizado |
| `release-check` | `npm pack` sin red, comparación de la lista de ficheros, instalación desde el tarball con la caché vacía y smoke de `npx` (los scripts de hoy) |
| `plugin-manifests` | Los manifiestos de los tres runtimes son válidos, sus versiones coinciden con `package.json` y las rutas que declaran existen |
| `kairos-it` | Levanta el compose de la release con las imágenes de GHCR **fijadas por digest** (los digests están en `vendor/kairos/SOURCE.json`), `--embed-stub` y un proyecto Compose con nombre propio. Emite una credencial de servicio con `memory-admin`, de alcance mínimo y caducidad corta, solo para CI. Ejecuta el `scripts/kairos-it.py` vendorizado (`--base-url`, `--credential-file`, `--project`; salida JSON y «OK N comprobaciones» con exit 0) y después el recorrido real de `kairos-mem` (captura, conciliación y contexto; hoy `lifecycle-live.mjs`) con `KAIROS_MEM_TOKEN`. Nunca usa Google real ni recursos `knowledge-graphs-*`. Al final genera los eventos de captura de referencia que vendoriza Kairos (§2.3). El detalle de la pila lo fija `design.md` de `identity-oauth` |
| `release` | Manual y con aprobación del entorno: crea el tag `kairos-mem--v<versión>` con `claude plugin tag --push` y publica en npm con provenance (§6.1) |

Actualizar Kairos: `scripts/vendor-kairos.mjs --commit <sha> --image-digest <sha256:…>` descarga los contratos de ese commit, recalcula los hashes y abre un PR. Un PR de vendorizado nunca mezcla cambios de código.

## 8. Impacto en custom-agents (v5.0.0)

Lo implementa custom-agents; aquí solo se fija la interfaz.

Acordado con la sesión custom-agents el 2026-12-16:

- **Depende de `kairos-mem` sin respaldo.** Si no lo descubre (`KAIROS_MEM_BIN`, después el `PATH` y después `~/.kairos/install.json`), el backend `kairos` queda desactivado y su `/doctor` dice cómo instalar `kairos-mem`. Desaparecen la configuración de la clave `mp_` y el `Bearer` propio de `mcp-client.py`.
- **Comprobación de versión:** `version --json` al arrancar. Si el `contract` mayor no es `"1"`, da error y no llama.
- **Estado y token:** usa `status --json --root <dir>` para saber `logged_in`, `scopes`, `expires_at` y `capture`. Si falta la sesión o ha caducado, su `/setup` lanza `kairos-mem login` (con `--device` si no hay navegador). Pide `read`, y `write` solo si el proyecto publica lo curado o los hitos. **El token no entra nunca en el proceso de custom-agents:** no llama a `token` (su T-36). Queda un solo token por máquina y Kairos, no los dos que preveía la spec.
- **Transporte:** todo pasa por `kairos-mem call` con `--root`, `--project` y `--timeout-ms` (5 s en lectura, 40 s en escritura). Su cola decide con el código de salida: 5 reintenta, 7 va a dead-letter y 8 concilia con `event_status`.
- **Memoria (reparto del 2026-12-17):** custom-agents 5.0.0 no captura sesiones ni tiene journal. Retira `journal*.py`, los hooks `session-journal`, `user-prompt-capture` y la parte de journal de `session-context`. Para la memoria habla con el proveedor por el contrato de §5.5, y para el canon, los hitos y las relaciones hacia Kairos usa `call`. Si no hay proveedor, sigue con su ledger y su canon. `knowledge-find` e `knowledge-index` se quedan en custom-agents, porque buscan en el canon.
- **Pruebas:** su doble de la CLI (T-35) se construye y valida contra los esquemas de `contracts/cli/v1/`, que vendoriza con commit y hash.

## 9. Fases y puertas

| Fase | Puerta para empezar | Entrega |
|---|---|---|
| **F0** Preparación | — | README y este plan. Esquemas, ejemplos y test de conformidad de la CLI de contrato en `contracts/cli/v1/`, para el doble de custom-agents (T-35) |
| **F0.5** Esqueleto | Sin puerta: no depende de H1 | Hecho el 2026-12-17, sin código de `client/`: `package.json`, marketplace propio, manifiestos de Claude Code y Codex, hooks de los seis eventos (sin captura todavía; `SessionStart` escribe `install.json`), skills `kairos-memory` y `kairos-setup`, la CLI de contrato completa (`version`, `status [--online]`, `call`, `token`, todos los errores tipados) contra un Kairos simulado, `lib/discover.mjs`, `vendor/kairos/` provisional con `mcp-write-tools.json` y la CI básica (`test` en tres sistemas y dos Node, `release-check`). En F1, la historia importada se une con un merge sin perder este esqueleto |
| **F1** Importación | Hito **H1** de `identity-oauth` cerrado; la sesión kairos confirma §2.2 | Historia importada (§3), `.gitattributes`, renombrado a `kairos-mem`, tests en verde con los contratos vendorizados y la CI básica (`test`, `vendor` y `release-check`). Tag `1.0.0-alpha.1`, sin npm |
| **F2** Rediseño 1.0 | `design.md` de `identity-oauth` con los endpoints OAuth, el cliente propio y el contrato de CA-48 | Se retiran el puerto stdio y `--key-file` (§2.4). Entran `login`/`logout` contra el servidor simulado, el almacén de tokens, la CLI de contrato y sus esquemas, `setup` con el registro HTTP del MCP, los manifiestos, los hooks del plugin y las skills |
| **F3** Integración | Hito **H3** (K4 y K5) en una imagen de GHCR con digest | Job `kairos-it`, eventos de referencia para Kairos, ensayo manual con los tres clientes (como CA-55) y prueba de aceptación de la distribución (§6.1): `kairos-mem` sola, y después con custom-agents |
| **F4** Publicación | Revisión adversarial y de seguridad del diff; OK del usuario | **v1.0.0**: tag `kairos-mem--v1.0.0`, npm y marketplaces (§6.1). Kairos borra `client/` y deja la nota de traslado en el mismo ciclo. custom-agents publica v5.0.0 con la entrada en `daycry` y la dependencia |

**Replanificación del 2026-12-17 (local primero).** El modo local no depende de H1 ni de H3: no usa el servidor ni el código de `client/`. Solo necesita la redacción, que llega con F1. La sincronización depende de H3. Orden:

| Bloque | Puerta | Entrega | Horas base | Con +20 % |
|---|---|---|---:|---:|
| **L** Local primero (nuevo; fase 9 del ledger, parte sin puerta) | Ninguna: empieza ya. La publicación espera a F1 (redacción) | L1 almacén local (12 h) · L2 journal portado: captura sin texto, envelope de `SessionEnd`, `replay` y `recover`, ficheros tocados, resumen determinista, `latest`/`select` (34 h) · L3 filtros y resumen de CA-79 (10 h) · L4 `depurar` e `import-journal` (10 h) · L5 reinyección en `SessionStart` y `memory context` (8 h) · L6 búsqueda local en tres capas y `memory search` (10 h) · L7 curación de CA-80, candidatas y `ack` (18 h) · L8 contrato de memoria v1: esquemas, ejemplos, conformidad y comandos (10 h) · L9 `<private>` en la captura (3 h) · revisión y cierre (25 h) | 140 | 168 |
| **F1** Importación (fase 8) | H1 | Sin cambios | 26 | 31,2 |
| **F2** Rediseño sin login (fase 9, el resto) | F1 | T-29 retirar y almacén de tokens (8 h) · T-30 CLI de contrato (**hecha en F0.5**; 2 h para unirla al almacén) · T-31 `setup`, estado y enlace (12 h) · T-32 manifiestos (hechos), `doctor` y hooks conectados a la captura real (10 h) · **unir la captura de 0.4.x con el almacén local**: la outbox lee del almacén (14 h) · T-33 y T-34 revisión y PR (20 h) | 66 | 79,2 |
| **F3** Login, sincronización y distribución (fase 20) | H3 | Lo previsto (T-77 a T-82, 92 h) más: S1 sincronización por la outbox con `event_id` y conciliación (16 h) · S2 búsqueda `scope: all` con el servidor y deduplicación por origen (8 h) · S3 curación desde el portal de vuelta al almacén (10 h) · S4 aceptación de CA-78 con una segunda máquina (4 h) · revisión adicional (10 h) | 140 | 168 |
| **F4** Publicación | Sin cambios | | — | — |

**Avance de L:** L1 (almacén) hecho el 2026-12-17 en `lib/store.mjs`. Hay una partición por proyecto en el estado privado: `<project_id>--<clave del resource>` con enlace, y `local-<hash de la raíz git>` sin él. El almacén es JSONL de solo añadir con cabecera y generación, tiene un índice que se puede borrar y reconstruir, y un cerrojo entre procesos. Un cerrojo abandonado se recupera comprobando un token, para no borrar el de otro proceso. Además, todo se escribe en modo `O_APPEND`: aunque dos procesos crean tener el cerrojo, nunca se pisan. Sin un cerrojo de por medio, un lector no lee líneas que todavía no están en el índice. Lo verifican cuatro procesos que escriben en paralelo 60 entradas cada uno (240 en total). La idempotencia va por `source`, los campos de curación por `patch`, y `forget` reescribe el fichero sin el texto olvidado. Tolera una línea cortada por un fallo y las carreras de Windows al renombrar.

**Avance de L2:** L2a (captura del turno) hecho el 2026-12-17, según [`port-journal-design.md`](port-journal-design.md):
- `lib/journal/prompt.mjs` guarda solo lo extraído, con `<private>`, subagentes, redacción antes de recortar, cerrojo, rotación y purga a 30 días. El log vive en el estado privado.
- `lib/settings.mjs` aplica U-5: se captura en cualquier repositorio git o proyecto con `.kairos/project.json`, salvo `capture: "off"` en el proyecto o en el usuario.
- `lib/redact.mjs` es provisional hasta que F1 traiga `privacy.mjs`.
- `status.capture` refleja ya esa regla.

**L2b a L2e** hechos el 2026-12-17: cierre de sesión y cola, materialización (`replay`, `recover`, enriquecedores), reinyección en `SessionStart` (pasa la aceptación local de CA-78), resumen IA opcional y `memory journal`. Una revisión de paridad independiente encontró 13 fallos, ya corregidos. **L2f** hecho el mismo día: las 116 filas implementadas sin prueba la tienen ya, en 135 pruebas nuevas ([`port-journal-parity.md`](port-journal-parity.md) §0), con tres fallos más corregidos. **L2 queda cerrado**: 357 pruebas, 353 en verde y 4 omitidas por plataforma.

**L3** hecho el 2026-12-17. Casi todo entró con el port:
- el filtro de subagentes por `agent_id`;
- el de las sesiones de a lo sumo un turno sin cambios, con su motivo;
- el resumen determinista, que cuenta y nunca cita.

Las «peticiones internas de la app» no tienen marca documentada en ningún runtime, así que caen por el filtro de un turno (decisión del usuario en custom-agents T-08). L3 añade la única petición interna con marca propia: la sesión que `kairos-mem` arranca para su resumen IA, que los hooks no capturan.

**L4** hecho el 2026-12-17:
- `memory journal import` importa una vez `docs/knowledge/journal/`. No repite lo ya importado y no pisa lo capturado por `kairos-mem`; conserva «conservada: …», redacta, no pone la marca del filtro e ignora enlaces y ficheros ilegibles. Lo comprueban las cinco entradas reales del monorepo.
- `memory journal depurar` usa la lista blanca con la marca `ca79-v1`.
- `depurar --legacy` lista la basura importada y solo la borra con el código de confirmación de ese mismo listado.

**L5 a L8** hechos el 2026-12-17. **El bloque L queda cerrado.**
- **L5:** el contexto de memoria (historial citado, memoria validada o promovida y pendientes recientes, con presupuesto), que usa `SessionStart`.
- **L6:** la búsqueda en tres capas (`memory search`, `timeline` y `show`), y con sesión, `scope all` o `server` contra el `search` de Kairos.
- **L7:** la curación de CA-80 (validar, corregir, promover, sustituir, deduplicar y olvidar con lápida para la sincronización) y las candidatas a lección con `ack`, sin escribir nunca el canon.
- **L8:** el contrato de memoria v1 con esquemas, ejemplos, prueba de conformidad y comandos `--json`, y `version` con `contracts`.

**F1** hecho el 2026-12-17, desbloqueado por kairos tras fusionar access-control en `main` (`a86e61e`):
- **Importación:** `git filter-repo` sobre una copia desechable de `daycry/kairos` `main` produjo 119 commits, todos con el correo noreply. gitleaks solo encontró fixtures sintéticos.
- **Ubicación:** un commit en el lado importado lleva el cliente 0.4.2 a `legacy/0.4/`, porque la 1.0 ya es un rediseño. Los ficheros son byte a byte los originales (49 `lf`, 7 `crlf`, 6 binarios) y `git log --follow` cruza el traslado.
- **Merge:** el merge (`--allow-unrelated-histories`) no tuvo conflictos y nombra el SHA de origen.
- **Contratos:** vendorizados en `vendor/kairos/` con su commit cada uno: `redaction-cases.json`, `mcp-tool-permissions.json`, `limit-messages.json` (de `feat/oauth-identity` `1acb780`) y `mcp-write-tools.json` (de `main` `a86e61e`).
- **Pruebas:** las del 0.4 pasan en `legacy/0.4/` con `npm run test:legacy` (934), y la CI las ejecuta en un job propio. F2 llevará a `lib/` las piezas que se integran, empezando por `privacy.mjs` en lugar del redactor provisional.

**F2, primer paso** (2026-12-17): el redactor provisional desaparece. `lib/redact.mjs` usa el motor `privacy.mjs` del cliente, que pasa los 708 casos del corpus compartido de Kairos más los 2 de error (fail-closed). Encima añade una sola regla que el journal de custom-agents garantizaba y el corpus no cubre: «clave» y «contraseña» con un valor mixto. El marcador pasa a ser `[REDACTED]`, el del corpus. `privacy.mjs` sigue en `legacy/0.4/lib/` y entra en el paquete npm hasta que T-29 retire la copia del runtime del 0.4, que todavía lo carga desde ahí.

**F2: T-31 y T-32** hechos el 2026-12-17:
- `kairos-mem setup` escribe `.kairos/project.json`, con vista previa por defecto y `--yes`. Al enlazar un proyecto, mueve a su partición la memoria local que ya tenía.
- Con `--client`, sin plugin, registra el MCP remoto: en Codex (`[mcp_servers.kairos] url`) y en OpenCode (tipo `remote`) con copia de seguridad y sin pisar otro `kairos` salvo con `--replace`. En Claude Code solo indica `claude mcp add --transport http --scope user`, porque nunca edita `~/.claude.json`.
- `kairos-mem doctor [--online] [--json]` diagnostica instalación, proyecto, sesión (avisa 14 días antes de que caduque y dice «token caducado» después), memoria, cola, enriquecedores y servidor, con un remedio por aviso.

**Unión de la captura con la sincronización** hecha el 2026-12-17, con los formatos del código de Kairos (vendorizados de `278eacf`).
- **Subida:** `kairos-mem sync` sube cada entrada pendiente con `remember {event}`. Las sesiones van como `summary` con `session-summary.v1`; lo guardado, como `learning` o `note` con `facts` de CA-70.
- **Identificadores:** los UUID son deterministas, como en el 0.4. Repetir da `duplicate`, y un cambio posterior es la versión siguiente del mismo ítem.
- **Errores:** un corte se concilia con `event_status` y solo se reenvía el mismo evento. Un 403 o 404 de proyecto se queda en local, marcado.
- **Olvidos:** olvidar algo ya subido envía un `delete` sin el texto.
- **Estado:** `memory status` informa de la sincronización.

**T-29** hecho el 2026-12-17:
- `privacy.mjs` pasa a `lib/` con su historia, y su suite (736 pruebas, oráculos de CPU incluidos) se ejecuta en un paso propio de `npm test`, sin competir con el resto.
- El plugin de OpenCode se porta a `opencode/kairos-mem.mjs`, que es la exportación principal del paquete npm. El 2026-12-22 recupera la V2, que se había perdido al portarlo, y se prueba con OpenCode 2.0.12 real. Corre dentro del proceso de OpenCode: el mensaje del usuario es el turno, `experimental.chat.system.transform` inyecta el contexto una vez y `session.idle` es el cierre.
- `legacy/0.4/` se retira entero: todo lo que la 1.0 necesitaba está portado o sustituido. Las herramientas `code_*` quedan fuera (U-1, según la propuesta). Toda la historia del 0.4 sigue en git.

**Hooks sin plugin y sincronización automática** hechos el 2026-12-17:
- `setup --client` añade los hooks (tres eventos desde el 2026-12-22) en `~/.claude/settings.json` (con `UserPromptSubmit` asíncrono) y en `$CODEX_HOME/hooks.json`, el formato que Codex lee a nivel de usuario. En los dos usa Node y el script con ruta absoluta, sin tocar hooks ajenos y reemplazando una ruta antigua propia.
- En OpenCode añade la carpeta de la instalación a `plugins` (o a `plugin`, si el fichero solo tiene la clave de la V1).
- `SessionStart` y `SessionEnd` lanzan `kairos-mem sync --background` como proceso aparte, solo con enlace y sesión. Ese proceso usa su propio cerrojo, no se repite antes de 60 s y se apaga con `KAIROS_MEM_NO_AUTOSYNC=1`. El hook no usa la red.

**F2 queda cerrado**, salvo la revisión de todo el diff (T-33 y T-34).

**F3: `login` y `logout`** (T-77) hechos el 2026-12-17, según el contrato OAuth de Kairos (`278eacf`):
- **Loopback:** PKCE S256 en `127.0.0.1`, o en `[::1]` si IPv4 falla, con la ruta exacta `/callback`. Comprueba que `state` y `iss` sean los propios, canjea el código con `resource=<url>` y guarda lo que concede la respuesta, no lo que se pidió.
- **Dispositivo:** `--device` sigue RFC 8628 (`authorization_pending`, `slow_down` +5 s y errores definitivos).
- **Consentimiento:** antes indica qué proyecto marcar y después avisa si el token no llega a él.
- **Navegador:** en Windows se abre con `explorer.exe`, sin `cmd.exe`.
- **`logout`:** revoca con RFC 7009 y borra el token local.
- **Pruebas:** usan un servidor de autorización simulado que aplica las reglas del contrato. Ningún mensaje contiene el token.

**F3: T-78 y T-79** (2026-12-17):
- El paquete de Kairos en GHCR debe ser público o dar acceso a este repositorio. `vendor/kairos/kairos-mcp.json` y `vendor/kairos/kairos-it.json` deben proceder del mismo commit.
- **Eventos de referencia:** `scripts/golden-events.mjs` genera los eventos que Kairos vendoriza en `contracts/events/v1/` (sesión, cambio, hito y olvido), y `npm test` comprueba que están al día.
- **Job `kairos-it`**. Está listo y avisa de que se omite hasta que Kairos publique la pila con imágenes por digest y se incorpore como `vendor/kairos/kairos-it.json`. Arranca la pila aislada con embeddings simulados, configura Kairos sin proveedor externo y ejecuta el contrato del servidor y el ciclo real de la CLI (enlace, permisos, guardado, sincronización, búsqueda sin secretos y borrado). Al terminar elimina la credencial y los volúmenes. En local solo se arranca con el OK del usuario.
- **Release:** `.github/workflows/release.yml` es manual, con aprobación del entorno `release`. Comprueba la versión en los cinco manifiestos, pasa las pruebas, publica en npm con provenance (nunca una prerelease) y crea el tag `kairos-mem--v<versión>`.
- **Documentos:** guía de actualización en [`upgrade-from-0.4.md`](upgrade-from-0.4.md) y prueba de aceptación (T-80, manual y con el OK del usuario) en [`acceptance.md`](acceptance.md).

**T-33**. La revisión de K8-a detectó 1 Critical, 14 Important y 15 Minor, contando por separado las dos carreras de D10. La [revisión de K8-a](review-k8a.md) recoge las correcciones, los ajustes E1 y E2 y las revisiones posteriores R1–R8, N1–N3 y P1. Un revisor confirmó que las cinco pruebas T33 de login pasan en Windows con la caché de R8, incluida la de ACL real. Quedan pendientes la suite completa y la comprobación de las pruebas exclusivas de POSIX en la CI de Linux y macOS.

**S3**. Implementado contra Kairos T-108 fix3 (`278e5fb`, vendorizado). La comprobación de curación requiere `read` en el proyecto. Si falla, las entradas nuevas siguen subiendo con `write` y las ediciones sin comprobar esperan. La reconciliación y la comprobación previa de ediciones piden `include_state: true` e `include_content: false`. Los estados válidos se aplican incluso con `structured_omitted`, que en fix3 solo afecta a `items`. Las consultas rotan por antigüedad en `state-checks.json`, incluso para ítems `unknown`. Si un servidor anterior omite también los estados, S3 divide el lote en mitades hasta un máximo de 16 lecturas por pasada. Los ids pendientes rotan y cuentan en `state.omitted`. Si Kairos omite un id consultado individualmente, su edición sigue pendiente y figura en `sync.omitted` de `memory status` y `doctor`. Las lecturas atrasadas se descartan. Las validaciones y sustituciones se aplican sin duplicar registros sin cambios. Los borrados se ocultan en búsqueda y contexto, pero siguen accesibles por entrada o sesión del journal. `memory status` separa las ediciones inaccesibles de las pendientes. Para resolver un conflicto usa `kairos-mem memory sync --resolve <id> keep-local|take-remote`. Solo `take-remote` pide contenido para un único id. Si cambió el contenido local, requiere un ítem vivo y sustituye el título y el cuerpo tras limpiarlos. Si el contenido excede el límite, devuelve `usage` y conserva el conflicto. En un servidor antiguo que siempre omite el estado del ítem, también queda bloqueado `keep-local`. Actualiza a T-108 fix3 o resuelve en el portal.

Fase 9 del ledger (L + F2): de 108,5 h base (130,2 h con el +20 %) a **206 h base (247,2 h)**. Fase 20 (F3): de 92 h base (110,4 h) a **140 h base (168 h)**. Supuestos: el journal se **porta** a Node, no se copia; las pruebas de custom-agents son la especificación; los esquemas del contrato de memoria se acuerdan antes de L8; y la curación desde el portal (S3) solo necesita leer `validation_status` y `superseded` de Kairos, sin herramientas nuevas en el servidor. La incertidumbre más alta está en L2 (fidelidad del port) y en S3.

## 10. Preguntas

**Resueltas con la sesión kairos (2026-12-16):**

| ID | Pregunta | Respuesta |
|---|---|---|
| K-1 | Tests del servidor que ejecutan código del cliente (§1.1) | Aceptada la propuesta, con matices: `docs/contracts/` es la fuente de `redaction-cases` y de `privacy-budget-cases`; los eventos de referencia son la única dependencia inversa (§2.2 y §2.3) |
| K-2 | Fuente de versión del servidor | `server/VERSION`, única fuente |
| K-3 | `kairos-it` | `scripts/kairos-it.py` en el monorepo (se traslada desde custom-agents). Su credencial es de servicio, emitida por `memory-admin` en la pila aislada. Usa el compose de la release por digest con `--embed-stub`. El detalle irá en `design.md` |
| K-4 | Cliente OAuth propio preregistrado | **`kairos-mem`**, con loopback y dispositivo. Sustituye a `kairos-cli` de D-06. El contrato de CA-48 sale en borrador con el diseño, antes de H1, y se fija en H3 |
| K-5 | Calendario | F1 después de H1, prereleases `1.0.0-alpha` sin npm, y `1.0.0` cuando H3 esté en una imagen de GHCR con digest |

**Resueltas con la sesión custom-agents (2026-12-16):** la forma de los errores y los códigos 5, 7 y 8; `--root`, `--project` y `--timeout-ms` en `call`; `contract` como la cadena `"1"`; el comando `status --json` con `capture` por proyecto; un token por `resource` con `insufficient_scope`; y que custom-agents no use `token` (§5.2 y §8).

**Resueltas con la sesión kairos (2026-12-17):** el alcance frente a claude-mem (§2.4); `<private>` en los dos lados con un corpus común (T-107/CA-77); la búsqueda en tres capas sin cambios en el servidor; y la compresión en el cliente para la 1.x.

**Para el usuario:**

| ID | Pregunta | Propuesta |
|---|---|---|
| U-1 | ¿Entran las herramientas locales `code_*` (tree-sitter) en la v1.0.0? | **No.** Se quedan en la historia y, si se necesitan, vuelven como un plugin aparte |
| U-3 | Almacén local: ¿JSONL con índice (vale con Node 20.12) o `node:sqlite` (obliga a subir el mínimo a Node 22.13)? | **JSONL** en la 1.0. El usuario dejó la elección a la recomendación (2026-12-17). Se cambia a `node:sqlite` detrás de la misma interfaz cuando Node 22 sea el mínimo |
| U-4 | ¿Se conserva el resumen con IA opcional que hoy tiene el journal de custom-agents? | **Sí, opcional y apagado por defecto** (usuario, 2026-12-17). El resumen por defecto es el determinista |
| U-2 | ¿Se publica en npm además de en los marketplaces? | **Sí**, `@daycry/kairos-mem`. OpenCode lo necesita (§6.1), y además sirve para el uso sin plugin y para el descubrimiento por `PATH` |

## 11. Riesgos

| Riesgo | Mitigación |
|---|---|
| La v1.0.0 sin `mp_` no sirve contra un servidor anterior a H3 | La puerta de F4 exige H3 por digest; `doctor` avisa si el servidor no publica `/.well-known/oauth-protected-resource` |
| Los manifiestos de Codex u OpenCode no admiten hooks o MCP parametrizados | `kairos-mem setup` cubre el caso, igual que sin plugin |
| La CI acaba en un ciclo entre los dos repos | Kairos nunca ejecuta código de `kairos-mem`; solo vendoriza eventos JSON con hash. `kairos-mem` fija la imagen por digest |
| Se cuela un secreto al importar la historia | `gitleaks` sobre la historia importada antes de cualquier push (§3) |
| Fines de línea alterados en Windows (`core.autocrlf=true` en esta máquina) | `.gitattributes` con `* -text` en el commit de importación y comprobación con `git ls-files --eol` |
| El port del journal pierde comportamientos que custom-agents había endurecido (cerrojos, rutas redirigidas, Windows) | Las pruebas de custom-agents son la especificación y una tabla de paridad caso a caso cierra L2 |
| El almacén local guarda en claro algo que no debía | La redacción y `<private>` se aplican antes de escribir en disco, igual que antes de la cola. La publicación de L espera a la redacción de F1 |
| Dos plugins capturan a la vez durante la transición | custom-agents 5.0.0 retira su journal en el mismo ciclo, y `status.capture` y `memory status.capture` deciden quién captura |
| Un token aparece en logs o en errores | Una prueba recorre todos los mensajes de error y de `doctor` con un token marcado y falla si aparece (como CA-47) |
