[English](README.md)

# Contrato de la CLI de `kairos-mem`, versión 1

> **Estado: borrador acordado** con las sesiones kairos y custom-agents el 2026-12-16. Recoge CA-73 de la spec `identity-oauth`, ampliado con `status` y los códigos 5, 7 y 8. Se congela al publicar `kairos-mem` 1.0.0. Hasta entonces, cualquier cambio se avisa a los consumidores con el commit y los hashes.

Es la interfaz que usan otros plugins, como custom-agents, para hablar con Kairos a través de `kairos-mem`. El formato del token, el almacén de credenciales y los ficheros de `~/.kairos/` **no** son interfaz.

## Descubrimiento

Por este orden: la variable `KAIROS_MEM_BIN`, después `kairos-mem` en el `PATH` y después el campo `bin` de `~/.kairos/install.json`. Si la ruta encontrada acaba en `.mjs`, `.cjs` o `.js`, se ejecuta con Node. **Un `.cmd` o un `.bat` no se ejecuta nunca**: en Windows pasan siempre por `cmd.exe`, que no escapa `&`, `^` ni `%` (CWE-78), y matar `cmd.exe` al vencer un plazo deja colgado el `node` nieto. De un shim de npm se ejecuta con Node el script que envuelve; si no se encuentra, ese candidato no se puede usar. `~/.kairos/install.json` guarda en `bin` la ruta absoluta del `.mjs` de entrada (`bin/kairos-mem.mjs` del paquete o del plugin) y en `node` la de `process.execPath`, y nunca un shim. Si el `bin` registrado ya no existe, se prueban en orden los de `installs`, la lista aditiva de instalaciones conocidas (`{bin, node, version, contract, installed_via, seen_at}`): cada perfil de un cliente instala su propia copia, y `bin` es la de versión más alta que existe y se ha usado en los últimos 30 días. **`install.json` solo sirve para localizar la CLI:** es único por usuario y no dice que kairos-mem capture en el perfil, runtime o proyecto actual. `@daycry/kairos-mem/discover` (`findKairosMem`) implementa todo esto. Al arrancar, el consumidor ejecuta `version --json` y no llama si `contract` no es `"1"`.

## Comandos

| Comando | stdin | stdout con exit 0 | Esquema |
|---|---|---|---|
| `kairos-mem version --json` | — | `{version, contract}` y, de forma aditiva, `contracts: {cli, memory, enricher}` | [version.schema.json](version.schema.json) |
| `kairos-mem status --json [--root DIR] [--online] [--session-id ID [--session-at FECHA]]` | — | `{logged_in, resource, project_id, scopes, expires_at, capture, kind, permissions, features, checked_at}` y, con `--session-id`, `session_captured` | [status.schema.json](status.schema.json) |
| `kairos-mem call <tool> --json [--root DIR] [--project ID] [--expect-resource URL] [--timeout-ms N]` | Un objeto JSON con los argumentos de la herramienta | El resultado de `tools/call`, sin cambios | [call-result.schema.json](call-result.schema.json) |
| `kairos-mem token --resource <url>` | — | `{token, expires_at}` | [token.schema.json](token.schema.json) |

- En `status`, `kind`, `permissions` y `features` vienen de la última respuesta de `GET /v1/auth/me` (§9 del contrato OAuth de Kairos, `docs/contracts/kairos-oauth-clients.md`), y `checked_at` indica cuándo se leyó. `permissions` es lo que el token puede hacer en el proyecto del enlace; si es `[]`, el token no llega a ese proyecto. `scopes` son los ámbitos OAuth (`read`, `write`), no permisos. Sin `--online`, `status` no usa la red. Con `--online`, consulta `/v1/auth/me` en ese momento y, si falla, devuelve un error tipado.
- `resource` es `<url>`, el recurso de `/v1` que usa el token de `kairos-mem`. Kairos acepta ese token tanto en `/v1` como en `/mcp`.
- **¿Capturó kairos-mem esta sesión?** Otro plugin que lleve su propio journal lo pregunta con `--session-id` antes de guardar su entrada. No usa la red. Una versión anterior responde `usage` (64).
  - `session_captured: true`: los hooks de kairos-mem se ejecutaron en esa sesión y proyecto con la captura encendida. No quiere decir que haya entrada: el filtro descarta las sesiones triviales y el usuario puede olvidar una. En los dos casos, el otro plugin no debe guardarla.
  - `false`: se sabe que no se ejecutaron. Exige `--session-at`, un momento de la sesión en RFC 3339, porque solo se puede afirmar si el registro ya existía entonces y no ha fallado desde esa fecha.
  - `null`: no se sabe (sin `--session-at`, registro posterior a la sesión o reiniciado por un fallo, más de 45 días, o la captura estaba apagada).
- **`capture: false` es una decisión del usuario:** nadie captura ese proyecto. Otro plugin no la suple con su propia captura.
- `--root` elige el enlace del proyecto, `.kairos/project.json`. Por defecto se usa el directorio actual.
- `--project`: si no coincide con el enlace, devuelve `resource_mismatch` y no envía nada.
- `--expect-resource <url>` (desde la 1.10.0): la llamada solo se envía a esa instancia de Kairos. Va junto con `--project` cuando también importa el proyecto, porque dos instancias pueden tener el mismo `project_id`.
  - Se compara con el `resource` del enlace, entero y con su ruta, el mismo que devuelve `status`. Antes se normaliza el valor: esquema y host en minúsculas, sin puerto por defecto, barra final, query ni fragmento.
  - Si no coinciden, o el proyecto no tiene enlace, `resource_mismatch`, antes de mirar la sesión y antes de cualquier petición: una instancia equivocada es un 4 también sin sesión. El mensaje no nombra ninguna dirección.
  - Un valor vacío, que no es una URL http(s) o que lleva usuario o contraseña, es `usage` (64). Nunca se toma como si faltara la opción.
  - El enlace se lee una vez en cada llamada: la instancia que se compara es la que recibe la petición.
  - **Cómo saber si está:** por el `version` de `version --json`, 1.10.0 o posterior. Una versión anterior responde `usage` (64) y no envía nada, pero ese código tiene otras causas, así que no sirve para detectarla.
- `--timeout-ms` es el plazo total de la llamada, que impone el consumidor.
- En `call`, un resultado con `isError: true` sale con exit 0: lo ha devuelto la herramienta, no es un fallo del transporte.
- `token` es un comando avanzado. custom-agents no lo usa: hace todo con `status` y `call`, así que el token no entra en su proceso.

## Errores

Cualquier fallo escribe en stdout un único objeto que cumple [error.schema.json](error.schema.json) y sale con el código fijo de [exit-codes.json](exit-codes.json):

| Exit | `code` | Cuándo | Qué hace el consumidor |
|---:|---|---|---|
| 2 | `not_logged_in` | No hay sesión para ese `resource` | `kairos-mem login` |
| 3 | `expired` | La sesión ha caducado en local, o el servidor respondió 401 `invalid_token`: token caducado, revocado o usuario deshabilitado | `kairos-mem login` |
| 4 | `resource_mismatch` | El `resource`, el `--expect-resource` o el `--project` no coinciden; no se ha enviado nada | Corregir la configuración |
| 5 | `transient` | Fallo de red antes de enviar, un 5xx en una lectura, o un 429 o 503 (con `retry_after` si viene) | Reintentar |
| 6 | `insufficient_scope` | El token no tiene el nivel necesario | `kairos-mem login --scope write` |
| 7 | `rejected` | Rechazo definitivo del servidor (403, 404, 409, 422…), con `server_code` y `http_status`. Un 403 o un 404 en un proyecto quieren decir que el token ya no llega a él (§10 del contrato OAuth de Kairos) | Dead-letter, sin reintento |
| 8 | `uncertain` | Una escritura se cortó después de enviar el cuerpo | Conciliar con `event_status`; nunca descartar |
| 64 | `usage` | Argumentos o stdin inválidos | Corregir la llamada |

Los diagnósticos van por stderr. **Ningún campo, mensaje ni log contiene el token**; solo lo muestra `token`, y únicamente en su stdout.

## Evolución

Dentro de la versión 1 solo hay cambios aditivos: campos opcionales nuevos en la salida, opciones nuevas y códigos de error nuevos con un exit nuevo. Los consumidores deben ignorar los campos que no conozcan. Quitar o cambiar un campo, una opción o un código de salida obliga a pasar a `contract: "2"` y a crear la carpeta `v2/`.

## Ejemplos

[examples/](examples/) contiene un fichero por caso, con `command`, `stdin` (cuando lo hay), `exit` y `stdout`. Sirven como fuente para los dobles de prueba de los consumidores. `tests/contract-cli.test.mjs` comprueba que cada ejemplo cumple su esquema y que su exit coincide con `exit-codes.json`.

Para vendorizarlo, copia esta carpeta y anota el commit de `daycry/kairos-mem` y el sha256 de cada fichero.
