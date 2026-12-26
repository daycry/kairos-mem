[English](upgrade-from-0.4.md)

# Actualizar desde el cliente de Kairos 0.4.x a `kairos-mem` 1.0

`kairos-mem` 1.0 sustituye al paquete `@daycry/kairos` 0.4.x. No es compatible con él: no usa claves `mp_` ni el puente stdio, y no copia ningún runtime dentro de cada proyecto. El corte es limpio, sin convivencia.

> **Si necesitas la memoria en Kairos, el servidor tiene que estar antes en la 0.7.0 o posterior.** El inicio de sesión del paso 5 la necesita. Con una versión anterior, `kairos-mem` guarda la memoria solo en tu equipo, salvo que le des una clave de API en `KAIROS_MEM_TOKEN`. Sigue con el 0.4.x y su clave hasta que actualicen tu servidor. Para saber si tiene ese inicio de sesión, instala `kairos-mem` (paso 3) y ejecuta `kairos-mem login --url <url de Kairos>`: no toca el 0.4.x. Mira [Sincronizar con Kairos](sync.es.md).

## Qué cambia

| 0.4.x | 1.0 |
|---|---|
| `kairos install` en cada proyecto: copia el runtime en `.kairos/runtime/`, escribe `.kairos/installation.json` y una clave `mp_` en fichero | Plugin (Claude Code, Codex u OpenCode) o el paquete `.tgz` de la release. El proyecto solo lleva `.kairos/project.json`, sin secretos |
| La clave `mp_` en un fichero (`--key-file`) | `kairos-mem login`: OAuth con Google, sin claves que copiar. El token vive fuera del proyecto, en `~/.kairos/tokens/` |
| El MCP por un puente stdio local con la clave | El MCP remoto de Kairos (`<url>/mcp/`), con el OAuth propio de cada cliente |
| La captura va directa al servidor | Memoria **local primero**: se guarda, se busca y se inyecta sin cuenta. Con sesión, `kairos-mem sync` la sube, y los hooks la lanzan solos |
| Herramientas `code_*` (tree-sitter) | Fuera de la 1.0 |

## Pasos

1. **Vacía la cola del 0.4 en cada proyecto.** Hazlo antes de cambiar ningún fichero: tras el paso 2, el 0.4.x ya no te deja mirar, enviar ni retirar (`managed_hook_changed`). Ejecuta estos comandos en el proyecto, con tu versión en la ruta. Si responden `automation_not_enabled`, el proyecto no captura y puedes ir al paso 2. Si apagaste la captura cuando aún quedaba algo por enviar, vuelve a activarla antes.

   ```sh
   node .kairos/runtime/<versión>/bin/kairos.mjs sync --root .
   ```

   ```sh
   node .kairos/runtime/<versión>/bin/kairos.mjs status --root .
   ```

   Si `sync` responde `dispatcher_start_timeout`, o `status` responde `dispatcher_not_running`, ejecuta `sync` otra vez.

   Repite `status` hasta que `pending`, `admission_pending`, `unknown` **y `failed`**, dentro de `phases`, estén a 0, y también el `admission_pending` que está fuera de `phases`: esas capturas solo están en la memoria de un proceso, y se pierden si apagas el equipo. Una captura que agotó sus cinco intentos se queda en `failed`, y `sync` no la reintenta. `attention` muestra hasta 20 de ellas con su `event_id`. Con cada una, vuelve a enviarla o retírala:

   ```sh
   node .kairos/runtime/<versión>/bin/kairos.mjs queue-retry --event-id <id> --root . --yes
   ```

   ```sh
   node .kairos/runtime/<versión>/bin/kairos.mjs queue-retire --event-id <id> --root . --yes
   ```

   `queue-retire` pierde esa captura si nunca llegó al servidor. Es la única salida para una con `capture_source_corrupt`. Una con `capture_processing_failed` ya está en el servidor: si vuelve a `failed`, retírala.
2. **Desconecta el 0.4 de cada proyecto.** Haz los pasos 1 y 2 en **todos** tus proyectos antes de seguir. El plugin del paso 3 captura en todos, así que en uno que siga en el 0.4 cada sesión llegaría dos veces a Kairos. Y Codex no arranca en un proyecto que aún tiene la entrada antigua cuando la nueva del paso 6 está en `~/.codex/config.toml` (`url is not supported for stdio`). Guarda una copia de los ficheros que vas a editar. Después quita del `.mcp.json`, del `.codex/config.toml` o del `opencode.json` del proyecto la entrada `kairos` del puente stdio, y los hooks de Kairos de `.claude/settings.json`, `.codex/hooks.json` o `.opencode/plugins/`. No borres todavía el fichero de clave ni `.kairos/runtime/`: sin ellos y sin las copias no puedes volver atrás. Si vuelves atrás después del paso 6, quita también `[mcp_servers.kairos]` de `~/.codex/config.toml`.
3. **Instala `kairos-mem`.** Los pasos siguientes usan el comando `kairos-mem`, y los plugins no lo ponen en el `PATH`: instala siempre el paquete, también con plugin (todavía no está en el registro de npm).

   ```sh
   npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.10.0/daycry-kairos-mem-1.10.0.tgz
   ```

   Y el plugin de tu cliente. En Claude Code: `claude plugin marketplace add daycry/kairos-mem` y después `claude plugin install kairos-mem@kairos-mem`. En Codex: `codex plugin marketplace add daycry/kairos-mem` y `codex plugin add kairos-mem@kairos-mem`.
4. **Enlaza el proyecto:** `kairos-mem setup --url <url de Kairos> --project <id> --yes`. Si ya tenías memoria local en ese repositorio, pasa a la partición del proyecto.
5. **Inicia sesión:** `kairos-mem login`, o `kairos-mem login --device` sin navegador. En el consentimiento, marca **todos** los proyectos que vayas a pasar a este Kairos: hay una sesión por servidor, y un inicio de sesión nuevo sustituye al anterior. En los demás proyectos repite el paso 4, no este.
6. **Registra el MCP nuevo, también con plugin.** En el paso 2 quitaste la entrada `kairos` antigua, y el plugin no añade la nueva: sin este paso la memoria funciona, pero el agente no tiene las herramientas de Kairos. Dentro del proyecto, con tus clientes separados por comas y entre comillas, que PowerShell necesita (`claude`, `codex`, `opencode`, `cursor`):

   ```sh
   kairos-mem setup --client "claude,codex" --yes
   ```

   Después haz lo que diga `next_steps`: en Claude Code, ejecuta el comando `claude mcp add` que muestra; en todos los clientes, inicia sesión. Donde el plugin está activo, `setup` no añade sus hooks; sin plugin, también los registra. En Codex, con o sin plugin, aprueba los hooks de `kairos-mem` (`/hooks`).
7. **Comprueba:** `kairos-mem doctor --online`. Una línea con `info:` dice en qué clientes no ve el MCP. No puede saber si el cliente inició sesión: míralo con `/mcp` en Claude Code o `codex mcp list` en Codex.
8. **Borra lo que queda del 0.4 en el proyecto**, cuando la comprobación diga que el inicio de sesión funciona: `.kairos/runtime/`, `.kairos/installation.json`, `.kairos/backups/`, `.kairos/.gitignore` (oculta `.kairos/project.json` a Git) y el fichero de clave, si no lo usa otro proyecto que siga en el 0.4. Después, con la misma condición, revoca la clave `mp_` en el portal de Kairos (**Proyecto → Claves**; hasta Kairos 0.7.0, **Configuración → Tokens y claves**), salvo que la uses en `KAIROS_MEM_TOKEN` o en otro sitio. Kairos no vuelve a mostrar una clave.
9. **Borra la cola antigua**, cuando hayas terminado con **todos** tus proyectos: comparten la carpeta. Puede guardar el texto de capturas que no llegaron a enviarse. Es `%LOCALAPPDATA%\Kairos\memory` en Windows y `~/.local/state/Kairos/memory` en Linux y macOS, o la que diste en `--state-dir`. Antes cierra los agentes y espera 15 minutos: el proceso que envía la cola termina solo. No la confundas con `kairos-mem`, en el mismo sitio, que es la memoria nueva.

## Si usas custom-agents

custom-agents 5.0.0 ya no lleva journal propio y usa `kairos-mem` como proveedor de memoria. Importa una sola vez su journal (`docs/knowledge/journal/`) con `kairos-mem memory journal import`, y revisa con `kairos-mem memory journal depurar --legacy` las entradas antiguas que parezcan basura. Solo se borran si las confirmas con el código que da ese mismo listado. Hasta que actualices a custom-agents 5.0.0, pon `"sesion": {"journal": false, "captura": false}` en `.claude/dev.json`, para que no capturen los dos (`kairos-mem memory status` avisa si pasa).
