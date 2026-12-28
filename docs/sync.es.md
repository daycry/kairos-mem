[English](sync.md)

# Sincronizar con Kairos

> **Hace falta Kairos 0.7.0 o posterior**, con `MEMORY_PUBLIC_URL` puesta por quien lo administre. Las versiones anteriores no tienen el inicio de sesión de `kairos-mem login`: con ellas solo sirve una clave de API de Kairos que pueda leer y escribir, en `KAIROS_MEM_TOKEN` y con la dirección en `KAIROS_MEM_RESOURCE`, [como en CI](#en-ci). La memoria local funciona igual sin Kairos.

Sincronizar es opcional. Sirve para usar la misma memoria en varios equipos y verla en el portal de Kairos. Necesitas la dirección de un servidor de Kairos y el id de un proyecto en el que puedas escribir.

Los ejemplos usan el servidor `https://kairos.example.com` y el proyecto `my-project`. Necesitan el [comando `kairos-mem`](getting-started.es.md#la-cli).

## 1. Enlaza el proyecto

Dentro del repositorio, mira qué cambiaría:

```sh
kairos-mem setup --url https://kairos.example.com --project my-project
```

```json
{"status":"preview","project":{"schema":1,"url":"https://kairos.example.com","project_id":"my-project"},"changes":[{"path":".kairos/project.json","action":"create"},{"path":"<estado>/store/local-7c57172b75bc739e → my-project--8e37ace4d471812b","action":"move"}]}
```

Aplícalo:

```sh
kairos-mem setup --url https://kairos.example.com --project my-project --yes
```

Escribe `.kairos/project.json`, sin secretos, y pasa al proyecto la memoria que ya tenía el repositorio. Puedes versionar ese fichero.

**Usa `setup`, no escribas `url` y `project_id` a mano.** Solo `setup` mueve la memoria anterior. Si el fichero ya llegó con el enlace, por ejemplo con un `git pull`, trae tu memoria con [`kairos-mem setup --join`](troubleshooting.es.md#pasar-la-memoria-local-a-un-proyecto-ya-enlazado).

## 2. Inicia sesión

### Con navegador

```sh
kairos-mem login
```

Se abre el navegador. **Marca el proyecto** en la página de consentimiento; al principio no hay ninguno marcado. Tienes 10 minutos. Con `--no-browser` solo muestra la dirección, y la abres tú en el mismo equipo.

```json
{"status":"logged_in","resource":"https://kairos.example.com","expires_at":"2027-03-22T21:27:11Z","scope":"read write","project":{"project_id":"my-project","permissions":["read","write","publish","validate"]}}
```

Si `permissions` está vacío, el token no llega al proyecto: inicia sesión otra vez y márcalo.

### Sin navegador en este equipo (SSH, contenedor)

```sh
kairos-mem login --device
```

Muestra una dirección y un código, que apruebas en cualquier dispositivo. Aprueba solo un código que hayas pedido tú. Al final dice de quién es la cuenta: si no es la tuya, ejecuta `kairos-mem logout`, porque la memoria subiría a ella.

### Volver a iniciar sesión

Ejecuta otra vez `kairos-mem login` cuando la sesión caduque, o para cambiar a qué llega. La sesión nueva sustituye a la anterior, que se revoca en Kairos: marca otra vez todos los proyectos que uses con ese servidor, no solo el actual. Si no se pudo revocar, `login` te avisa y responde `"previous_revoked":false`: revócala en el portal de Kairos.

### Solo lectura

```sh
kairos-mem login --scope read
```

Puedes buscar en Kairos, pero la sincronización no puede subir. Por defecto es lectura y escritura. Si cambias de idea, ejecuta otra vez `kairos-mem login`: lo que estaba esperando sube.

### Cerrar la sesión

```sh
kairos-mem logout
```

Revoca el token en Kairos y lo borra del equipo. Si el servidor no responde, lo borra del equipo igualmente y dice `"revoked":false`. También borra la copia de las [memorias del equipo](privacy.es.md#las-memorias-del-equipo) de todos los proyectos de ese Kairos.

## 3. Compruébalo

```sh
kairos-mem doctor --online
```

```text
kairos-mem 1.14.0 · 1 aviso(s)
proyecto: /home/ana/shop · captura summary · contexto auto · my-project en https://kairos.example.com
sesión: activa hasta 2027-03-22T21:27:11Z
memoria: 3 entrada(s), la última del 2026-12-22
sincronización: 3 pendiente(s) · última nunca
servidor: /v1/auth/me ok · MCP ok
- el proyecto my-project tiene la captura apagada en Kairos y no admite entradas: quien lo administra la activa en el portal de Kairos
```

`--online` comprueba el token, el acceso al proyecto, la conexión y la captura del proyecto **en Kairos**. Un proyecto nuevo de Kairos la tiene apagada por defecto. Quien administra el proyecto la activa en el portal. Mientras tanto, las entradas esperan y no se pierden. Esta comprobación es nueva en la 1.1.

## 4. Sincroniza

Los hooks lo hacen al empezar y al terminar una sesión. Para hacerlo a mano:

```sh
kairos-mem sync
```

```json
{"sent":3,"duplicates":0,"reconciled":0,"rejected":0,"rejections":[],"uncertain":0,"deleted":0,"pending":0,"stopped":null,"state":{"checked":3,"updated":0,"conflicts":0,"unknown":0,"omitted":0}}
```

| Campo | Significado |
|---|---|
| `sent` | Entradas subidas |
| `duplicates` | Entradas que Kairos ya tenía |
| `reconciled` | Subidas cuya respuesta se perdió, y que sí habían llegado |
| `rejected`, `rejections` | Entradas que Kairos rechazó, y por qué (5 motivos distintos como mucho) |
| `uncertain` | Subidas cortadas a medias, o que Kairos no pudo confirmar. La pasada siguiente pregunta al servidor antes de enviarlas otra vez |
| `deleted` | Borrados enviados |
| `pending` | Entradas que quedan para otra pasada, y borrados que esperan un minuto para saber si llegó una subida cortada. `memory status` cuenta todos los borrados en espera |
| `stopped` | Por qué se detuvo antes del final, o que Kairos no estaba disponible o tardó demasiado con algo. `null` no significa que no quede nada: mira también `uncertain` y `pending` |
| `state` | Lo que se trajo del portal, o `"unsupported"` |

- Cada pasada sube 50 entradas como mucho. Si `pending` no es 0, repítela, o usa `--max` con hasta 1000.
- **Termina con el código de salida 0 aunque `stopped` o `pending` tengan algo.** En un script, mira esos campos.
- Una sincronización manual espera hasta 10 segundos a otra en segundo plano. Si esa no termina, responde `transient` (código de salida 5). Un cerrojo que lleva 5 minutos sin renovarse se toma. Uno dañado es un error que nombra la ruta: bórrala e inténtalo otra vez.

### Las cuentas de uso

Después de las entradas, la sincronización envía cuántas veces se entregó cada memoria al agente y cuántas se nombró en una respuesta ([qué se cuenta](privacy.es.md#las-cuentas-de-uso)). Kairos las admite desde la versión 0.11.0. Con una anterior, las cuentas se quedan en tu equipo.

- No tienen un campo en la salida de `sync`, y un fallo ahí no detiene la sincronización. Las cuentas esperan a la pasada siguiente, y una repetición no se cuenta dos veces.
- Gastan una escritura de tu cuota diaria en Kairos por cada 200 memorias.
- Si se actualiza Kairos, kairos-mem se entera solo: mientras haya cuentas que enviar, pregunta una vez al día como mucho. Así que, tras la actualización, empiezan a subir como tarde al día siguiente, o en la siguiente sincronización si ejecutas `kairos-mem doctor --online`, que pregunta ahora.
- Si Kairos rechaza un lote por no ser válido, no se vuelve a enviar, y `doctor` lo dice.

### Qué vuelve del portal

Si el servidor lo admite, la sincronización trae la validación, la sustitución y el borrado de las entradas que subiste. Una entrada borrada en el portal deja de aparecer en el contexto y en las búsquedas. El contenido editado en el portal solo sustituye al tuyo cuando resuelves un conflicto con `take-remote`. Las entradas de otros equipos no se descargan: búscalas con `--scope all`.

- **Archivada** en Kairos (0.12.0 o posterior): se oculta igual, y vuelve cuando se desarchiva. `memory search --include-superseded` la sigue encontrando. Archivar nunca es un conflicto. [`memory review`](cli.es.md#memory-review) lista lo que Kairos propone archivar.
- **Recuperada** en Kairos después de borrarla allí: vuelve aquí, solo cuando Kairos dice que está viva otra vez. Un corte o una respuesta sin ese dato no cambia nada. Si mientras tanto la cambiaste aquí, es un [conflicto](#conflictos).
- Lo que borraste aquí con `memory forget` no vuelve, aunque alguien lo recupere en Kairos.

La excepción son las validadas. Cada sincronización trae una copia de las más nuevas que no están aquí, hasta 30, y el contexto al empezar muestra algunas con la palabra `equipo`. Necesita Kairos 0.7.0 o posterior.

- Mira las 100 memorias validadas más nuevas del proyecto. No trae las sesiones.
- Una sincronización que se corta conserva la lista anterior. Una completa la sustituye.
- `kairos-mem memory show <id>` abre la copia, que tiene los primeros 300 caracteres.

Qué guarda y cuándo se borra: [Las memorias del equipo](privacy.es.md#las-memorias-del-equipo).

### Etiquetas y categoría

Las etiquetas de una entrada pueden cambiar aquí y en Kairos, y se conserva lo que hizo cada lado. No hay nada que elegir:

- La que se añadió en Kairos se queda allí cuando la entrada vuelve a subir, y la que se quitó allí no vuelve. En una sesión, las que pone kairos-mem sí vuelven.
- La que añades o quitas aquí se añade o se quita allí.
- Kairos admite 64 etiquetas en una entrada. Si hay más, van primero las que ya tenía.

La categoría que se cambió en Kairos también se queda. Si además la cambiaste aquí, por otra distinta, es un [conflicto](#conflictos). Una sesión conserva siempre su propia categoría.

Ni las etiquetas ni la categoría de Kairos se traen a tu equipo: `memory show` y `memory search` usan las de aquí.

## Conflictos

Hay un conflicto cuando cambias una entrada aquí y su texto en Kairos no es el que subió desde este equipo, por ejemplo porque alguien la editó en el portal. Esa entrada deja de sincronizarse hasta que eliges; el resto sigue. Si allí solo cambiaron su validación, sus etiquetas o su [categoría](#etiquetas-y-categoría), no hay conflicto una vez que una sincronización lo ha visto.

También lo hay cuando dos equipos guardan una entrada con el mismo `source`: sube la del primero que sincroniza, y la otra es un conflicto en su equipo. Si las dos tienen el mismo título y el mismo texto, no hay nada que elegir y pasan a ser la misma entrada, con las etiquetas y referencias que Kairos ya tenía; las tuyas se añaden la próxima vez que suba desde aquí. Necesita un Kairos que dé el estado de las entradas (`state_supported` en `kairos-mem memory status --json`); sin eso, la entrada se rechaza.

`kairos-mem doctor` dice cuántos hay y los ids de los cinco primeros.

Mira tu versión:

```sh
kairos-mem memory show <id>
```

Elige una de las dos:

| Comando | Resultado |
|---|---|
| `kairos-mem sync --resolve <id> keep-local` | La tuya sube como versión nueva |
| `kairos-mem sync --resolve <id> take-remote` | La de Kairos sustituye a la tuya |

`take-remote` no puede traer una entrada borrada en Kairos, ni una cuyo contenido es demasiado grande. En ese caso, usa `keep-local`.

Con las dos, las [etiquetas](#etiquetas-y-categoría) de Kairos se quedan. También su categoría, salvo que la cambiaras aquí y elijas `keep-local`.

Tras `keep-local`, la entrada de Kairos también es tuya: si la olvidas, se borra también allí.

## Entradas rechazadas

Si Kairos rechaza una entrada de forma definitiva, se queda en tu equipo, marcada como rechazada, y **no** se intenta otra vez sola. `doctor` muestra el motivo. Corrige la causa y ejecuta:

```sh
kairos-mem sync --retry-rejected
```

En tres casos las entradas no tienen nada malo, así que esperan y suben solas más tarde:

- La captura del proyecto está apagada en Kairos, hasta que se active.
- Tu sesión no puede escribir en el proyecto, o no llega a él. `stopped` dice `insufficient_scope`. Ejecuta `kairos-mem login` y dale escritura en el proyecto. Si Kairos no puede decir en ese momento si puede escribir, también esperan.
- Kairos no está disponible, está ocupado o ha llegado a un límite. `stopped` dice `transient` o `uncertain`, y la siguiente sincronización lo intenta otra vez.

Las entradas que una versión anterior ya marcó como rechazadas necesitan `--retry-rejected` una vez: hasta la 1.4.3 por la sesión, y hasta la 1.5.1 porque Kairos no estaba disponible o estaba ocupado.

Un borrado no quita lo que escribió otra persona. Si alguien cambió la entrada después de tu última sincronización, o si su texto allí no es el que subió desde este equipo, el borrado espera y `rejections` lo muestra como un conflicto. Mira la entrada en el portal: si es tuya, bórrala allí y la siguiente sincronización termina el borrado. Para las dos cosas, terminarlo y distinguir tu subida de otra después de un corte, la sesión tiene que poder leer el proyecto.

## En CI

Sin una persona que inicie sesión, usa una credencial que te da Kairos, en dos variables:

```sh
export KAIROS_MEM_RESOURCE=https://kairos.example.com
```

```sh
export KAIROS_MEM_TOKEN="$MY_SECRET"
```

```sh
kairos-mem sync
```

- Guarda la credencial en los secretos de tu CI. kairos-mem no la guarda ni la muestra.
- El repositorio necesita `.kairos/project.json` con la misma dirección. Si no coincide, responde `resource_mismatch` (código de salida 4) y no envía nada.
- Con estas variables no se usa una sesión guardada.
- Si solo hay una, `status` y `sync` responden `usage` (código de salida 64).
- `kairos-mem token` no entrega esta credencial.

## Las herramientas de Kairos en el agente (MCP)

> **Los inicios de sesión de esta sección también necesitan Kairos 0.7.0 o posterior.** Con una versión anterior, registra el servidor a mano con una clave de API, como dice la [guía de Kairos](https://github.com/daycry/kairos/blob/v0.6.0/docs/integration.es.md). kairos-mem no pasa a los clientes la clave de `KAIROS_MEM_TOKEN`.

La sincronización no necesita esto. Sirve para que el agente use directamente las herramientas de Kairos. Cada cliente inicia su propia sesión. El plugin no registra el servidor; hazlo una vez.

**Conserva la barra final de `/mcp/`.** Sin ella, Kairos hasta la 0.6.0 envía al cliente a una dirección `http`. Si tu Kairos usa `https`, el cliente pierde su credencial por el camino y no conecta. Las versiones de kairos-mem hasta la 1.4.2 registraban la dirección sin ella: para corregirla, [registra otra vez los clientes](#corregir-una-dirección-sin-la-barra-final).

Claude Code. Después escribe `/mcp` para iniciar sesión:

```sh
claude mcp add --transport http --scope user kairos https://kairos.example.com/mcp/
```

Codex:

```sh
codex mcp add kairos --url https://kairos.example.com/mcp/
```

```sh
codex mcp login kairos
```

OpenCode, dentro del proyecto enlazado:

```sh
kairos-mem setup --client opencode --yes
```

```sh
opencode mcp auth kairos
```

Cursor, dentro del proyecto enlazado. Después inicia sesión en `kairos` en **Customize**, en los servidores MCP:

```sh
kairos-mem setup --client cursor --yes
```

Cursor se registra en Kairos con una dirección de `www.cursor.com`, y Kairos solo admite por defecto las de tu propio equipo. Quien administre Kairos tiene que añadir ese host a `MEMORY_OAUTH_REDIRECT_HOSTS`. Esto sale de la documentación de ambos; no está probado.

### Corregir una dirección sin la barra final

En Codex y OpenCode, si la registró `setup`, repítelo dentro del proyecto enlazado, con `codex` o `opencode`. Corrige la dirección y conserva el resto de la entrada:

```sh
kairos-mem setup --client codex --yes
```

Si la entrada tiene otros ajustes, por ejemplo una clave de API, `setup` se niega a cambiarla: pon la barra a mano y no uses `--replace`, que los quitaría. Ponla a mano también en un `opencode.jsonc`. En Claude Code, quita el servidor y añádelo otra vez con el comando que `kairos-mem setup --client claude` muestra en `next_steps`:

```sh
claude mcp remove --scope user kairos
```

### La lista corta de herramientas

Un servidor de Kairos puede ofrecer una lista corta de herramientas para agentes, que ocupa menos contexto del modelo. Solo cambia la lista: los permisos son los mismos. Kairos la tiene desde la 0.6.0; si registraste el servidor con una clave de API, añade la cabecera a mano en esa entrada y sáltate el resto de esta sección: `setup` se niega a cambiar esa entrada, y con `--replace` quitaría la clave.

kairos-mem la pide con la cabecera `X-Kairos-Tool-Profile: agent`, solo si el servidor dijo que la tiene la última vez que se le preguntó, y para preguntarle hace falta una sesión o una credencial. Después de actualizar Kairos, pregúntale otra vez:

```sh
kairos-mem doctor --online
```

Después registra otra vez los clientes. Donde el plugin de kairos-mem está activo, `setup` no añade sus hooks.

```sh
kairos-mem setup --client all --yes
```

En Codex, OpenCode y Cursor añade la cabecera. En Claude Code tienes que hacerlo a mano: quita el servidor y añádelo otra vez con el comando que `setup` muestra en `next_steps`.

```sh
claude mcp remove --scope user kairos
```

```sh
claude mcp add --transport http --scope user kairos https://kairos.example.com/mcp/ --header "X-Kairos-Tool-Profile: agent"
```

## Desenlazar el proyecto

Quita `url` y `project_id` de `.kairos/project.json`. El proyecto vuelve a la memoria local, con un almacén vacío: el anterior se queda en su carpeta y reaparece si enlazas otra vez el proyecto con el mismo servidor y el mismo id. Para volver a enlazarlo, usa `setup` con `--url`, `--project` y `--join`: la memoria local nueva pasa también al proyecto.
