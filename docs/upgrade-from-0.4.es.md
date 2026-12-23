[English](upgrade-from-0.4.md)

# Actualizar desde el cliente de Kairos 0.4.x a `kairos-mem` 1.0

`kairos-mem` 1.0 sustituye al paquete `@daycry/kairos` 0.4.x. No es compatible con él: no usa claves `mp_` ni el puente stdio, y no copia ningún runtime dentro de cada proyecto. El corte es limpio, sin convivencia.

> **No actualices todavía si necesitas la memoria en Kairos.** El inicio de sesión del paso 4 necesita un Kairos posterior a la 0.6.0, la última versión. Con la 0.6.0, `kairos-mem` guarda la memoria solo en tu equipo. Sigue con el 0.4.x y su clave hasta que tu servidor tenga ese inicio de sesión. Mira [Sincronizar con Kairos](sync.es.md).

## Qué cambia

| 0.4.x | 1.0 |
|---|---|
| `kairos install` en cada proyecto: copia el runtime en `.kairos/runtime/`, escribe `.kairos/installation.json` y una clave `mp_` en fichero | Plugin (Claude Code, Codex u OpenCode) o el paquete `.tgz` de la release. El proyecto solo lleva `.kairos/project.json`, sin secretos |
| La clave `mp_` en un fichero (`--key-file`) | `kairos-mem login`: OAuth con Google, sin claves que copiar. El token vive fuera del proyecto, en `~/.kairos/tokens/` |
| El MCP por un puente stdio local con la clave | El MCP remoto de Kairos (`<url>/mcp`), con el OAuth propio de cada cliente |
| La captura va directa al servidor | Memoria **local primero**: se guarda, se busca y se inyecta sin cuenta. Con sesión, `kairos-mem sync` la sube, y los hooks la lanzan solos |
| Herramientas `code_*` (tree-sitter) | Fuera de la 1.0 |

## Pasos

1. **Retira el 0.4 de cada proyecto.** Borra `.kairos/runtime/`, `.kairos/installation.json`, `.kairos/backups/` y el fichero de clave, y quita del `.mcp.json`, del `.codex/config.toml` o del `opencode.json` del proyecto la entrada `kairos` del puente stdio. No revoques todavía la clave `mp_`: hazlo al final.
2. **Instala `kairos-mem`.** En Claude Code: `claude plugin marketplace add daycry/kairos-mem` y después `claude plugin install kairos-mem@kairos-mem`. En Codex: `codex plugin marketplace add daycry/kairos-mem` y `codex plugin add kairos-mem@kairos-mem`. Sin plugin, `npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.4.1/daycry-kairos-mem-1.4.1.tgz` (el paquete todavía no está en el registro de npm).
3. **Enlaza el proyecto:** `kairos-mem setup --url <url de Kairos> --project <id> --yes`. Si ya tenías memoria local en ese repositorio, pasa a la partición del proyecto.
4. **Inicia sesión:** `kairos-mem login`, o `kairos-mem login --device` sin navegador. En el consentimiento, marca el proyecto que te indica.
5. **Sin plugin**, registra el MCP y los hooks en cada cliente: `kairos-mem setup --client all --yes`, y ejecuta el comando de login de cada cliente que se muestra. En Codex, con o sin plugin, aprueba además los hooks de `kairos-mem` (`/hooks`).
6. **Comprueba:** `kairos-mem doctor --online`.
7. **Revoca la clave `mp_`** en el portal de Kairos («Claves»), cuando la comprobación diga que el inicio de sesión funciona.

## Si usas custom-agents

custom-agents 5.0.0 ya no lleva journal propio y usa `kairos-mem` como proveedor de memoria. Importa una sola vez su journal (`docs/knowledge/journal/`) con `kairos-mem memory journal import`, y revisa con `kairos-mem memory journal depurar --legacy` las entradas antiguas que parezcan basura. Solo se borran si las confirmas con el código que da ese mismo listado. Hasta que actualices a custom-agents 5.0.0, pon `"sesion": {"journal": false, "captura": false}` en `.claude/dev.json`, para que no capturen los dos (`kairos-mem memory status` avisa si pasa).
