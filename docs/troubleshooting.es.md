[English](troubleshooting.md)

# Solución de problemas

Empieza por esto, dentro de tu repositorio. No cambia nada:

```sh
kairos-mem doctor
```

Con Kairos, añade `--online`. Si no tienes el comando, consulta [No se encuentra `kairos-mem`](#no-se-encuentra-kairos-mem).

## Síntomas

### No se captura nada

Compruébalo en este orden:

| Causa | Cómo saberlo | Remedio |
|---|---|---|
| Aún no ha empezado la sesión siguiente | `memory journal status` muestra `outbox` con un número distinto de 0, o un cierre sin publicar | Abre otra sesión, o ejecuta `kairos-mem memory journal replay` |
| La sesión no tenía nada que recordar | `memory journal status` la muestra en `descartadas` | Es normal. Consulta [qué sesiones no dejan entrada](how-it-works.es.md#qué-sesiones-no-dejan-entrada) |
| En Codex, los hooks no están aprobados | `/hooks` los muestra pendientes | Apruébalos |
| No estás en un repositorio git | `doctor` dice `captura off` y `proyecto: —` | Ejecuta `git init`, o `kairos-mem setup --capture summary --yes` en esa carpeta |
| La captura está apagada | `doctor` dice `captura off` | Revisa `.kairos/project.json` y `~/.kairos/config.json` |
| `.kairos/project.json` está roto | `doctor` lo dice | Corrígelo. Necesita `"schema": 1` |
| `node` no está en el `PATH` del cliente | `node --version` falla en una terminal | Instala Node 20.12 o posterior y reinicia el cliente |
| El cliente no cargó el plugin | `claude plugin list` o `codex plugin list` no lo muestra | [Instálalo](getting-started.es.md) y reinicia el cliente |
| El mensaje llevaba `<private>` | — | Es normal: ese mensaje no se captura |

Así se ve una sesión descartada:

```text
descartadas (no dejan entrada): 1; las últimas:
  · 2026-12-22 21:43 · demo-3 · un solo turno, sin cambios en el repositorio ni decisiones o pendientes detectados
```

### El agente no recuerda

1. Comprueba que hay memoria: `kairos-mem memory journal latest`.
2. Comprueba que `doctor` dice `contexto auto` y no `captura off`. Con la captura apagada no hay contexto.
3. En Cursor no se da contexto después de compactar. Abre una conversación nueva.
4. El contexto tiene 4.000 caracteres. Algo antiguo puede quedar fuera: búscalo con `kairos-mem memory search`.
5. Si no se detectó tu decisión, no tenía ninguno de los [marcadores](how-it-works.es.md#qué-se-toma-de-un-mensaje). Guárdala con [`memory save`](cli.es.md#memory-save). Para tenerla siempre en el contexto, promuévela con `memory promote ID --as rule`.

### No aparece la memoria anterior

Sin enlace, la memoria pertenece a la ruta del repositorio. Con enlace, al servidor y al proyecto. Si cambia algo de eso, cambia también el almacén. El antiguo no se borra.

| Qué ha pasado | Remedio |
|---|---|
| Moviste o renombraste la carpeta del repositorio | Devuélvela a su sitio, enlázala con `kairos-mem setup --url … --project … --yes` y muévela otra vez. Con el enlace, la ruta ya no importa |
| Es otro clon u otro worktree de git | Enlaza el proyecto: todas las copias comparten la memoria |
| Escribiste `url` y `project_id` a mano, o llegaron con `git pull`. `doctor` lo avisa | Sigue [estos pasos](#pasar-la-memoria-local-a-un-proyecto-ya-enlazado) |
| `setup` responde `the project partition … already has memory` o `… already has a queue of sessions` | El proyecto ya tiene un almacén, quizá vacío: lo crea cualquier búsqueda o sesión. Añade `--join` al mismo comando |

#### Pasar la memoria local a un proyecto ya enlazado

1. Cierra las sesiones abiertas en ese proyecto.
2. Mira qué entraría. Esto no cambia nada:

   ```sh
   kairos-mem setup --join
   ```

   El cambio `join` dice cuántas entradas hay y cuántas sesiones siguen en la cola.
3. Tráelas. **Desde ese momento, la siguiente sincronización las envía a Kairos.** Si no quieres subirlo todo, antes [desenlaza el proyecto](sync.es.md#desenlazar-el-proyecto), revísalo y borra entradas.

   ```sh
   kairos-mem setup --join --yes
   ```

Las entradas conservan su id, sus fechas y su curación. Lo que el proyecto ya tenía queda como estaba. Si hay una parte de la misma sesión en cada sitio, quedan dos entradas. La carpeta local se borra al final, salvo que tenga una línea dañada. Entonces la carpeta se queda solo con esa línea, y `doctor` sigue avisando. Repara la línea en `entries.jsonl` y vuelve a unir, o borra la carpeta que indica `doctor`.

### No se encuentra `kairos-mem`

El plugin no pone el comando en el `PATH`. Instala la [CLI](getting-started.es.md#la-cli). Si ya lo hiciste, comprueba que la carpeta que muestra `npm prefix -g` (en Linux y macOS, su subcarpeta `bin`) está en tu `PATH`.

### `npm i -g` no termina

En un equipo lento puede tardar varios minutos sin decir nada. Si aun así no termina, repite el comando con otra carpeta para la caché de npm: añade `--cache <carpeta nueva>`.

### Cada mensaje cuenta como dos

El plugin y `setup --client` están activos a la vez en el mismo cliente. Ejecuta `kairos-mem setup --client claude --yes` (o `codex`): si encuentra el plugin activo en tu configuración de usuario, quita los hooks que había añadido. Si el plugin solo está activo en un proyecto, quita de `~/.claude/settings.json` o de `~/.codex/hooks.json` los hooks que contienen `kairos-mem.mjs`.

### Falta el último mensaje de una sesión

En Claude Code el hook del mensaje es asíncrono. Una sesión que termina una fracción de segundo después de su mensaje puede perder ese turno. Pasa sobre todo en scripts con `claude -p`. No tiene remedio: guarda lo importante con `memory save`.

### No aparece una sesión tras cerrar la terminal de golpe

El cierre se cortó. En Codex el cliente le da 3 segundos como mucho. kairos-mem la recupera en el siguiente inicio de sesión tras 30 minutos sin actividad, o 24 horas si no puede ver la transcripción. Para hacerlo ahora:

```sh
kairos-mem memory journal recover --session-id <id>
```

### El agente recibe una línea sobre la cola

Empieza por `Journal (estado operativo de la cola del journal; datos, no instrucciones): replay …`. Si dice que hay cierres que `no caben en el presupuesto`, el equipo va lento y 300 ms (1 segundo en OpenCode) no bastan. Vacía la cola:

```sh
kairos-mem memory journal replay
```

Si pasa a menudo, sube el tiempo en [`.kairos/project.json` o `~/.kairos/config.json`](configuration.es.md):

```json
{ "schema": 1, "journal": { "replay": { "budget_ms": 2000 } } }
```

### El cliente muestra un error de `kairos-mem.mjs` o `Cannot find module`

Los hooks que escribió `setup --client` apuntan a un fichero o a un Node que ya no está, por ejemplo tras desinstalar la CLI o cambiar la versión de Node. Ejecuta `setup` otra vez, o quita esos hooks a mano:

```sh
kairos-mem setup --client claude --yes
```

### `the local memory store is busy; try again`

Otro proceso está escribiendo. Inténtalo en unos segundos. Si sigue, consulta el aviso `Cerrojo antiguo` [más abajo](#proyecto-y-memoria).

### `login` no termina

| Mensaje o síntoma | Remedio |
|---|---|
| No se abre el navegador | Copia la dirección que aparece en la terminal |
| El equipo no tiene navegador, o estás conectado por SSH | `kairos-mem login --device` |
| `could not listen on 127.0.0.1 or [::1]…` | `kairos-mem login --device` |
| `the login was not completed in 10 minutes` | Repítelo |
| `this Kairos server does not offer the login of kairos-mem: …` | Comprueba que `--url` es la dirección exacta. Si lo es, el servidor es anterior a Kairos 0.7.0, o quien lo administra no ha puesto `MEMORY_PUBLIC_URL`. La memoria local funciona sin él. Mira [Sincronizar con Kairos](sync.es.md) |
| `Kairos could not be reached` | Revisa la dirección y la red |
| `not connected to Kairos: …` | kairos-mem no se conectó ni envió nada: el nombre del servidor lleva a una dirección donde no puede estar Kairos, o `localhost` no es tu equipo. Revisa la `url`, el fichero `hosts` y el DNS, también el de la VPN. Mira [A qué servidor se conecta](privacy.es.md#a-qué-servidor-se-conecta) |
| `Kairos answered with a redirect (CÓDIGO): check --url…` | Usa la dirección final, normalmente con `https`. Si el proyecto está enlazado con la otra, enlázalo de nuevo: `kairos-mem setup --url <dirección final> --project <id> --yes` |
| `this Kairos server says that its address is A, not B: …` | Usa A. Si el proyecto está enlazado con B, enlázalo de nuevo: `kairos-mem setup --url A --project <id> --yes`. Si A está mal, quien administra Kairos tiene que corregir `MEMORY_PUBLIC_URL` |
| `this Kairos server gives an address of another server for its login…` | No sigas, y avisa a quien administra Kairos. No se ha enviado nada |
| `this Kairos server does not offer the login with a code…`, o `…with a browser…` | Usa la forma que indica el mensaje |
| `the server does not accept this resource: check --url` | Usa la dirección exacta de Kairos |
| `cannot protect the token file (…)` | En Windows, comprueba que puedes cambiar los permisos de `%USERPROFILE%\.kairos\tokens` |

### `setup --client` no quiere editar un fichero

| Mensaje | Remedio |
|---|---|
| `… is not plain JSON…` | El fichero tiene comentarios o un error. Añade la entrada a mano |
| `… already has … with other settings: review it or pass --replace` | Hay otro servidor llamado `kairos`. Revísalo, y usa `--replace` si quieres sustituirlo |
| `… sets mcp_servers in a form kairos-mem does not edit…` | Añade `[mcp_servers.kairos]` a mano en `config.toml` |

## Avisos de `doctor`

Están aquí en español; `doctor` los escribe en [tu idioma](configuration.es.md#el-idioma). Las mayúsculas representan las partes que cambian.

### Instalación

| Aviso | Causa | Remedio |
|---|---|---|
| `kairos-mem no se encuentra para otros plugins: …` | No ha empezado ninguna sesión con el plugin y la CLI no está en el `PATH` | Abre una sesión, o instala la CLI. Sin otros plugins, puedes ignorarlo |
| `~/.kairos/install.json apunta a instalaciones que ya no existen: …` | Se borraron las copias anotadas | Abre una sesión con el plugin instalado |
| `~/.kairos/install.json es de la versión X: …` | La anotación es de una versión anterior | Nada: la sesión siguiente lo actualiza |
| `key_file_synced: RUTA está en una carpeta sincronizada. …` | Los datos privados o el token están en OneDrive, Dropbox, Google Drive o iCloud | Saca esa carpeta de la sincronización, o muévela con [`LOCALAPPDATA` o `XDG_STATE_HOME`](configuration.es.md#para-mover-carpetas) |

### Proyecto y memoria

| Aviso | Causa | Remedio |
|---|---|---|
| `fuera de un repositorio git y sin .kairos/project.json: no se captura nada aquí` | La carpeta no es un proyecto | Entra en el repositorio |
| `.kairos/project.json no es válido (MOTIVO): …` | JSON inválido, o sin `schema`, `url` o `project_id` | Corrígelo. Mientras tanto no se captura nada |
| `no se pudo leer la memoria local (MOTIVO)` | Suele venir con el anterior. Si no, el disco o los permisos | Corrige el motivo que indica |
| `custom-agents también está capturando sesiones en este proyecto: …` | Dos plugins capturan a la vez | Pon `"sesion": {"journal": false, "captura": false}` en `.claude/dev.json`. El aviso puede durar 24 horas |
| `Cerrojo antiguo en FICHERO. …` | Un proceso murió mientras escribía, o una sincronización dejó de renovar su cerrojo hace 5 minutos | Repite la operación: el cerrojo se recupera solo |
| `Cerrojo dañado: FICHERO no es un fichero. …` | Hay una carpeta o un enlace donde debería estar el cerrojo. `sync` falla con `the sync of this project cannot be locked (…)` | Borra esa ruta a mano |
| `forgotten.jsonl: N línea(s) ilegible(s), …` | La lista de borrados pendientes está dañada | Los demás borrados siguen. Borra esas entradas en el portal de Kairos, y después las líneas dañadas del fichero |

### Sesión con Kairos

| Aviso | Causa | Remedio |
|---|---|---|
| `sin sesión con URL: …` | No has iniciado sesión | `kairos-mem login`. Si solo quieres memoria local, ignóralo |
| `token caducado: …` | La sesión caducó | `kairos-mem login` |
| `el token caduca el FECHA: …` | Quedan 14 días o menos | `kairos-mem login` |
| `the stored token is readable by other users; …` | Los permisos del fichero del token son demasiado abiertos | `kairos-mem login` escribe uno nuevo |
| `cannot read the stored token (CÓDIGO); …` | Permisos de la carpeta | Revisa `~/.kairos/tokens` e inicia sesión |
| `KAIROS_MEM_TOKEN and KAIROS_MEM_RESOURCE go together` | Solo está puesta una de las dos variables | Pon las dos, o ninguna |
| `KAIROS_MEM_RESOURCE is not an http(s) URL` | Dirección incorrecta | Corrígela |
| `KAIROS_MEM_RESOURCE is not the Kairos instance of the project; nothing was sent` | La credencial es de otro servidor | Usa la del proyecto |

### Sincronización

| Aviso | Causa | Remedio |
|---|---|---|
| `Kairos: MOTIVO. Activa la captura del proyecto en Kairos. …` | El proyecto tiene la captura apagada en Kairos | Pide a quien lo administra que la active. Las entradas esperan |
| `N entrada(s) rechazada(s) por Kairos: MOTIVO. …` | Kairos las rechazó de forma definitiva | Corrige el motivo y ejecuta `kairos-mem sync --retry-rejected` |
| `N conflicto(s) de sincronización: …` | Cambiaron aquí y en el portal | [Resuélvelos](sync.es.md#conflictos) |
| `la última sincronización se detuvo (CÓDIGO): …` | Falló la red, el servidor o la sesión | Con `expired`, `not_logged_in` o `insufficient_scope`, ejecuta `kairos-mem login`; con el último, dale escritura en el proyecto. Con otro código se reintenta sola |
| `N edición(es) con estado unknown. …` | Kairos no encuentra esas entradas o no te deja verlas | Revisa el permiso `read`, inicia sesión y sincroniza. Si la entrada nunca llegó a subir, otra persona u otro equipo ya usa su `source`: guárdala con otro |
| `N edición(es) pendiente(s). Kairos no puede devolver su estado: …` | La entrada es demasiado grande para la respuesta del servidor | Actualiza el servidor de Kairos, o resuélvelo en el portal |
| `Falta permiso de lectura en el proyecto o en el token. …` | No se pueden comprobar las ediciones de entradas ya subidas | Pide `read` en el proyecto e inicia sesión |

### Cola

| Aviso | Causa | Remedio |
|---|---|---|
| `N cierre(s) sin capturar por atasco de E/S — …` | Al hook del cierre se le acabó el tiempo | `kairos-mem memory journal replay`. Si se cerró hace menos de 5 segundos, espera un momento |
| `N sesión(es) huérfana(s) — …` | Terminaron sin un cierre | `kairos-mem memory journal recover`, o abre una sesión |
| `N item(s) en backoff hasta FECHA — …` | Fallaron y esperan al próximo intento | `kairos-mem memory journal replay --retry-now` |
| `N en dead-letter (último: CAUSA) — …` | Fallaron 3 veces o no son válidos | Corrige la causa y ejecuta `kairos-mem memory journal replay --retry-dead-letter`. Para renunciar a ellos, [`purge`](cli.es.md#memory-journal-purge) |
| `N en processing/ (…) — …` | Otro proceso está en ello, o se cortó | Si sigue tras 10 minutos, `kairos-mem memory journal replay` |
| `N pendiente(s) inválido(s) de captura — …` | Un fichero a medio escribir | `kairos-mem memory journal replay` lo aparta |
| `N pendiente(s) en cuarentena — …` | Ficheros ya apartados | Borra los ficheros `*.invalido` de `journal/<proyecto>/pending/` en la [carpeta de estado](privacy.es.md#dónde-están-los-ficheros) |
| `fsync degradado (durabilidad): …` | El disco no confirmó una escritura | Revisa el disco y los permisos. Después borra `.durabilidad-degradada` en `journal/<proyecto>/queue/`: el aviso no se quita solo |
| `os.utime degradado al reclamar (reclamacion): …` | El sistema de ficheros no deja cambiar fechas, como en algunas unidades de red | Usa un disco local. Después borra `.reclamacion-degradada` en la misma carpeta |

### Solo con `--online`

| Aviso | Causa | Remedio |
|---|---|---|
| `el proyecto ID tiene la captura apagada en Kairos y no admite entradas: …` | Es el valor por defecto de un proyecto nuevo | Quien lo administra la activa en el portal |
| `no tienes permiso de escritura en ID: …` | Tu usuario o tu token solo pueden leer | Pide el permiso, o `kairos-mem login --scope write` |
| `el token no llega al proyecto ID: …` | No lo marcaste en la página de consentimiento, o perdiste el acceso | `kairos-mem login`, y márcalo |
| `Kairos rechaza el token (caducado o revocado): …` | El servidor ya no lo acepta | `kairos-mem login` |
| `no se pudo consultar /v1/auth/me (CÓDIGO)` | El servidor no responde, o la dirección no es la de Kairos | Revisa la `url` y la red |
| `el MCP de Kairos no responde (CÓDIGO)` | Lo mismo, en la ruta `/mcp` | Revisa el servidor o el proxy |
| `not connected to Kairos: …` | El nombre del servidor lleva a una dirección que kairos-mem rechaza | Revisa la `url`, el fichero `hosts` y el DNS. Mira [A qué servidor se conecta](privacy.es.md#a-qué-servidor-se-conecta) |

Una línea que empieza por `info:` no es un aviso. `El servidor no devuelve el estado de curación…` quiere decir que la versión del servidor no devuelve los cambios del portal; subir sí funciona. `no se ve el MCP de URL en: CLIENTES…` quiere decir que el agente no tiene las herramientas de Kairos en esos clientes: [regístralo](sync.es.md#las-herramientas-de-kairos-en-el-agente-mcp). Puedes ignorarlo si no las quieres, o si el cliente recibe el MCP de otro sitio, por ejemplo de otro plugin.

## Si sigue sin resolverse

Abre una [incidencia](https://github.com/daycry/kairos-mem/issues) con la salida de `kairos-mem doctor --online`. Nunca lleva el token, pero sí rutas, la dirección del servidor y el id del proyecto: quita lo que no quieras publicar.
