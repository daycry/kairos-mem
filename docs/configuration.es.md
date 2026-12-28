[English](configuration.md)

# Configuración

kairos-mem funciona sin configurar nada. Dos ficheros opcionales cambian su comportamiento, y ninguno lleva secretos.

| Fichero | Alcance | Quién lo escribe |
|---|---|---|
| `.kairos/project.json`, en la raíz del repositorio | Un proyecto. Puedes versionarlo, y entonces vale para todo el equipo | `kairos-mem setup`, o tú |
| `~/.kairos/config.json` | Todos los proyectos de tu usuario | Tú. Ningún comando lo escribe |

`~` es tu carpeta personal; en Windows, `%USERPROFILE%`.

## Precedencia

Para cada clave: el fichero del proyecto gana al de tu usuario, y el de tu usuario gana al valor por defecto. Un valor que no está en las tablas siguientes se ignora, y decide la fuente siguiente, salvo en `capture`.

**Ante la duda, la captura queda apagada.** Si el primer fichero que tiene `capture` le da un valor que no está en la tabla, no se captura nada, la sesión siguiente se lo dice al agente y `doctor` indica dónde mirar. Lo mismo pasa si un fichero que hay que leer no es un JSON válido o tiene más de 65.536 caracteres. `false` cuenta como `off`, y `Off` y `off` son lo mismo. Comprueba el resultado con `kairos-mem doctor`, cuya segunda línea muestra los valores en vigor.

## Claves para los dos ficheros

| Clave | Tipo | Valores o rango | Por defecto | Qué hace |
|---|---|---|---|---|
| `capture` | texto | `off`, `summary`, `full` | `summary` en un repositorio git o en una carpeta con `.kairos/project.json`; siempre `off` fuera de ahí | Captura las sesiones. `full` hace hoy lo mismo que `summary` |
| `context` | texto | `off`, `auto` | `auto` | Da contexto al agente al empezar una sesión |
| `journal.turns` | booleano | `true`, `false` | `true` | Con `false` no se leen los mensajes: una sesión guarda solo sus datos y los ficheros cambiados, y no se aplica el filtro de sesiones vacías |
| `journal.result` | booleano | `true`, `false` | `true` | Guarda el comienzo de la última respuesta del agente como [resultado de la sesión](how-it-works.es.md#el-resultado-de-una-sesión). Con `journal.turns: false` tampoco se guarda |
| `journal.ai_summary` | texto | `false`, `"haiku"`, `"sonnet"` | `false` | Pide un resumen a ese modelo de Claude. Solo lo enciende tu fichero de usuario; un proyecto solo puede apagarlo, con `false` o con cualquier otro valor que no sea un modelo. Consulta [Resumen con IA](#resumen-con-ia) |
| `journal.orphan_window_min` | entero | 1 a 525600 minutos | `1440` | Tiempo sin actividad tras el que se recupera una sesión que nunca se cerró |
| `journal.inactivity_window_min` | entero | 1 a 525600 minutos | `30` | Lo mismo, cuando kairos-mem puede ver que la transcripción del cliente tampoco tiene actividad |
| `journal.replay.budget_ms` | entero | 0 a 5000 ms | `300`; en OpenCode, `1000` | Tiempo para procesar cierres pendientes al empezar una sesión |
| `journal.replay.max` | entero | 0 a 50 | `3` | Cierres pendientes que se procesan al empezar una sesión |

- Un entero fuera de su rango pasa al límite más cercano. Algo que no es un entero se ignora.
- Cada clave de `journal` se toma por separado del proyecto o de tu fichero de usuario, salvo `ai_summary`. `journal.replay` se toma entera: si el proyecto la tiene, la tuya no se lee.
- Con `0` en `budget_ms` o en `max`, el inicio de una sesión no procesa nada. Tienes que ejecutar `kairos-mem memory journal replay`.

## El idioma

Los mensajes, el contexto para el agente y el texto de cada entrada nueva están en inglés o en español. Decide lo primero que esté puesto de esta lista:

1. La variable `KAIROS_MEM_LANG`, con `en` o `es`.
2. `language` en `~/.kairos/config.json`, con `en` o `es`. Por ejemplo, `{ "language": "en" }`.
3. El idioma del sistema: español si es español, e inglés si es cualquier otro.

Es tuyo y no del proyecto: `language` en `.kairos/project.json` se ignora. Las entradas que ya existen se quedan como se escribieron. Lo que escribís tú y el agente nunca se traduce. Los errores de la CLI y las claves del JSON son siempre los mismos.

## Claves solo para `.kairos/project.json`

| Clave | Tipo | Valor | Qué hace |
|---|---|---|---|
| `schema` | número | `1`, obligatoria | Versión del formato |
| `url` | texto | Dirección `http` o `https`, sin usuario ni contraseña | El servidor de Kairos |
| `project_id` | texto | De 1 a 64 caracteres: letras minúsculas, dígitos, `-` y `_`; el primero, una letra o un dígito | El proyecto en Kairos |

`url` y `project_id` van juntas. Sin las dos, el proyecto usa solo la memoria local.

Ejemplo con todo:

```json
{
  "schema": 1,
  "url": "https://kairos.example.com",
  "project_id": "my-project",
  "capture": "summary",
  "context": "auto",
  "journal": {
    "inactivity_window_min": 60,
    "replay": { "budget_ms": 1000, "max": 5 }
  }
}
```

**No olvides `"schema": 1`.** Sin ella, o con un JSON inválido, el fichero está roto: kairos-mem no captura nada en ese proyecto, para no mezclar memorias. La sesión siguiente se lo dice al agente, y `kairos-mem doctor` da el detalle.

Un `~/.kairos/config.json` roto apaga la captura en todos los proyectos que no fijan `capture` en su propio fichero.

## Qué carpeta es el proyecto

kairos-mem sube desde la carpeta actual hasta la primera que tiene `.git`. Ese es el proyecto, y ahí busca `.kairos/project.json`. Si no hay repositorio git, solo cuenta la carpeta actual: no se usa un `.kairos/project.json` de una carpeta superior.

Sin enlace, la memoria pertenece a la **ruta** del repositorio. Cada clon y cada worktree de git tiene la suya. Con enlace, todas las copias del proyecto en ese equipo comparten la memoria.

## Apagarlo

### La captura, en un proyecto

```sh
kairos-mem setup --capture off --yes
```

Escribe `"capture": "off"` en `.kairos/project.json`. Con la captura apagada:

- no se captura nada nuevo, y los registros de sesión sin procesar se **borran**;
- el agente tampoco recibe contexto al empezar;
- la memoria que ya tenías se queda, y puedes seguir buscando en ella y guardar a mano;
- la sincronización no sube sesiones. Las demás entradas sí suben.

### La captura, en todos los proyectos

Escribe esto en `~/.kairos/config.json`:

```json
{ "capture": "off" }
```

Un proyecto cuyo propio fichero dice `"capture": "summary"` o `"full"` sigue capturando.

### Solo el contexto

```sh
kairos-mem setup --context off --yes
```

O `{ "context": "off" }` en `~/.kairos/config.json`. Sigue capturando, pero no da memoria al agente. Todavía puede aparecer un aviso corto si la cola tiene un problema.

### Un mensaje

Escribe `<private>` en él. Consulta [Privacidad](privacy.es.md#la-etiqueta-private).

### La sincronización automática

Pon `KAIROS_MEM_NO_AUTOSYNC=1` en el entorno del cliente. Los hooks dejan de lanzar la sincronización; `kairos-mem sync` sigue funcionando.

### El plugin entero

```sh
claude plugin disable kairos-mem@kairos-mem
```

En Codex, quítalo con `codex plugin remove kairos-mem@kairos-mem`.

## Variables de entorno

### Para configurar kairos-mem

| Variable | Qué hace |
|---|---|
| `KAIROS_MEM_TOKEN` | Credencial para CI. Nunca se guarda. Va junto con la siguiente |
| `KAIROS_MEM_RESOURCE` | Dirección del servidor de Kairos al que pertenece la credencial |
| `KAIROS_MEM_NO_AUTOSYNC` | Con el valor `1`, los hooks no lanzan la sincronización |
| `KAIROS_MEM_LANG` | [El idioma](#el-idioma) de los mensajes: `en` o `es` |
| `KAIROS_MEM_BIN` | Ruta de la CLI que deben usar otros plugins, antes que el `PATH` e `install.json` |
| `ANTHROPIC_API_KEY` | No es de kairos-mem: si está puesta, `claude` la usa para el [resumen con IA](#resumen-con-ia) y el gasto va a esa clave |

### Para mover carpetas

| Variable | Qué mueve | Sin ella |
|---|---|---|
| `LOCALAPPDATA` | Carpeta de estado en Windows | `%USERPROFILE%\AppData\Local` |
| `XDG_STATE_HOME` | Carpeta de estado en Linux y macOS | `~/.local/state` |
| `XDG_CONFIG_HOME` | Configuración de OpenCode que edita `setup` | `~/.config` |
| `CODEX_HOME` | Carpeta de Codex: `setup` la edita, y ahí se comprueban las transcripciones | `~/.codex` |
| `CLAUDE_CONFIG_DIR` | Carpeta de Claude Code: lo mismo | `~/.claude` |

`~/.kairos` no tiene variable propia. Sigue a la carpeta personal del sistema: `HOME` en Linux y macOS, `USERPROFILE` en Windows.

### Las que pone el cliente o el sistema

No necesitas tocarlas.

| Variable | Para qué se lee |
|---|---|
| `CURSOR_PROJECT_DIR` | Carpeta del proyecto en los hooks de Cursor |
| `CLAUDE_PROJECT_DIR` | Carpeta del proyecto en los hooks. Sin ella, la que envía el cliente en el evento |
| `CLAUDE_PLUGIN_ROOT`, `PLUGIN_ROOT`, `CURSOR_PLUGIN_ROOT` | Para anotar en `install.json` que está instalado como plugin |
| `PATH`, `PATHEXT` | Para encontrar `kairos-mem`, `claude` y, desde OpenCode, `node` |
| `SystemRoot` | Para ejecutar `whoami` e `icacls` en Windows, que protegen el token |
| `OneDrive…` | `doctor` avisa si los datos privados están dentro de OneDrive |

### Internas

| Variable | Uso |
|---|---|
| `KAIROS_MEM_JOURNAL_IA` | kairos-mem la pone a `0` en el proceso `claude` del resumen con IA, para que sus hooks no hagan nada ahí |
| `KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS`, `NODE_TEST_CONTEXT` | Solo para las pruebas |

## Resumen con IA

Está apagado por defecto, y solo funciona con sesiones de **Claude Code**. Para encenderlo en todos tus proyectos, escribe esto en `~/.kairos/config.json`:

```json
{ "journal": { "ai_summary": "haiku" } }
```

`"sonnet"` usa el modelo Sonnet de tu versión de Claude Code, que cuesta más. Para dejar fuera un proyecto, escribe `"ai_summary": false` en el `journal` de su `.kairos/project.json`. Un proyecto no puede encenderlo: un repositorio que clonas no debe gastar tu cuota.

**Qué hace.** Cuando una sesión se ha cerrado, el proceso que los hooks lanzan en segundo plano pregunta a `claude` qué se hizo, qué se decidió y qué queda. La respuesta sustituye al resumen, las decisiones y los pendientes de su entrada. Si la sesión sigue después, el resumen siguiente parte del anterior. La sesión siguiente lo ve marcado como escrito por la IA y sin comprobar.

**Qué envía a Anthropic.** Tus mensajes y las respuestas finales del agente en esa sesión, sin los secretos que conoce el filtro, más las decisiones, los pendientes y los commits de la entrada. De cada texto, 4.000 caracteres como mucho, y de una sesión, 40.000: el principio y, sobre todo, el final. Con una suscripción, Claude Code añade el correo de tu cuenta; kairos-mem lo quita del resumen, igual que tu nombre de usuario del equipo, salvo que los diga la propia sesión. Hasta que se hace el resumen, esos textos [esperan en tu disco](privacy.es.md#los-textos-del-resumen-con-ia).

**Qué cuesta.** Una llamada por cada sesión cerrada, con la sesión iniciada de tu `claude`: cuenta para los límites de tu suscripción, o se factura si usas una clave de API. Estimamos 0,002 USD por sesión con Haiku y 0,04 USD con Sonnet a precios de la API; no es una medida. Una sesión corta inventada costó 0,001 USD con Haiku y 0,014 USD con Sonnet. `kairos-mem memory journal status` muestra lo que Claude Code dice que han costado los tuyos.

**Cómo se llama.** `claude -p --safe-mode`, sin herramientas, en una carpeta vacía y sin guardar la sesión: no ejecuta tus hooks, plugins ni servidores MCP, ni lee tu `CLAUDE.md`. Necesita un Claude Code que conozca `--safe-mode`; con uno más antiguo no hay resumen.

**Si falla**, la entrada conserva su resumen normal, y `kairos-mem doctor` dice por qué. Cada sesión tiene 3 intentos como mucho, también si el proceso se corta; después se borran sus textos. Las causas habituales:

| Causa | Qué hacer |
|---|---|
| No se encuentra `claude` | Instala Claude Code en el `PATH`. En Windows tiene que ser `claude.exe`, o el que instala npm. Los textos lo esperan 7 días, y esto no cuenta como intento |
| `claude` sale con un error | Actualízalo, y ejecuta `claude` en una terminal para comprobar que tienes la sesión iniciada |
| `KAIROS_MEM_NO_AUTOSYNC=1` | Los hooks no lanzan el proceso de fondo. Hazlo a mano |

Para hacer ahora los resúmenes que esperan, hasta 3 cada vez:

```sh
kairos-mem memory journal replay
```

Antes de la 1.9.0, `"ai_summary": true` enviaba solo las decisiones y los pendientes. Ese valor ya no enciende nada, y `doctor` te lo dice.
