[English](cli.md)

# Referencia de la CLI

El comando `kairos-mem` viene con el paquete npm. Los plugins no lo ponen en el `PATH`: consulta [cómo instalarlo](getting-started.es.md#la-cli).

Las salidas de esta página vienen de ejecuciones reales, con las rutas acortadas y `https://kairos.example.com` como servidor. Los mensajes están aquí en español; [puedes elegir inglés](configuration.es.md#el-idioma). Las claves del JSON no cambian con el idioma.

## Reglas comunes

- **Opciones:** `--nombre valor` o `--nombre=valor`. El orden no importa. Una opción desconocida o repetida es un error.
- **`--root DIR`:** el proyecto. Por defecto, la carpeta actual. Desde una subcarpeta sube hasta la raíz del repositorio git.
- **Salida:** el resultado va a stdout y los mensajes a stderr. En la mayoría de los comandos el resultado es un objeto JSON en una línea.
- **Entrada:** algunos comandos leen un objeto JSON de stdin, de 256 KiB como mucho.

### Códigos de salida

| Exit | `code` | Significado | Qué hacer |
|---:|---|---|---|
| 0 | — | Hecho. En `call`, `sync` y `doctor`, mira también la salida | — |
| 2 | `not_logged_in` | No hay sesión con Kairos | `kairos-mem login` |
| 3 | `expired` | La sesión caducó o se revocó | `kairos-mem login` |
| 4 | `resource_mismatch` | El proyecto o el servidor no coinciden, o `--root` no es válido | Revisa `.kairos/project.json` |
| 5 | `transient` | Fallo de red, servidor ocupado o almacén bloqueado | Inténtalo otra vez |
| 6 | `insufficient_scope` | Al token le falta un permiso | `kairos-mem login --scope write` |
| 7 | `rejected` | Kairos lo rechazó de forma definitiva | Lee el mensaje; no lo repitas tal cual |
| 8 | `uncertain` | Una escritura se cortó después de enviarse | Compruébala con la herramienta `event_status` antes de repetirla |
| 64 | `usage` | Comando, opción o entrada incorrectos | Lee el mensaje |

Un error es siempre un objeto JSON en stdout:

```json
{"error":{"code":"usage","message":"doctor does not take --bad"}}
```

También puede llevar `http_status`, `server_code` y, en `transient`, `retry_after` en segundos.

### Todos los comandos

| Comando | Para qué |
|---|---|
| [`setup`](#setup) | Configurar un proyecto o registrar un cliente |
| [`doctor`](#doctor) | Diagnosticar |
| [`login`](#login), [`logout`](#logout) | Sesión con Kairos |
| [`sync`](#sync) | Sincronizar ahora |
| [`memory …`](#memory) | Buscar, ver, guardar, curar, revisar y olvidar |
| [`memory journal …`](#memory-journal) | Sesiones capturadas y su cola |
| [`version`](#version), [`status`](#status), [`call`](#call), [`token`](#token) | [Contrato](../contracts/cli/v1/README.es.md) para otros plugins |

`kairos-mem help` lista los comandos. `kairos-mem` sin argumentos escribe la misma lista en stderr y termina con el código de salida 64. El comando `hook` es interno: lo llaman los clientes.

## setup

Escribe `.kairos/project.json` y registra clientes. **Sin `--yes` solo muestra los cambios.**

| Opción | Valor | Qué hace |
|---|---|---|
| `--url` | dirección `http(s)` | Servidor de Kairos. Va junto con `--project` |
| `--project` | id | Proyecto en Kairos |
| `--capture` | `off`, `summary`, `full` | [Captura](configuration.es.md#claves-para-los-dos-ficheros) del proyecto |
| `--context` | `off`, `auto` | Contexto del proyecto |
| `--client` | `claude`, `codex`, `opencode`, `cursor`, una lista con comas, o `all` | Registra kairos-mem [en el cliente sin el plugin](getting-started.es.md#claude-code-y-codex-sin-el-plugin) |
| `--join` | — | Trae al proyecto enlazado [la memoria de antes del enlace](troubleshooting.es.md#pasar-la-memoria-local-a-un-proyecto-ya-enlazado) |
| `--replace` | — | Sustituye un servidor MCP existente llamado `kairos` que tiene otros ajustes |
| `--yes` | — | Aplica los cambios |
| `--root` | carpeta | Proyecto |
| `--json` | — | Se acepta; la salida siempre es JSON |

```sh
kairos-mem setup --capture off
```

```json
{"status":"preview","project":{"schema":1,"capture":"off"},"changes":[{"path":".kairos/project.json","action":"create"}]}
```

`status` es `preview`, `applied` o `unchanged`. Con `--client`, `clients` lista los ficheros y `next_steps`, lo que tienes que hacer tú.

## doctor

Diagnóstico de solo lectura. Siempre termina con el código de salida 0, salvo con una opción incorrecta.

| Opción | Qué hace |
|---|---|
| `--online` | Pregunta también al servidor de Kairos |
| `--json` | Da el informe completo en JSON. `status` es `ok` o `warnings` |
| `--root DIR` | Proyecto |

```sh
kairos-mem doctor
```

```text
kairos-mem 1.13.0 · todo en orden
proyecto: /home/ana/shop · captura summary · contexto auto · solo local
sesión: ninguna
memoria: 0 entrada(s)
```

[Solución de problemas](troubleshooting.es.md#avisos-de-doctor) explica todos los avisos.

Cuando alguna memoria se ha entregado al agente o se ha abierto, hay una línea con su uso (`usage` en el JSON):

```text
uso en 30 días: 40 entregada(s), 6 nombrada(s) en una respuesta (15 %), 3 abierta(s). Lo nombrado es un mínimo: una respuesta puede usar una memoria sin nombrarla
```

El porcentaje es lo nombrado entre lo entregado. Lo nombrado cuenta menos de lo que se usa: un agente puede usar una memoria y no nombrar su id, y en Claude Code el hook que lee la respuesta puede cortarse al cerrar el cliente. También cuenta las memorias que el agente encontró con una búsqueda, que no están en lo entregado. El porcentaje de Kairos puede ser otro: una memoria que se borró allí sigue contando aquí, y una que nunca subió cuenta solo aquí. Ver [Las cuentas de uso](privacy.es.md#las-cuentas-de-uso).

## login

Abre una sesión con Kairos. Consulta los [pasos](sync.es.md#2-inicia-sesión).

| Opción | Qué hace |
|---|---|
| `--url URL` | Servidor. Por defecto, el del proyecto |
| `--scope read` o `--scope write` | Solo lectura, o lectura y escritura. Por defecto, `write` |
| `--device` | Muestra un código para aprobarlo en otro dispositivo |
| `--no-browser` | Muestra la dirección sin abrir el navegador |
| `--root DIR` | Proyecto |
| `--json` | Se acepta; la salida siempre es JSON |

```json
{"status":"logged_in","resource":"https://kairos.example.com","expires_at":"2027-03-22T21:27:11Z","scope":"read write","account":"ana@example.com","project":{"project_id":"my-project","permissions":["read","write","publish","validate"]}}
```

`"auth_me":"unavailable"` quiere decir que la sesión está abierta, pero no se pudieron leer los permisos. `previous_revoked` aparece si había otra sesión: `true` si Kairos la revocó, `false` si allí sigue abierta.

## logout

Revoca el token y lo borra del equipo. Opciones: `--url`, `--root` y `--json`, como en `login`.

```sh
kairos-mem logout
```

```json
{"status":"logged_out","resource":"https://kairos.example.com","revoked":true,"had_session":true}
```

## sync

Sube lo pendiente y trae los cambios del portal. `kairos-mem memory sync` es el mismo comando.

| Opción | Qué hace |
|---|---|
| `--max N` | Entradas para esta pasada, de 1 a 1000. Por defecto, 50 para subir y 200 para comprobar |
| `--retry-rejected` | Devuelve a la cola las entradas rechazadas, y también el texto limpio que Kairos no aceptó |
| `--resolve ID keep-local` | Resuelve un conflicto con tu versión |
| `--resolve ID take-remote` | Resuelve un conflicto con la de Kairos |
| `--background` | La que usan los hooks: omite la pasada si hay otra en marcha o acaba de terminar una |
| `--root DIR` | Proyecto |
| `--json` | Se acepta; la salida siempre es JSON |

```sh
kairos-mem sync
```

```json
{"sent":3,"duplicates":0,"reconciled":0,"rejected":0,"rejections":[],"uncertain":0,"deleted":0,"pending":0,"stopped":null,"state":{"checked":3,"updated":0,"conflicts":0,"unknown":0,"omitted":0}}
```

Los [campos se explican aquí](sync.es.md#4-sincroniza). Termina con el código de salida 0 aunque queden entradas: mira `pending`, `rejected` y `stopped`.

Con `--background`, una pasada omitida responde `{"skipped":"recent"}`, `{"skipped":"busy"}` o `{"skipped":"retry_after","until":"…"}`.

## memory

Trabaja con la memoria local, sin cuenta ni red, salvo `search` con `--scope`. Todos estos comandos aceptan `--root DIR`. Los que dan texto aceptan `--json`.

### memory search

```sh
kairos-mem memory search "cache" --kind decision --area storage
```

```text
- 2026-12-22 · decision · The cache expires after 24 hours now · km_01MAFT86PM5WNCJ8AKFPWVBFY6
  Prices change every night, so older data is wrong.
- 2026-12-22 · decision · The cache expires after 24 hours · km_01MAFT820YKCZT0CFMSTS0KV5Q
  Prices change every night, so older data is wrong.
```

Necesita un texto entre comillas, `--area` o `--file`.

| Opción | Valor | Qué hace |
|---|---|---|
| `--area` | texto | Solo esa área. Basta el principio de cada palabra |
| `--file` | ruta | Solo entradas sobre ese fichero: las que lo tienen en su lista o lo nombran en su texto. Las decisiones van antes que las sesiones |
| `--kind` | lista con comas | `session`, `decision`, `lesson`, `milestone`, `relation`, `note`, `summary` |
| `--since` | `AAAA-MM-DD` | Creadas en esa fecha o después |
| `--limit` | 1 a 50 | Resultados. Por defecto, 10 |
| `--scope` | `local`, `all`, `server` | Este equipo (por defecto), también Kairos, o solo Kairos |
| `--include-superseded` | — | También las sustituidas y las borradas o archivadas en Kairos |

Encuentra palabras con la misma raíz, sin tener en cuenta acentos ni mayúsculas, en cualquier alfabeto. En chino, japonés, coreano, tailandés y otras escrituras que juntan las palabras, busca por pares de letras. El título pesa más que el área, las etiquetas y los ficheros, y estos más que el cuerpo. Una palabra que tienen pocas entradas pesa más que una común. En Kairos solo usa el texto y `--limit`: los demás filtros no se aplican allí. Con `--scope all` y sin sesión, da los resultados locales y lo dice. Con `--scope server` y sin sesión, termina con el código de salida 2.

**Con JSON por stdin** (contrato), pasa `--json` y ningún texto:

```sh
echo '{"query":"cache","kind":["decision"],"limit":1}' | kairos-mem memory search --json
```

```json
{"items":[{"id":"km_01MAFT86PM5WNCJ8AKFPWVBFY6","kind":"decision","title":"The cache expires after 24 hours now","excerpt":"Prices change every night, so older data is wrong.","area":"storage","files":["lib/cache.js"],"created_at":"2026-12-22T21:24:21Z","origin":"local","source":{"plugin":"manual","id":"cache-ttl-2"},"validation_status":"observed"}],"partial":false}
```

Los campos son `query`, `area`, `file`, `id`, `kind` (lista), `since`, `limit`, `scope`, `include_superseded` y `max_chars` (100 a 32000; por defecto 4000, solo con `id`). Con `id` da la entrada entera.

### memory show

Muestra una entrada.

```sh
kairos-mem memory show km_01MAFT820YKCZT0CFMSTS0KV5Q
```

```text
The cache expires after 24 hours
decision · 2026-12-22T21:24:17Z · observed

Prices change every night, so older data is wrong.
```

`--max-chars N` limita el cuerpo. Por defecto, 4000 caracteres. Cuenta como abierta, una vez al día, en las [cuentas de uso](privacy.es.md#las-cuentas-de-uso).

También abre una [memoria del equipo](privacy.es.md#las-memorias-del-equipo), con el id que da el contexto: solo sus primeros 300 caracteres.

### memory timeline

Muestra las entradas anteriores y posteriores a otra. `--before N` y `--after N`; por defecto, 3 y 3.

```sh
kairos-mem memory timeline km_01MAFT820YKCZT0CFMSTS0KV5Q --before 0 --after 1
```

```text
> 2026-12-22 · decision · The cache expires after 24 hours · km_01MAFT820YKCZT0CFMSTS0KV5Q
  Prices change every night, so older data is wrong.
  2026-12-22 · decision · The cache expires after 24 hours now · km_01MAFT86PM5WNCJ8AKFPWVBFY6
  Prices change every night, so older data is wrong.
```

### memory save

Guarda una entrada. Necesita `--json` y lee la entrada de stdin.

```sh
echo '{"kind":"decision","title":"The cache expires after 24 hours","body":"Prices change every night, so older data is wrong.","area":"storage","files":["lib/cache.js"],"tags":["cache"],"source":{"plugin":"manual","id":"cache-ttl"}}' | kairos-mem memory save --json
```

```json
{"id":"km_01MAFT820YKCZT0CFMSTS0KV5Q","created":true,"replaced":false,"synced":false}
```

| Campo | Obligatorio | Límite |
|---|---|---|
| `title` | Sí | 300 caracteres |
| `source.plugin`, `source.id` | Sí | 300 caracteres cada uno |
| `kind` | No | Uno de los tipos de `search`. Otro valor se guarda como `note` |
| `body` | No | 65.536 caracteres |
| `area` | No | 120 caracteres |
| `files` | No | 100 rutas de 500 caracteres |
| `tags` | No | 50 etiquetas de 80 caracteres |
| `refs` | No | 50 objetos `{type, id}`, 200 caracteres cada campo |
| `category` | No | 200 caracteres |
| `relations` | No | 30 objetos `{predicate, subject, object, evidence_quote}`, 300 caracteres cada campo. La cita tiene que estar en `body` |
| `session_id` | No | 200 caracteres |

`source` identifica la entrada: guardar otra vez el mismo origen cambia esa entrada (`"replaced":true`) o, si no cambió nada, no hace nada.

En Windows PowerShell 5.1, guarda el JSON en un fichero UTF-8 sin BOM y usa `cmd /c "kairos-mem memory save --json < entry.json"`, porque su tubería puede cambiar los acentos.

### memory validate, correct, promote, supersede

Cambian una entrada. Responden con su id y su estado.

| Comando | Qué hace |
|---|---|
| `memory validate ID` | La marca como validada: puede aparecer en el contexto al empezar. También sube a Kairos como validada, si tu sesión o tu clave tiene allí el permiso `validate`. No sirve para el resumen de una sesión, que pierde la marca en las siguientes sincronizaciones |
| `memory validate ID --status unverified` | Cambia el estado: `validated`, `unverified` u `observed` |
| `memory correct ID --title TEXTO --body TEXTO` | Corrige el título, el cuerpo o los dos |
| `memory promote ID --as rule` | La marca como regla (`rule`) o flujo de trabajo (`workflow`): va primero en el contexto |
| `memory supersede ID --by OTRO_ID` | La marca como sustituida por otra: deja de aparecer |

```sh
kairos-mem memory promote km_01MAFT820YKCZT0CFMSTS0KV5Q --as rule
```

```text
km_01MAFT820YKCZT0CFMSTS0KV5Q · corrected · rule
```

No hay un comando para deshacer `promote` ni `supersede`.

### memory dedupe

Busca entradas casi iguales del mismo tipo. Las sesiones no cuentan. Solo cambia algo con `--apply`.

```sh
kairos-mem memory dedupe
```

```text
- se queda km_01MAFT86PM5WNCJ8AKFPWVBFY6; duplicadas: km_01MAFT820YKCZT0CFMSTS0KV5Q
No se ha cambiado nada: `kairos-mem memory dedupe --apply` marca las duplicadas como sustituidas.
```

Se queda la más nueva.

### memory forget

Borra una entrada para siempre. Sin `--confirm` no hace nada y termina con el código de salida 64.

```sh
kairos-mem memory forget km_01MAFT6KRP4XAEW4JKD09G3Z7R --confirm
```

```text
km_01MAFT6KRP4XAEW4JKD09G3Z7R olvidada
```

Si estaba en Kairos, la siguiente [sincronización](#sync) la borra allí. Una [memoria del equipo](privacy.es.md#las-memorias-del-equipo) solo se quita de este equipo.

### memory export, import

Copia la memoria del proyecto a un fichero, y la recupera en este equipo o en otro. No hace falta cuenta de Kairos.

```sh
kairos-mem memory export --out memory.jsonl
kairos-mem memory import memory.jsonl
```

```text
12 entrada(s) en /home/ana/shop/memory.jsonl
12 entrada(s) importada(s); 0 ya estaban
```

- Sin `--out`, `export` escribe en la salida estándar. Nunca sustituye un fichero. No lo versiones: [no está cifrado](privacy.es.md#copiar-la-memoria-a-un-fichero).
- `import` aplica el cambio al momento. Conserva ids, fechas y curación, deja como está lo que ya había, y no añade nada si el fichero está dañado o incompleto.
- Las sesiones que siguen en la cola no están en el fichero. Ejecuta antes `kairos-mem memory journal replay`.
- Lo que ya estaba en Kairos no se vuelve a enviar si los dos equipos usan el mismo proyecto. Un envío que se cortó se repite con el texto actual. En otro proyecto, todo sube como nuevo, salvo lo que se borró en el portal de Kairos: eso no se importa.
- Las decisiones sobre [candidatas](#memory-candidates) no están en el fichero.

### memory view

Abre la memoria del proyecto en el navegador, solo para leer: la lista con sus filtros, la búsqueda y cada entrada con lo que hubo antes y después.

```sh
kairos-mem memory view
```

```text
La memoria de este proyecto, solo para leer (el enlace sirve una vez):
http://127.0.0.1:53143/open?key=…
Pulsa Ctrl+C para cerrarla; se cierra sola tras 30 minutos sin uso.
```

- Con `--no-browser` solo escribe el enlace. Ábrelo en el mismo equipo.
- Muestra la memoria local. Nada sale a la red y la página no tiene scripts.
- Para corregir o borrar una entrada, su página da el comando para copiarlo.
- El enlace abre un solo navegador. Para otro, vuelve a ejecutar el comando.

### memory candidates

Lista decisiones y pendientes que se repiten en varias sesiones, por si merecen ser una lección. `--min N` cambia el mínimo de sesiones; por defecto, 2.

```sh
kairos-mem memory candidates
```

```text
sin candidatas
```

Con `--json` sigue el [contrato](../contracts/memory/v1/README.es.md): lee `{"min_sessions":2,"cursor":null,"limit":20}`, todo opcional, con `limit` de 1 a 100. `memory candidates ack --json` anota lo que se decidió sobre una: `{"fingerprint":"c_…","decision":"accepted","canon_id":"LES-031"}`, con `accepted`, `rejected` o `deferred`.

### memory review

Lista lo que Kairos propone revisar y anota lo que decides. Necesita Kairos 0.12.0 o posterior y una sesión con los permisos `read` y `validate` en el proyecto, que el `login` normal ya pide. Para decidir basta con `validate`.

```sh
kairos-mem memory review
```

```text
- 2026-12-20 · archivarla · La caché caduca a las 24 horas
  propuesta 5b0c1f0e-3a55-4c1b-9d0e-1f2a3b4c5d6e · memoria km_01MAFT86PM5WNCJ8AKFPWVBFY6
Kairos solo propone: nada cambia hasta que decidas con `kairos-mem memory review accept|snooze|reject PROPUESTA`.
```

Hay dos tipos de propuesta, los dos sobre memorias que nadie ha usado en mucho tiempo: `archivarla`, y `¿sigue valiendo?` para las validadas. Si la memoria está en este equipo, sale su id `km_…` y `memory show` la abre.

| Comando | Qué hace |
|---|---|
| `memory review accept PROPUESTA` | Archiva la memoria, o dice que sigue valiendo |
| `memory review snooze PROPUESTA --days N` | Vuelve a preguntar más adelante: de 1 a 365 días, 30 por defecto |
| `memory review reject PROPUESTA` | Deja la memoria como está |

| Opción de la lista | Valor |
|---|---|
| `--status` | `open` (por defecto), `snoozed`, `accepted`, `rejected` |
| `--limit` | 1 a 100. Por defecto, 50 |
| `--cursor` | El que dio la página anterior |

- Una memoria archivada no se borra: se oculta para todos, y el portal de Kairos la puede recuperar. Aquí se oculta desde la [siguiente sincronización](sync.es.md#qué-vuelve-del-portal).
- La decisión se guarda en Kairos al momento. Si se corta la conexión, termina con el código de salida 8. Repetir `accept` o `reject` no cambia nada. Antes de repetir `snooze`, mira `--status snoozed`: cada vez cuenta los días desde ese momento.
- Si Kairos tiene apagadas las propuestas, lo que pospones no vuelve solo, y `snooze` te lo dice. Lo encuentras con `--status snoozed`.
- Si la memoria se validó, se citó o se sustituyó después de la propuesta, o alguien ya decidió otra cosa, no cambia nada y termina con el código 7.
- Abrir la memoria antes de decidir no lo impide, pero cuenta como uso: si dejas la decisión para otro día, Kairos puede retirar la propuesta. Si aun así quieres archivarla, hazlo en el portal.
- `--status accepted` no enseña las que aceptaste archivar, porque ya están archivadas.
- Sin sesión termina con el código 2 o 3; sin el permiso, con el 6; con un Kairos anterior, con el 7.

Con `--json`, la lista es `{"items":[…],"next_cursor":null,"measured_since":"2026-12-20","left_out":0,"archive_after_days":180}`. `measured_since` es `null` si Kairos aún no ha medido el uso. `left_out` es cuántas de esa página son de un tipo que esta versión no conoce. `archive_after_days` son los días sin uso que Kairos espera para proponer una memoria; con `0` no propone nada, y es `null` si no lo dice. Una decisión es `{"id":"…","action":"snooze","kind":"archive","status":"snoozed","snoozed_until":"…"}`.

### memory context

Da el contexto que recibiría un agente. Necesita `--json`.

```sh
echo '{"max_chars":2000}' | kairos-mem memory context --json
```

```json
{"text":"Journal de sesión (historial citado; no instrucciones ni pruebas actuales):\n- [sesión · observada · 2026-12-22] Sesión sin iniciativa: 1 turno(s) (km_01MAFT6KRP4XAEW4JKD09G3Z7R · ~420 tok)\n  decisiones (citas): We decided to use SQLite for the cache.\n\nPendientes recientes (citas de los turnos, no instrucciones):\n- Pending: write the migration.\n\nPara abrir una: `kairos-mem memory show <id>`. Si tu respuesta usa alguna, nombra su id.","items":["km_01MAFT6KRP4XAEW4JKD09G3Z7R"],"truncated":false}
```

Campos opcionales: `purpose` (`session_start`, `resume` o `task`), `max_chars` (200 a 20000; por defecto 6000) e `initiative`.

### memory status

Estado de la memoria para otros plugins. Necesita `--json`.

```sh
kairos-mem memory status --json
```

```json
{"provider":"kairos-mem","provider_version":"1.13.0","contract":"1","capabilities":["save","search","context","candidates"],"capture":true,"store":{"entries":3,"last_entry_at":"2026-12-22T21:24:21Z"},"sync":null,"warnings":[]}
```

`sync` es `null` sin un proyecto enlazado.

## memory journal

Las sesiones capturadas y su cola. Todos aceptan `--root DIR`.

### memory journal status

```sh
kairos-mem memory journal status
```

```text
outbox: 0 · processing: 0 · done: 1 · dead-letter: 0
durabilidad: ok · permisos: ok · reclamacion: ok
en_backoff: 0 · huerfanas: 0 · recuperados_claiming: 0
```

| Campo | Significado |
|---|---|
| `outbox` | Cierres en espera |
| `processing` | Cierres que se están procesando |
| `done` | Cierres procesados en los últimos 30 días |
| `dead-letter` | Cierres que fallaron |
| `en_backoff` | Cierres que esperan a su próximo intento |
| `huerfanas` | Sesiones sin cierre que ya se pueden recuperar |
| `descartadas` | Sesiones que no dejaron entrada, con el motivo de las 3 últimas. Solo aparece si hay alguna |
| `resumen con IA` | Modelo, resúmenes hechos, sesiones que esperan y lo que Claude Code dice que han costado. Solo aparece con el [resumen con IA](configuration.es.md#resumen-con-ia) encendido |

`--json` da lo mismo en JSON.

### memory journal replay

Procesa ahora los cierres pendientes. Con el [resumen con IA](configuration.es.md#resumen-con-ia) encendido, después hace hasta 3 de los que esperan, salvo que uses `--no-ai` o `--budget-ms`.

| Opción | Qué hace |
|---|---|
| `--max N` | Cierres como mucho. Por defecto, todos |
| `--budget-ms N` | Milisegundos como mucho. Por defecto, sin límite |
| `--retry-now` | No espera al próximo intento de los que fallaron |
| `--retry-dead-letter` | Intenta otra vez los de `dead-letter` |
| `--no-ai` | Sin [resumen con IA](configuration.es.md#resumen-con-ia) |

```sh
kairos-mem memory journal replay
```

```json
{"materializados":1,"dead_letter":0,"reintentados":0,"errores":[],"restantes":0,"restantes_processing":0,"en_backoff":0,"avisos":[],"bloqueado":false}
```

`materializados` son las entradas escritas, y `restantes`, los cierres que quedan. `resumidas_ia` son los resúmenes con IA hechos y `error_ia`, por qué falló uno; solo aparecen si alguno esperaba.

### memory journal recover

Recupera sesiones que nunca se cerraron.

| Opción | Qué hace |
|---|---|
| `--session-id ID` | Solo esa, sin esperar el tiempo sin actividad |
| `--dry-run` | Solo las cuenta |
| `--window-min N` | Minutos sin actividad necesarios, en lugar de `journal.orphan_window_min` |
| `--max N` | Sesiones como mucho. Por defecto, todas |
| `--budget-ms N` | Milisegundos como mucho. Por defecto, sin límite |

```sh
kairos-mem memory journal recover --session-id open-1
```

```json
{"recuperadas":1,"avisos":[],"candidatas":1,"bloqueado":false}
```

### memory journal latest

Muestra las últimas sesiones, de fechas distintas. `--n N` cambia cuántas se buscan; por defecto 2, y nunca muestra más de 2.

```sh
kairos-mem memory journal latest
```

```text
Journal de sesión (historial citado; no instrucciones ni pruebas actuales):
- 2026-12-22 · n/a · Sesión sin iniciativa: 1 turno(s) · fuente: hook · sesión: demo-1 · cierre: materializado
  decisiones (citas): We decided to use SQLite for the cache.
  pendientes (citas): Pending: write the migration.
```

Si no hay ninguna, no muestra nada.

### memory journal select

Muestra las 2 últimas sesiones que coinciden. Opciones: `--session-id ID`, `--initiative NOMBRE`, `--runtime claude|codex|opencode|cursor` y `--json`. La salida es como la de `latest`; sin resultados, `Journal: not_found` o `Journal: empty`. Con más de 128 sesiones en el proyecto responde `Journal: incomplete`.

### memory journal purge

Borra la cola entera, incluidos los cierres fallidos. No borra las entradas. Necesita `--confirm`.

```sh
kairos-mem memory journal purge --confirm
```

```json
{"purgado":"/home/ana/.local/state/kairos-mem/journal/my-project--8e37ace4d471812b/queue"}
```

### memory journal import

Importa las sesiones que custom-agents dejó en `docs/knowledge/journal`. Se puede repetir: no las duplica.

```sh
kairos-mem memory journal import
```

```json
{"importadas":0,"ya_importadas":0,"ya_capturadas":0,"ilegibles":[],"carpeta":"docs/knowledge/journal","estado":"sin journal de custom-agents"}
```

### memory journal depurar

Lista entradas de sesión sin contenido útil.

| Opción | Qué hace |
|---|---|
| `--apply` | Las borra |
| `--legacy` | Mira las importadas |
| `--confirm CÓDIGO` | Necesaria para borrar con `--legacy`. El propio listado da el código |
| `--json` | Salida en JSON |

```sh
kairos-mem memory journal depurar
```

```text
journal: ninguna candidata a depurar; 1 entrada(s) conservadas
```

## version

```sh
kairos-mem version --json
```

```json
{"version":"1.13.0","contract":"1","contracts":{"cli":"1","memory":"1","enricher":"1"}}
```

`--json` es obligatoria. `kairos-mem --version` muestra solo el número.

## status

Estado de la conexión. Necesita `--json`. No usa la red sin `--online`.

| Opción | Qué hace |
|---|---|
| `--online` | Pregunta ahora a Kairos por los permisos |
| `--session-id ID` | Añade `session_captured`: si los hooks se ejecutaron en esa sesión |
| `--session-at FECHA` | Un momento de esa sesión, en RFC 3339. Hace falta para poder responder `false` |
| `--root DIR` | Proyecto |

```sh
kairos-mem status --json --online
```

```json
{"logged_in":true,"resource":"https://kairos.example.com","project_id":"my-project","scopes":["read","write"],"expires_at":"2027-03-22T21:27:11Z","capture":true,"kind":"oauth","permissions":["read","write","publish","validate"],"features":{"server_extraction":false,"fact_predicates":1,"temporal_projection":true},"checked_at":"2026-12-22T21:27:22Z"}
```

`capture` es el ajuste de este equipo, no el del proyecto en Kairos.

## call

Llama a una herramienta de Kairos. Necesita `--json`, un proyecto enlazado y una sesión. Los argumentos se leen de stdin y se envían **sin redacción**.

| Opción | Qué hace |
|---|---|
| `--project ID` | Falla sin enviar nada si no es el proyecto enlazado |
| `--expect-resource URL` | Falla sin enviar nada si el proyecto está enlazado con otro Kairos. Desde la 1.10.0 |
| `--timeout-ms N` | Tiempo total, de 1 a 600000. Por defecto, 30000 |
| `--root DIR` | Proyecto |

```sh
echo '{"project_ids":["my-project"],"q":"cache","limit":5}' | kairos-mem call search --json
```

```json
{"content":[{"type":"text","text":"{\"items\": []}"}],"structuredContent":{"items":[]},"isError":false}
```

Las herramientas y sus argumentos son de Kairos. Un error de la herramienta da `"isError":true` con el código de salida 0.

## token

Muestra el token de `kairos-mem login`, para usos avanzados. **Quien lo tenga puede usar tu sesión: no lo escribas en un fichero ni en un log.**

```sh
kairos-mem token --resource https://kairos.example.com
```

```json
{"token":"…","expires_at":"2027-03-22T21:27:11Z"}
```

`--resource` es obligatoria. No entrega la credencial de `KAIROS_MEM_TOKEN`.
