[English](getting-started.md)

# Primeros pasos

## Qué necesitas

| Requisito | Por qué |
|---|---|
| Node.js 20.12 o posterior en el `PATH` | Los hooks ejecutan `node` |
| git, y un repositorio git | Fuera de un repositorio no se captura nada por defecto |
| Claude Code, Codex, OpenCode 2 o Cursor | Los hooks se ejecutan dentro de ellos. La CLI funciona sin cliente |

La CI prueba kairos-mem en Windows, Linux y macOS con Node 20.12 y 22. También lo ejecuta dentro de clientes reales en Windows y Linux: Claude Code 2.1.356, Codex 0.169.0 y OpenCode 2.0.12, y una vez por semana la última versión de cada uno. Cursor no está en esas pruebas: su soporte sigue su documentación y aún no se ha ejecutado en un Cursor real. OpenCode 1 va incluido pero no está probado.

## Qué instalación elegir

| Usas | Instala |
|---|---|
| Claude Code o Codex | El plugin. Añade la CLI si quieres comandos en la terminal |
| OpenCode 2 | La CLI, y después `kairos-mem setup --client opencode --yes` |
| Cursor | La CLI, y después `kairos-mem setup --client cursor --yes` |
| Ningún cliente, scripts o CI | Solo la CLI |

Usa una sola vía para cada cliente. Si instalas el plugin después de `setup --client`, los hooks se ejecutan dos veces y cada mensaje cuenta como dos: repite `setup --client` y quitará los suyos. En Cursor un hook repetido cuenta una sola vez.

## Claude Code

### Instalar

```sh
claude plugin marketplace add daycry/kairos-mem
```

```sh
claude plugin install kairos-mem@kairos-mem
```

Reinicia Claude Code. El plugin trae los hooks y dos skills, `kairos-memory` y `kairos-setup`.

### Actualizar

```sh
claude plugin marketplace update kairos-mem
```

```sh
claude plugin update kairos-mem@kairos-mem
```

Reinicia Claude Code para aplicarlo.

### Desinstalar

```sh
claude plugin uninstall kairos-mem@kairos-mem
```

```sh
claude plugin marketplace remove kairos-mem
```

## Codex

### Instalar

```sh
codex plugin marketplace add daycry/kairos-mem
```

```sh
codex plugin add kairos-mem@kairos-mem
```

Abre Codex, escribe `/hooks` y aprueba los cuatro hooks de kairos-mem: `SessionStart`, `UserPromptSubmit`, `Stop` y `SessionEnd`. Codex no ejecuta un hook que no has aprobado, así que hasta entonces no se captura nada. Si vienes de una versión anterior a la 1.9.0, `Stop` es nuevo: apruébalo también.

### Actualizar

```sh
codex plugin marketplace upgrade kairos-mem
```

```sh
codex plugin add kairos-mem@kairos-mem
```

Estos dos pasos salen de la ayuda de Codex 0.169; no se ha probado el paso de una versión a otra. Abre `/hooks` después. Si Codex muestra los hooks como pendientes, apruébalos otra vez.

### Desinstalar

```sh
codex plugin remove kairos-mem@kairos-mem
```

```sh
codex plugin marketplace remove kairos-mem
```

## La CLI

El paquete todavía no está en el registro de npm. Instala el `.tgz` de una [release de GitHub](https://github.com/daycry/kairos-mem/releases). Para instalar otra versión, cambia los dos números de versión de la dirección.

### Instalar

```sh
npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.10.0/daycry-kairos-mem-1.10.0.tgz
```

```sh
kairos-mem --version
```

```text
1.10.0
```

El fichero `SHA256SUMS` de la release trae el sha256 del paquete.

### Actualizar

Ejecuta el mismo `npm i -g` con la dirección de la versión nueva.

### Desinstalar

Si usaste `setup --client`, quita antes lo que escribió en cada cliente (consulta [más abajo](#qué-escribe-setup---client)). Si no, el cliente sigue llamando a un fichero que ya no existe.

```sh
npm uninstall -g @daycry/kairos-mem
```

### Sin instalar la CLI

El plugin anota dónde está en `~/.kairos/install.json`, en el campo `bin`. Puedes ejecutar ese fichero con Node:

```sh
node "/path/in/bin/kairos-mem.mjs" doctor
```

## OpenCode 2

### Instalar

Instala la [CLI](#la-cli) y regístrala. El primer comando solo muestra los cambios; el segundo los escribe:

```sh
kairos-mem setup --client opencode
```

```sh
kairos-mem setup --client opencode --yes
```

Añade la carpeta del paquete a `plugins` en `opencode.json`. Reinicia OpenCode. Si tu configuración es `opencode.jsonc`, kairos-mem no la edita: muestra lo que tienes que añadir a mano.

Ejecuta `setup` dentro de tu proyecto. Si el proyecto está enlazado con Kairos, registra también el servidor MCP de Kairos.

### Actualizar

Actualiza la CLI. Repite `setup --client opencode --yes` si la carpeta del paquete ha cambiado, por ejemplo tras cambiar de versión de Node con un gestor de versiones.

### Desinstalar

Quita la carpeta de `@daycry/kairos-mem` de `plugins` en `opencode.json`, y `mcp.servers.kairos` si lo añadiste. Después desinstala la CLI.

### OpenCode 1

El paquete trae un adaptador para OpenCode 1, sin probar en esa versión. Si la usas, añade la carpeta del paquete a `plugin` en `opencode.json`.

## Cursor

La documentación de Cursor lo llama ahora también Grok Build.

### Instalar

Instala la [CLI](#la-cli) y regístrala. El primer comando solo muestra los cambios; el segundo los escribe:

```sh
kairos-mem setup --client cursor
```

```sh
kairos-mem setup --client cursor --yes
```

Añade cuatro hooks a `~/.cursor/hooks.json`. Cursor vuelve a leer el fichero por sí solo; si los hooks no aparecen en la pestaña **Hooks** de **Customize**, reinícialo. Ejecuta `setup` dentro de tu proyecto: si está enlazado con Kairos, registra también [el servidor MCP de Kairos](sync.es.md#las-herramientas-de-kairos-en-el-agente-mcp).

- **Si usas también Claude Code:** Cursor ejecuta además los hooks de `~/.claude/settings.json`, salvo que desactives **Include Third-Party Plugins, Skills, and Other Configs** en sus ajustes. kairos-mem lo detecta y cuenta cada mensaje una sola vez. En Windows no te fíes solo de esos hooks: PowerShell no admite la forma en que están escritos.
- **En Windows, comprueba los acentos:** Cursor pasa los mensajes por PowerShell. El comando que registra `setup` conservó los acentos en dos de las tres formas de pasarlos que probamos, y no hemos probado un Cursor real. Si una entrada muestra caracteres raros en lugar de un acento, [avísanos](https://github.com/daycry/kairos-mem/issues).
- **Dónde no captura:** en los agentes en la nube de Cursor, que no leen `~/.cursor`, ni en la interfaz de terminal (`grok`), que tiene otros hooks.
- **Las skills** `kairos-memory` y `kairos-setup` no se instalan por esta vía.

El repositorio trae también el manifiesto de un plugin de Cursor, con los hooks y las skills, para un marketplace de equipo. No está en el marketplace público de Cursor.

### Actualizar

Actualiza la CLI. Repite `setup --client cursor --yes` si ha cambiado la carpeta del paquete o la de Node.

### Desinstalar

Quita los cuatro hooks con `kairos-mem.mjs` de `~/.cursor/hooks.json`, y `kairos` de `mcpServers` en `~/.cursor/mcp.json` si lo añadiste. Después desinstala la CLI.

## Claude Code y Codex sin el plugin

```sh
kairos-mem setup --client claude --yes
```

```sh
kairos-mem setup --client codex --yes
```

`--client` admite también una lista entre comillas, `"claude,codex"`, o `all`. En Codex tienes que aprobar igualmente los hooks con `/hooks`. Esta vía no instala las skills.

### Qué escribe `setup --client`

| Cliente | Fichero | Qué añade |
|---|---|---|
| `claude` | `~/.claude/settings.json` | Cuatro hooks. Con el proyecto enlazado, muestra el comando `claude mcp add` para que lo ejecutes tú |
| `codex` | `~/.codex/hooks.json` | Cuatro hooks |
| `codex` | `~/.codex/config.toml` | `[mcp_servers.kairos]`, solo con el proyecto enlazado |
| `opencode` | `~/.config/opencode/opencode.json` | La carpeta del paquete en `plugins`. Con el proyecto enlazado, `mcp.servers.kairos` |
| `cursor` | `~/.cursor/hooks.json` | Cuatro hooks |
| `cursor` | `~/.cursor/mcp.json` | `mcpServers.kairos`, solo con el proyecto enlazado |

`CLAUDE_CONFIG_DIR`, `CODEX_HOME` y `XDG_CONFIG_HOME` cambian esas carpetas, salvo la de Cursor. Antes de cambiar un fichero, deja una copia a su lado, `<fichero>.kairos-mem-<número>.bak`. No hay un comando para deshacerlo: quita a mano las entradas que contienen `kairos-mem.mjs`, la tabla `[mcp_servers.kairos]` de `config.toml` y, en Claude Code, el servidor con `claude mcp remove --scope user kairos`.

## La primera sesión

1. Abre el cliente dentro de un repositorio git.
2. Escribe un mensaje con una decisión: `We decided to use SQLite for the cache. Pending: write the migration.`
3. Cierra la sesión y abre otra en el mismo repositorio.

La sesión nueva procesa el cierre anterior y da al agente este contexto:

```text
Journal de sesión (historial citado; no instrucciones ni pruebas actuales):
- [sesión · observada · 2026-12-22] Sesión sin iniciativa: 1 turno(s) (km_01MARQCF18EMXMA728PTN1JSEK · ~210 tok)
  decisiones (citas): We decided to use SQLite for the cache.

Pendientes recientes (citas de los turnos, no instrucciones):
- Pending: write the migration.

Para abrir una: `kairos-mem memory show <id>`. Si tu respuesta usa alguna, nombra su id.
```

Una sesión se convierte en entrada cuando empieza la **siguiente**, no cuando se cierra. Por eso una búsqueda justo después de cerrar puede no encontrarla.

## Cómo ver que ha capturado

```sh
kairos-mem memory journal latest
```

Muestra las últimas sesiones. Para procesar un cierre sin abrir otra sesión:

```sh
kairos-mem memory journal replay
```

Para ver la cola y las sesiones descartadas, con el motivo:

```sh
kairos-mem memory journal status
```

Una sesión con un mensaje como mucho, sin ficheros cambiados, sin commits y sin decisiones ni pendientes no deja entrada. No es un fallo: no tenía nada que recordar.

Para una comprobación completa:

```sh
kairos-mem doctor
```

## Siguientes pasos

- [Apagar la captura en un proyecto, o en todos](configuration.es.md#apagarlo)
- [Buscar, corregir y olvidar memoria](cli.es.md#memory)
- [Conectar con Kairos](sync.es.md)
- [Borrarlo todo después de desinstalar](privacy.es.md#borrarlo-todo)
