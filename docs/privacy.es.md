[English](privacy.md)

# Privacidad

kairos-mem trabaja en tu equipo. No tiene telemetría. Solo habla con el servidor de Kairos que configures, y solo si enlazas el proyecto e inicias sesión. La única excepción es el [resumen con IA](configuration.es.md#resumen-con-ia), que viene apagado.

## Qué se captura y qué no

| Se guarda | No se guarda |
|---|---|
| Frases de tus mensajes con una decisión o un pendiente: hasta 8 de cada por sesión, de 200 caracteres | El resto de tus mensajes |
| El comienzo de la última respuesta del agente: su primer párrafo, hasta 300 caracteres | El resto de sus respuestas |
| Número de mensajes, fecha, cliente e id de la sesión | El razonamiento del modelo |
| Rutas de hasta 10 ficheros, cambiados o confirmados | El contenido de tus ficheros |
| Asunto e id corto de hasta 10 commits hechos en el repositorio con la sesión abierta | El resto del mensaje del commit y sus cambios |
| Ruta de la carpeta de trabajo y de la transcripción del cliente | El contenido de la transcripción: nunca se abre |
| Lo que guardas con `memory save` | Lo que hacen las herramientas del agente |
| | Los mensajes que el modelo escribe a sus subagentes |

Las frases y el comienzo de esa respuesta son **citas literales**. Están en el almacén local, y van a Kairos si sincronizas. Para no guardar nada de las respuestas, escribe `"journal": { "result": false }` en [cualquiera de los dos ficheros de ajustes](configuration.es.md#claves-para-los-dos-ficheros).

El [resumen con IA](configuration.es.md#resumen-con-ia), apagado por defecto, guarda más durante un tiempo: consulta [sus textos](#los-textos-del-resumen-con-ia).

## Redacción de secretos

Antes de escribir en el disco, el texto pasa por un filtro que sustituye los secretos por `[REDACTED]`. Busca formatos conocidos, por ejemplo:

- valores con nombre de secreto: `password=…`, `api_key: …`, `clave: …`, `contraseña: …`, también con formato de Markdown (`**password:** …`) o en una lista bajo el nombre;
- tokens de acceso, también los de `kairos-mem login`, el token de un enlace de invitación de Kairos, secretos de cliente OAuth de Google y cadenas que parecen aleatorias;
- claves privadas, credenciales en direcciones y en comandos como `curl`, `mysql` o `docker login`.

Se aplica otra vez antes de enviar a Kairos, y al mostrar resultados.

Cuando una versión nueva de kairos-mem trae otro filtro, lo que ya está guardado pasa también por él. Lo lanzan los hooks en segundo plano, y también `kairos-mem sync`. El fichero se escribe otra vez sin el texto antiguo.

- `kairos-mem doctor` dice durante 30 días qué entradas tenían algo que parece un secreto; `kairos-mem doctor --json` las da siempre todas, en `memory.cleaned`. **Cambia esos secretos**: estuvieron en tu disco.
- Si la entrada estaba en Kairos, su texto limpio sube como versión nueva. La anterior sigue en el historial de Kairos y en sus copias de seguridad. El texto limpio no sustituye al vigente si alguien lo cambió allí, o si tu sesión no puede hacerlo, por ejemplo porque la entrada está validada y no puedes validar: `doctor` lo dice cuando ese texto puede tener aún el secreto.
- Lo que el filtro oculte por error no se puede recuperar.
- No limpia: una entrada cuya subida se cortó, hasta que termine esa subida; un campo cuyo texto el filtro no puede analizar, que sigue en el fichero y que `doctor` nombra; nada, mientras `entries.jsonl` tenga una línea dañada; ni los registros de sesión y la cola de `journal/`, que se borran a los 30 días.

Si el filtro no puede analizar un texto, lo sustituye entero.

**Ningún filtro lo detecta todo.** Una contraseña en una frase corriente, en una tabla o bajo un encabezado puede pasar. No escribas secretos en un mensaje. Si alguno se guarda, [olvida la entrada](#borrar-una-entrada) y cambia el secreto.

## La etiqueta `<private>`

| Dónde la escribes | Qué pasa |
|---|---|
| En un mensaje | El mensaje **entero** no se captura, ni ninguna respuesta del agente desde ahí en esa sesión, porque podría repetirlo. Tus demás mensajes sí |
| En una respuesta del agente | Esa respuesta no se captura |
| En `memory save` o `memory correct` | Se quita el bloque. Sin etiqueta de cierre, se quita todo lo que sigue |

```text
<private>The client is Example Ltd.</private> We decided to use SQLite.
```

De este mensaje no se captura nada. La etiqueta solo afecta a kairos-mem: el cliente y el modelo siguen recibiendo el texto.

## Dónde están los ficheros

Carpeta de estado: `%LOCALAPPDATA%\kairos-mem` en Windows; `$XDG_STATE_HOME/kairos-mem` o `~/.local/state/kairos-mem` en Linux y macOS.

| Lugar | Qué tiene |
|---|---|
| `store/<proyecto>/` | La memoria: `entries.jsonl`, su índice y el estado de la sincronización. En `usage.json`, las [cuentas de uso](#las-cuentas-de-uso). En `team.json`, las [memorias validadas del equipo](#las-memorias-del-equipo) |
| `journal/<proyecto>/` | Registros de sesión, cierres pendientes y la cola. En `texts/`, los [textos del resumen con IA](#los-textos-del-resumen-con-ia) |
| `sessions/` | Ficheros vacíos cuyo nombre es un hash del id de la sesión |
| `private/` | Igual, para las sesiones con un mensaje `<private>`. Cada uno se borra a los 45 días |
| `cursor/` | Ficheros vacíos cuyo nombre es un hash de un evento de Cursor. Cada uno se borra pasado un día, en el siguiente inicio de sesión o mensaje en Cursor |
| `auth-me/` | Permisos de tu token en Kairos. Ni el token ni tu nombre |
| `~/.kairos/tokens/` | El token de `kairos-mem login` |
| `~/.kairos/install.json` | Dónde está instalado kairos-mem |
| `~/.kairos/config.json` | Tus ajustes, si lo creaste |

`<proyecto>` es `<project_id>--<código>` con enlace, o `local-<código>` sin él. `meta.json`, en cada carpeta de `store/`, dice qué proyecto es.

### Permisos

En Linux y macOS, los ficheros de la memoria, la cola y el token son solo para tu usuario (`0600`). En Windows, el fichero del token recibe un permiso solo para tu usuario; los demás heredan los de tu carpeta de perfil. Si otros usuarios pueden leer el token, kairos-mem no lo usa y pide iniciar sesión otra vez.

Los ficheros **no están cifrados**. Quien pueda leer los ficheros de tu usuario puede leer la memoria. Si la carpeta de estado o `~/.kairos/tokens` está en una carpeta sincronizada, como OneDrive o Dropbox, `doctor` te avisa.

## Qué va a Kairos, y cuándo

Hacen falta tres cosas: una `url` y un `project_id` en `.kairos/project.json`, y una sesión iniciada (o una credencial de CI). Entonces:

| Qué | Cuándo |
|---|---|
| Entradas de sesión: decisiones, pendientes, comienzo de la última respuesta del agente, asuntos de los commits, rutas de ficheros, fechas, cliente, id de la sesión y avisos | Al empezar y terminar una sesión, o con `kairos-mem sync` |
| Entradas de `memory save`: título, cuerpo, categoría, etiquetas, referencias y relaciones | Igual |
| Borrado de una entrada ya subida, sin su texto | Igual |
| Identificadores de entradas, para preguntar por su estado | Igual |
| [Cuentas de uso](#las-cuentas-de-uso) de las entradas que ya están en Kairos: su identificador allí, el día, y cuántas veces se entregó y se nombró cada una | Con la sincronización, solo a un Kairos que dice que las admite |
| Texto de una búsqueda | Solo con `--scope all` o `--scope server` |
| El plugin y el id que `memory save` recibió como `source`, y su id de sesión | Con la entrada |
| Iniciativa y tareas de una sesión, si las añade un enriquecedor de otro plugin | Con la entrada |
| Lo que pasas a `kairos-mem call` | Cuando lo ejecutas. **Se envía tal cual, sin redacción** |

Usa HTTPS si tu `url` empieza por `https://`. Con `http://`, el token y la memoria viajan sin cifrar: úsalo solo en tu propio equipo. Con cualquier otra dirección que empiece por `http://`, `login` y `doctor` te avisan.

### A qué servidor se conecta

Antes de cada conexión, kairos-mem comprueba las direcciones a las que lleva el nombre de tu `url`, y se conecta a una de esas mismas direcciones:

- No se conecta a una dirección de enlace local (`169.254.x.x`, `fe80::…`) ni a la de metadatos de una nube. Las nubes las usan para dar las credenciales de una máquina, y ahí no hay ningún Kairos. Si el nombre tiene además otras direcciones, usa solo esas. Un Kairos de tu red privada funciona.
- Con `http://localhost`, o un nombre que termina en `.localhost`, solo se conecta a tu propio equipo.
- No sigue redirecciones, así que el token no va a otro servidor.

Si se niega, no envía nada, y lo que esperaba para subir se queda para la siguiente sincronización. Estas comprobaciones son para las conexiones de kairos-mem: el cliente que usa [las herramientas de Kairos](sync.es.md#las-herramientas-de-kairos-en-el-agente-mcp) se conecta por su cuenta. Si Node usa un proxy de tu sistema (`NODE_USE_ENV_PROXY`), el nombre lo resuelve el proxy, y las dos primeras solo se comprueban con una dirección escrita con números.

La memoria que ya tenías también sube, una vez que enlazas el proyecto. Revísala antes con `kairos-mem memory search`.

### Los textos del resumen con IA

Con [`journal.ai_summary`](configuration.es.md#resumen-con-ia) encendido, y solo entonces, tus mensajes y las respuestas finales del agente en Claude Code van a **Anthropic**, a través de tu `claude`, también sin un proyecto enlazado. No van a Kairos: lo que sube es el resumen, como parte de la entrada.

Hasta que se hace el resumen, están en `journal/<proyecto>/texts/`, sin los secretos que conoce el filtro. Lo que lleva `<private>` no está ahí. Se borran:

- cuando el resumen está hecho, o tras 3 intentos;
- en el siguiente inicio de sesión en el proyecto, si apagaste ahí el resumen o la captura;
- los de todos tus proyectos en el siguiente inicio de sesión en cualquiera de ellos, si apagaste el resumen en tu fichero de usuario;
- con la sesión, si no deja entrada, o si [olvidas su entrada](#borrar-una-entrada) antes del resumen;
- tras 7 días sin cambios, en el siguiente inicio de sesión en cualquier proyecto.

`resumen-ia.json`, junto a esa carpeta, guarda cuántos resúmenes se han hecho, lo que han costado, el último error, y los id y los intentos de las sesiones que esperan. No tiene texto de las sesiones.

### Las cuentas de uso

kairos-mem cuenta cuánto se usa cada memoria, en tu equipo y también sin cuenta:

- **entregada**: el contexto del inicio la llevaba. Una vez por sesión y día;
- **nombrada**: la última respuesta del agente lleva su id. Una vez por sesión y día;
- **abierta**: tú o el agente ejecutasteis `memory show`. Una vez al día. Esta cuenta nunca sale de tu equipo.

`usage.json`, en la carpeta del almacén, solo tiene ids, días y números. No tiene la pregunta, la respuesta ni el título. Para contar una vez por sesión guarda un hash del id de la sesión. Ese hash, a partir del día siguiente, y los días de hace más de 30 se borran la próxima vez que se cuente o se envíe algo en el proyecto.

A Kairos va, por cada memoria y día, su identificador allí y los dos números. No se miran las respuestas con `<private>` ni las de los subagentes. Con `capture` en `off` no se cuenta ni se envía nada.

[`memory forget`](#borrar-una-entrada) borra también las cuentas de la entrada, incluidas las que esperaban para subir. Si en ese momento no se puede cambiar `usage.json`, la entrada se borra igual, y el comando dice en qué fichero quedan su id y sus números. Los números que Kairos ya tiene se quedan allí, sin ningún texto, hasta que se borre el proyecto o un administrador borre para siempre el texto de la entrada.

Estos cambios se quedan en tu equipo: `promote`, `supersede`, `dedupe` y el área y los ficheros de una entrada de `memory save`.

## Las memorias del equipo

Si el proyecto está enlazado con Kairos y tiene el contexto activado, cada sincronización trae las memorias del proyecto que están validadas en Kairos y no están en este equipo. Por eso **hay texto de otras personas en tu equipo**, y texto tuyo en los suyos, si pueden leer el proyecto. También puede ser tuyo, de otro ordenador.

- `team.json`, en la carpeta del almacén, tiene como mucho 30: el id en Kairos, el tipo, el título, la fecha y los primeros 300 caracteres, ya pasados por el filtro de secretos. No está cifrado, como el resto.
- No son entradas tuyas: no se suben, no se exportan y `memory search` no las encuentra.
- Cada sincronización completa sustituye la lista. Lo que en Kairos deja de estar validado, se sustituye, se archiva o se borra sigue aquí **hasta la siguiente sincronización**.
- La copia se borra al cerrar la sesión, al enlazar el proyecto con otro, cuando la sesión caduca, al desactivar el contexto y cuando Kairos dice que ya no tienes acceso. El cierre de sesión y `setup` la borran en el momento. Un enlace cambiado de otra forma se ve en la siguiente sincronización, o en la siguiente sesión si las carpetas están en la misma unidad. Lo demás se ve en la siguiente sesión o sincronización **de ese proyecto**: sin conexión para ver que perdiste el acceso, o si kairos-mem no se vuelve a usar en el proyecto, la copia se queda. Entonces, borra `team.json` a mano.
- `memory forget <id> --confirm` quita una de este equipo para siempre. Conserva su id para que no vuelva. En Kairos sigue.
- En un proyecto enlazado, `team.json` también conserva los ids de las entradas tuyas que olvidas, salvo las sesiones, por lo mismo y también con el contexto desactivado. Son ids sin ningún texto, 3000 como mucho: los más antiguos salen primero.

## Copiar la memoria a un fichero

`kairos-mem memory export --out <fichero>` escribe toda la memoria del proyecto **sin cifrar**. Guárdalo como guardarías el almacén. Lo que borres después sigue en la copia, y al importarla vuelve.

## Borrar una entrada

```sh
kairos-mem memory forget <id> --confirm
```

Reescribe el almacén sin ninguna versión de su texto, y borra sus [cuentas de uso](#las-cuentas-de-uso). Si la entrada estaba en Kairos, la siguiente sincronización la borra allí. Kairos deja de mostrarla, pero conserva sus versiones hasta que se borre el proyecto: si tenía un secreto, cámbialo. Para hacerlo ahora:

```sh
kairos-mem sync
```

Si la sesión sigue en marcha, sus próximos mensajes crean una entrada nueva.

## Borrarlo todo

Sigue el orden: el token hace falta para borrar en Kairos.

1. **En Kairos**, si sincronizaste. Olvida las entradas una a una y ejecuta `kairos-mem sync`, o bórralas en el portal. Borrar las carpetas locales no borra nada en el servidor.
2. Cierra la sesión con Kairos. Revoca el token y lo borra del equipo:

   ```sh
   kairos-mem logout
   ```

3. [Desinstala](getting-started.es.md) el plugin, o quita los hooks del cliente.
4. Borra la carpeta de estado.

   Linux y macOS:

   ```sh
   rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/kairos-mem"
   ```

   Windows, en PowerShell:

   ```powershell
   Remove-Item -Recurse -Force "$env:LOCALAPPDATA\kairos-mem"
   ```

5. Borra `~/.kairos`. Otros plugins pueden haber registrado enriquecedores en `~/.kairos/enrichers`.
6. Borra `.kairos/project.json` en cada proyecto, y las copias `*.kairos-mem-*.bak` que hay junto a la configuración de tus clientes.

Para borrar un solo proyecto, busca su carpeta con `meta.json`, y bórrala en `store/` y en `journal/`.
