---
name: kairos-setup
description: Conecta un proyecto con Kairos usando kairos-mem: login, enlace del proyecto y diagnóstico. Úsala cuando el usuario diga "conecta Kairos", "configura la memoria", "kairos-mem login", "¿por qué no se guarda la memoria?", o cuando una herramienta de Kairos falle por sesión caducada o proyecto sin enlazar.
---

# Conectar un proyecto con Kairos

Si `kairos-mem` no está en el PATH (el plugin no lo pone), usa `node "<bin>"` en su lugar, con el `bin` que indica `~/.kairos/install.json`.

1. **Estado.** Ejecuta `kairos-mem status --json`. Te dice si hay sesión (`logged_in`), qué proyecto está enlazado (`project_id`) y si `kairos-mem` captura sus sesiones (`capture`). No muestra el token.
2. **Login.** Si `logged_in` es `false`, pide al usuario que ejecute `kairos-mem login --url <url de Kairos>` en su terminal. Se abre el navegador y el usuario elige qué proyectos comparte. Tú no haces el login, no ves el código ni el token, y no copias tokens a ningún fichero. Si responde `does not offer the login of kairos-mem`, el servidor no lo admite (hace falta Kairos 0.7.0 o posterior, con `MEMORY_PUBLIC_URL`): no lo repitas y dile al usuario que la memoria sigue funcionando en su equipo.
3. **Enlace.** Si `project_id` es `null`, `kairos-mem setup --url <url de Kairos> --project <id>` muestra lo que escribiría en `.kairos/project.json`, y con `--yes` lo escribe. Ese fichero no tiene secretos y se puede versionar. Muéstrale al usuario la vista previa antes de usar `--yes`.
4. **Diagnóstico.** `kairos-mem doctor --online` comprueba el token, el acceso al proyecto y la cola de captura.

Errores habituales de `kairos-mem` (exit code):

| Exit | Qué pasa | Qué hacer |
|---:|---|---|
| 2 | No hay sesión | `kairos-mem login` |
| 3 | La sesión caducó | `kairos-mem login` |
| 4 | El proyecto o la instancia no coinciden con el enlace | Revisa `.kairos/project.json` |
| 6 | El token es de solo lectura | `kairos-mem login --scope write` |
| 7 en `login` | El servidor no ofrece ese inicio de sesión, la dirección está mal o el usuario no lo aprobó | Lee el mensaje; si no lo ofrece, sigue con la memoria local |
| 7 | El servidor rechaza la operación; con 403 o 404, el token ya no llega al proyecto | El usuario tiene que volver a compartir el proyecto en el consentimiento |

Sin navegador en esta máquina (SSH, contenedor), `kairos-mem login --device` muestra un código para aprobarlo desde otro dispositivo. `kairos-mem logout` revoca el token en Kairos y lo borra del equipo.

Sin el plugin instalado, `kairos-mem setup --client claude|codex|opencode|cursor|all --yes` registra la captura y, si el proyecto está enlazado, el MCP de Kairos en cada cliente; en Claude Code indica el comando `claude mcp add` que el usuario debe ejecutar. En Codex, con el plugin o con `setup`, el usuario tiene que aprobar los hooks de `kairos-mem` (`/hooks`): hasta entonces no se captura nada.
