[English](upgrade-from-0.4.md)

# Actualizar desde el cliente de Kairos 0.4.x a `kairos-mem` 1.0

`kairos-mem` 1.0 sustituye al paquete `@daycry/kairos` 0.4.x. No es compatible con él: no usa claves `mp_` ni el puente stdio, y no copia ningún runtime dentro de cada proyecto. El corte es limpio, sin convivencia.

> **Si necesitas la memoria en Kairos, el servidor tiene que estar antes en la 0.7.0 o posterior.** El inicio de sesión del paso 4 la necesita. Con una versión anterior, `kairos-mem` guarda la memoria solo en tu equipo, salvo que le des una clave de API en `KAIROS_MEM_TOKEN`. Sigue con el 0.4.x y su clave hasta que actualicen tu servidor. Para saber si tiene ese inicio de sesión, instala `kairos-mem` (paso 2) y ejecuta `kairos-mem login --url <url de Kairos>`: no toca el 0.4.x. Mira [Sincronizar con Kairos](sync.es.md).

## Qué cambia

| 0.4.x | 1.0 |
|---|---|
| `kairos install` en cada proyecto: copia el runtime en `.kairos/runtime/`, escribe `.kairos/installation.json` y una clave `mp_` en fichero | Plugin (Claude Code, Codex u OpenCode) o el paquete `.tgz` de la release. El proyecto solo lleva `.kairos/project.json`, sin secretos |
| La clave `mp_` en un fichero (`--key-file`) | `kairos-mem login`: OAuth con Google, sin claves que copiar. El token vive fuera del proyecto, en `~/.kairos/tokens/` |
| El MCP por un puente stdio local con la clave | El MCP remoto de Kairos (`<url>/mcp/`), con el OAuth propio de cada cliente |
| La captura va directa al servidor | Memoria **local primero**: se guarda, se busca y se inyecta sin cuenta. Con sesión, `kairos-mem sync` la sube, y los hooks la lanzan solos |
| Herramientas `code_*` (tree-sitter) | Fuera de la 1.0 |

## Pasos

1. **Desconecta el 0.4 de cada proyecto.** Primero envía lo que le quede por enviar: `node .kairos/runtime/<versión>/bin/kairos.mjs sync --root .`, y repite el mismo comando con `status` en lugar de `sync` hasta que `pending`, `admission_pending` y `unknown`, dentro de `phases`, estén a 0: tras el cambio siguiente, el 0.4.x ya no te deja mirar ni enviar. Si responde `automation_not_enabled`, no hay nada que enviar. Después guarda una copia de los ficheros que vas a editar y quita del `.mcp.json`, del `.codex/config.toml` o del `opencode.json` del proyecto la entrada `kairos` del puente stdio, y los hooks de Kairos de `.claude/settings.json`, `.codex/hooks.json` o `.opencode/plugins/`. No borres todavía el fichero de clave ni `.kairos/runtime/`: sin ellos y sin las copias no puedes volver atrás.
2. **Instala `kairos-mem`.** En Claude Code: `claude plugin marketplace add daycry/kairos-mem` y después `claude plugin install kairos-mem@kairos-mem`. En Codex: `codex plugin marketplace add daycry/kairos-mem` y `codex plugin add kairos-mem@kairos-mem`. Sin plugin, `npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.6.0/daycry-kairos-mem-1.6.0.tgz` (el paquete todavía no está en el registro de npm).
3. **Enlaza el proyecto:** `kairos-mem setup --url <url de Kairos> --project <id> --yes`. Si ya tenías memoria local en ese repositorio, pasa a la partición del proyecto.
4. **Inicia sesión:** `kairos-mem login`, o `kairos-mem login --device` sin navegador. En el consentimiento, marca el proyecto que te indica.
5. **Sin plugin**, registra el MCP y los hooks en cada cliente: `kairos-mem setup --client all --yes`, y ejecuta el comando de login de cada cliente que se muestra. En Codex, con o sin plugin, aprueba además los hooks de `kairos-mem` (`/hooks`).
6. **Comprueba:** `kairos-mem doctor --online`.
7. **Borra lo que queda del 0.4**, cuando la comprobación diga que el inicio de sesión funciona: `.kairos/runtime/`, `.kairos/installation.json`, `.kairos/backups/`, `.kairos/.gitignore` (oculta `.kairos/project.json` a Git) y el fichero de clave. Después revoca la clave `mp_` en el portal de Kairos (**Proyecto → Claves**; hasta Kairos 0.7.0, **Configuración → Tokens y claves**), salvo que la uses en `KAIROS_MEM_TOKEN` o en otro sitio. Kairos no vuelve a mostrar una clave.

## Si usas custom-agents

custom-agents 5.0.0 ya no lleva journal propio y usa `kairos-mem` como proveedor de memoria. Importa una sola vez su journal (`docs/knowledge/journal/`) con `kairos-mem memory journal import`, y revisa con `kairos-mem memory journal depurar --legacy` las entradas antiguas que parezcan basura. Solo se borran si las confirmas con el código que da ese mismo listado. Hasta que actualices a custom-agents 5.0.0, pon `"sesion": {"journal": false, "captura": false}` en `.claude/dev.json`, para que no capturen los dos (`kairos-mem memory status` avisa si pasa).
