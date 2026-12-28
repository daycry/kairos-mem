[English](CHANGELOG.md)

# Historial de cambios

## 1.14.1

- **OpenCode en un equipo lento: más tiempo para tener lista la última sesión.** El inicio de una sesión tiene hasta 1 segundo, en vez de 300 ms, para procesar los cierres pendientes; cuando se agotaba, la última sesión llegaba una sesión más tarde. Solo lo notas si hay algo pendiente y el equipo va lento. Si tienes puesto `journal.replay.budget_ms`, sigue contando tu valor. En los demás clientes no cambia nada.

## 1.14.0

- **OpenCode: solo la versión 2.** El adaptador para OpenCode 1, que nunca se probó, ya no está. Si aún usas OpenCode 1, quédate en kairos-mem 1.13.1 o quita kairos-mem de `plugin` en `opencode.json`. En OpenCode 2 no cambia nada, y `setup` sigue entendiendo las claves de la versión 1 en una configuración que lea OpenCode 2.
- **Probado con OpenCode 2.6.7** en cada cambio; hasta ahora, con la 2.0.12.

## 1.13.1

- **Corregido: una sesión con muchos datos no se guardaba.** Con más de 32 KB de datos, por ejemplo con 50 tareas cambiadas y títulos largos, el cierre fallaba y no se guardaba nada de la sesión. Ahora se guarda sin una parte de sus listas más largas, y lo dice en sus avisos; las decisiones y los pendientes se conservan siempre. Si tienes un cierre que falló por esto, `kairos-mem memory journal replay --retry-dead-letter` lo recupera.
- **Corregido: una entrada demasiado grande detenía la importación del journal de custom-agents.** Ahora se recorta igual, y una entrada que aun así no se puede guardar aparece entre las ilegibles y la importación sigue.

## 1.13.0

- **Comprueba a qué servidor se conecta.** kairos-mem ya no se conecta a una dirección de enlace local ni a la de metadatos de una nube, sea cual sea el nombre que lleve allí, y `http://localhost` es solo tu propio equipo. Se conecta a la misma dirección que comprobó. Un Kairos de una red privada funciona como antes. Mira [A qué servidor se conecta](docs/privacy.es.md#a-qué-servidor-se-conecta).

## 1.12.0

- **Revisar lo que ya no se usa**: `kairos-mem memory review` lista las memorias que Kairos propone archivar o volver a mirar, y `accept`, `snooze` y `reject` anotan lo que decides. El agente puede listarlas y explicarlas; decides tú. Necesita Kairos 0.12.0 o posterior. Ver [memory review](docs/cli.es.md#memory-review).
- **Lo que se archiva en Kairos se oculta también aquí**, en el contexto y en la búsqueda, y vuelve cuando se desarchiva.
- **Lo que se recupera en Kairos vuelve aquí** en la siguiente sincronización. Hasta ahora, un borrado allí era definitivo en este equipo. Lo que borraste aquí con `memory forget` no vuelve.
- **Se conservan las etiquetas y la categoría que cambian en Kairos.** Las etiquetas que se añadieron o quitaron allí, como la marca de una regla, se quedan cuando la entrada vuelve a subir desde aquí, junto con las que cambies aquí. También su categoría; si además la cambiaste aquí, es un conflicto que decides tú. Ver [Etiquetas y categoría](docs/sync.es.md#etiquetas-y-categoría).
- Corregido: Kairos rechazaba todas las sesiones capturadas de un cliente, porque subían con campos que Kairos no admite. A las memorias que guardas no les afectaba. Ahora las sesiones suben solo con lo que admite, y las que se rechazaron por esto suben solas en la siguiente sincronización.

## 1.11.1

- Corregido: una sincronización solo sustituye un texto de Kairos cuando es el que subió desde este equipo. Cualquier otro texto se queda allí y, si además cambiaste la entrada aquí, es un conflicto que decides tú. Lo mismo vale para los borrados: otro texto se queda allí y el borrado espera. Actualiza a esta versión. Ver [Conflictos](docs/sync.es.md#conflictos).

## 1.11.0

- **El contexto al empezar es un índice**: la línea de cada sesión y de cada memoria validada dice su estado, su fecha, su id y cuántos tokens cuesta más o menos abrirla con `kairos-mem memory show <id>`. El límite sigue en 4.000 caracteres.
- **El contexto vuelve después de `/clear` y de compactar** en Claude Code y en Codex. En OpenCode no se perdía. Cursor no da un momento para añadirlo después de compactar. Ver [Contexto al empezar](docs/how-it-works.es.md#contexto-al-empezar).
- **Cuenta cuánto se usa cada memoria**: entregada en el contexto, nombrada en una respuesta y abierta. `kairos-mem doctor` lo muestra. Solo guarda ids, días y números, y ahora el contexto pide al agente que nombre el id de la memoria que usa. Las dos primeras cuentas suben a Kairos 0.11.0 o posterior. Ver [Las cuentas de uso](docs/privacy.es.md#las-cuentas-de-uso).
- **Lo que validó tu equipo llega a tu agente**: cada sincronización trae una copia de las memorias validadas más nuevas del proyecto que no están en tu equipo, hasta 30 con 300 caracteres cada una, y el contexto al empezar muestra unas pocas, marcadas con `equipo`. La copia se sustituye en cada sincronización y se borra al cerrar la sesión o al perder el acceso. Necesita un proyecto enlazado con Kairos 0.7.0 o posterior. Ver [Las memorias del equipo](docs/privacy.es.md#las-memorias-del-equipo).
- Corregido: `kairos-mem memory show` no abría el id de una sesión que daba el contexto. Ahora abre todos los ids del contexto.

## 1.10.1

- Corregido: Kairos rechazaba todas las memorias que marcabas con `memory validate` (las sesiones no), porque subían sin la prueba que pide Kairos. Ahora suben con ella. Las rechazadas por esto suben solas en la siguiente sincronización, también si su subida se cortó; si no se puede saber qué tiene Kairos, queda un conflicto para que decidas. Tu sesión o tu clave necesita el permiso `validate` en el proyecto; si falta, `kairos-mem doctor` lo dice.
- Corregido: `kairos-mem sync --retry-rejected` podía enviar una memoria sobre un texto que alguien había cambiado mientras tanto en Kairos. Ahora el texto de allí se queda, o es un conflicto que decides tú.

## 1.10.0

- **El filtro de secretos lee los nombres con formato de Markdown**, como `**password:** …`, con su valor en la misma línea, en una lista o en un bloque de código. También lee un valor debajo de las anclas y las etiquetas de YAML. Son las reglas de Kairos 0.10.0. «clave» y «contraseña» también pueden llevar formato de Markdown, con su valor en la misma línea, en una lista o en un bloque de código. Después de actualizar, lo que ya está guardado pasa por el filtro nuevo. Las reglas y sus límites están en [Privacidad](docs/privacy.es.md#redacción-de-secretos).
- `kairos-mem call --expect-resource URL`, para otros plugins: la llamada solo se envía si el proyecto está enlazado con ese Kairos.
- Probado contra el Kairos 0.10.0 real, también con un texto que un administrador borró allí para siempre.

## 1.9.1

- El filtro de secretos tarda mucho menos con algunos textos largos. Oculta lo mismo que en la 1.9.0.
- Probado contra el Kairos 0.9.0 real.

## 1.9.0

- **Cada sesión guarda su resultado.** kairos-mem guarda el primer párrafo de la última respuesta del agente, hasta 300 caracteres y sin los secretos que conoce el filtro, y se lo da a la sesión siguiente. Tus mensajes son muchas veces un «sí» o un «continúa», así que lo que se hizo no estaba en la memoria. No pregunta a ningún modelo ni gasta tokens al guardarlo. Va a Kairos con la entrada si el proyecto está enlazado. Para apagarlo: `"journal": { "result": false }`.
- Después de un mensaje `<private>` no se guarda ninguna respuesta de esa sesión.
- Hay un hook nuevo, `Stop` (`afterAgentResponse` en Cursor). Con el plugin no haces nada en Claude Code; en **Codex**, apruébalo con `/hooks`. Si instalaste con `setup --client`, ejecútalo otra vez.
- **El resumen con IA, apagado por defecto, es otro.** Para las sesiones de Claude Code, un proceso de fondo pregunta a `claude` qué se hizo, qué se decidió y qué queda. Ahora envía a Anthropic tus mensajes y las respuestas finales del agente, y los guarda en tu disco hasta que el resumen está hecho. Funciona con la sesión iniciada de tu `claude`, sin clave de API. Lo enciendes con `"haiku"` o `"sonnet"` en `~/.kairos/config.json`; un proyecto solo puede apagarlo. **`"ai_summary": true` ya no enciende nada**, y `doctor` lo dice.
- Corregido: si un texto terminaba con una línea de comentario bajo un nombre como `Password:`, el filtro podía ocultar elementos de una lista anterior, o el texto entero.

## 1.8.0

- **Seguridad.** Cuando cambia el filtro de secretos, lo ya guardado pasa por el nuevo, en el proceso de fondo que lanzan los hooks o al sincronizar. Hasta ahora, un secreto de un formato que entonces no se conocía solo se ocultaba al mostrarlo y al enviarlo, y seguía en `entries.jsonl`. Si la entrada estaba en Kairos, su texto limpio sube como versión nueva, salvo que alguien la cambiara allí o que tu sesión no pueda sustituirla; Kairos conserva las anteriores en su historial. `kairos-mem doctor` dice qué entradas tenían alguno, y en cuáles el texto vigente de Kairos puede tenerlo aún: cambia esos secretos.
- Una subida que se cortó y que Kairos rechazó después ya no guarda su texto entero junto a la entrada, y un borrado en espera oculta los secretos de su `source`.
- `kairos-mem setup --client claude,codex` funciona en PowerShell, que convertía la lista en otra.
- La guía para actualizar desde el 0.4.x pide desconectar el 0.4 de todos tus proyectos antes de instalar el plugin: en los que queden, cada sesión llegaría dos veces a Kairos.

## 1.7.0

- `kairos-mem doctor` dice en qué clientes no ve el MCP de tu Kairos. El plugin captura sin él, pero el agente no tiene las herramientas de Kairos.
- La guía para actualizar desde el 0.4.x dice cómo vaciar las capturas en `failed` antes de desconectarlo, que el MCP nuevo se registra a mano también con plugin, cómo tener el comando `kairos-mem` y dónde está la cola antigua. Con Codex, quita el 0.4 de todos tus proyectos antes de registrar el MCP nuevo: con los dos, Codex no arranca.
- `kairos-mem login` te recuerda que marques todos tus proyectos de ese Kairos: la sesión nueva sustituye a la anterior, y un proyecto que no marques deja de sincronizar hasta que vuelvas a iniciar sesión.

## 1.6.0

- Si Kairos no está disponible o está ocupado cuando sube una entrada, la entrada espera y sube después. Hasta ahora quedaba marcada como rechazada y necesitaba `--retry-rejected`; lo que ya esté marcado lo necesita una vez.
- Un borrado ya termina cuando se perdió su respuesta, cuando la entrada ya estaba borrada en el portal, y cuando su última subida se cortó antes de que la olvidaras. Hasta ahora Kairos podía rechazarlo por conflicto en cada sincronización y, en el último caso, el texto podía seguir en Kairos.
- Si olvidas una entrada cuya subida se cortó, y otra persona había subido el mismo `source`, la suya no se borra. Hace falta una sesión que pueda leer el proyecto.
- kairos-mem lee el código estable que da Kairos desde la 0.8.0 cuando rechaza una herramienta. Con Kairos 0.7.0 sigue leyendo el texto.

## 1.5.1

- **Seguridad, Windows.** kairos-mem lanzaba `git`, y `kairos-mem login` lanzaba `explorer.exe`, por su nombre. Windows busca primero en la carpeta actual, así que un repositorio que trajera su propio `git.exe` o `explorer.exe` en la raíz podía ejecutarlo con tu usuario. Afecta a todas las versiones hasta la 1.5.0. Ahora solo se ejecutan los programas de Windows y los de las carpetas completas de tu `PATH`.
- **Seguridad.** Si un servidor, o una pasarela delante de él, repite tu credencial en un error o en un campo de su respuesta, kairos-mem ni la muestra ni la guarda. Hasta ahora, el `server_code` de un error podía llevarla a la salida.
- Un `kairos-mem login` que no puede guardar la sesión nueva la cierra en Kairos, o dice que tienes que revocarla en el portal. Hasta ahora seguía abierta sin que nadie lo supiera. En Windows, además, espera a quien esté leyendo el fichero.
- Dos inicios de sesión a la vez dejan una sola sesión abierta, y un `logout` nunca borra la sesión que un `login` acaba de guardar.
- La página del navegador dice cómo terminó el inicio de sesión. Hasta ahora decía que kairos-mem tenía acceso antes de saberlo.
- Una petición extraña al puerto del inicio de sesión ya no lo termina, y una conexión que el navegador deja abierta ya no mantiene el comando en marcha.
- `login` y `doctor` avisan cuando la dirección de Kairos es `http://` y no es de tu equipo.
- Los programas que lanza kairos-mem, como git o los enriquecedores de otros plugins, ya no reciben `KAIROS_MEM_TOKEN` ni `KAIROS_MEM_RESOURCE`.

## 1.5.0

- `kairos-mem login`, `sync` y `logout` funcionan con una versión publicada de Kairos: la mínima es la 0.7.0. La documentación ya no dice que haya que esperar.
- kairos-mem funciona en Cursor: `kairos-mem setup --client cursor --yes` registra sus hooks y, con el proyecto enlazado, el MCP de Kairos. Sigue la documentación de Cursor y aún no se ha ejecutado en uno real. [Cómo instalarlo](docs/getting-started.es.md#cursor).
- `setup --client all` incluye ahora Cursor, y crea `~/.cursor` si no lo tienes. Si un fichero de Cursor te necesita, lo dice y sigue con los demás clientes.
- Un `kairos-mem login` nuevo revoca en Kairos la sesión a la que sustituye. Hasta ahora seguía abierta hasta caducar.
- Con una sesión que no puede escribir en el proyecto, o que no llega a él, las entradas quedan pendientes y suben tras un inicio de sesión que pueda. Hasta ahora se marcaban como rechazadas y necesitaban `--retry-rejected`; lo que ya está marcado lo necesita una vez.
- Cuando dos equipos guardan una entrada con el mismo `source`, la segunda es un conflicto que puedes resolver, o la misma entrada si el texto es el mismo. Hasta ahora se rechazaba sin salida.
- Si la primera subida de una entrada se corta y otro equipo ya había subido el mismo `source`, la entrada del otro no se toma como tuya. Hasta ahora, olvidar la tuya podía borrarla en Kairos.
- El error de una búsqueda en Kairos nunca muestra tu credencial.
- `memory search --scope server` dice que la sesión no puede leer, en lugar de no encontrar nada.
- `kairos-mem login --device` dice que el servidor no lo ofrece cuando el servidor responde eso. Un corte de red o un servidor ocupado ya no lo terminan: sigue hasta que caduca el código.
- `kairos-mem login` dice de quién es la cuenta.
- Una clave privada sin su final se rechaza también cuando lleva un token pegado delante. Hasta ahora el token podía esconder el principio de la clave, y su texto se quedaba.
- `setup --client codex` registra `SessionEnd` con 3 segundos, lo máximo que da Codex, así que Codex deja de avisar. Repítelo para corregir uno anterior.

## 1.4.3

- Un token de `kairos-mem login` (`mpo_…`) que aparece en una conversación o en un texto se oculta. Hasta ahora solo se ocultaban las claves antiguas (`mp_…`), salvo que algo junto al token indicara lo que era. Ninguna versión publicada de Kairos emite todavía estos tokens.
- `kairos-mem login` usa las direcciones que publica el servidor, y solo si son del mismo servidor. Si Kairos se conoce por otra dirección, dice cuál al momento en vez de esperar 10 minutos.
- `setup` y la documentación registran el MCP de Kairos como `<url>/mcp/`, con la barra final. Sin ella, un cliente no podía conectar con un Kairos hasta la 0.6.0 detrás de HTTPS. [Cómo corregir un cliente ya registrado](docs/sync.es.md#corregir-una-dirección-sin-la-barra-final). La sincronización no estaba afectada.
- La guía para actualizar desde el 0.4.x dice cuándo está vacía su cola, qué conservar y qué fichero antiguo borrar.

## 1.4.2

- `kairos-mem login` dice al momento que un servidor de Kairos aún no tiene este inicio de sesión, como ocurre con Kairos 0.6.0. Hasta ahora abría una página que no existe y esperaba 10 minutos. La documentación también lo dice, y la guía para actualizar desde el 0.4.x conserva la clave y el cliente antiguos hasta que el inicio de sesión funcione.

## 1.4.1

- Cada candidato a lección se decide por separado. Hasta ahora, dos que solo se distinguían en letras de otro alfabeto o en signos como `µ` podían compartir identificador, y decidir uno decidía el otro. Lo que decidiste con la 1.4.0 sigue decidido.
- Al unir o importar memoria, una decisión anterior se queda en su candidato, aunque lleguen textos más antiguos.
- Una búsqueda larga en una memoria en chino o japonés es unas 5 veces más rápida, medido con 2.000 entradas sintéticas en chino. Buscar en ella una palabra en letras latinas lo es unas 4 veces.

## 1.4.0

- Se redactan dos secretos más: el token de un enlace de invitación de Kairos (`kinv_…`) y el secreto de un cliente OAuth de Google (`GOCSPX-…`).
- Un secreto que guardó una versión anterior porque no conocía su formato ya no sale al sincronizar, buscar, exportar ni en `memory view`. Sigue en los ficheros de la memoria, y una subida cortada antes de actualizar se repite tal cual: olvida la entrada y cambia el secreto.
- La búsqueda funciona en cualquier alfabeto. Hasta ahora, una búsqueda en ruso, griego, chino o japonés daba todas las entradas.
- Una búsqueda solo con palabras comunes o cortas, como `C`, da las entradas que las tienen, no todas.
- La búsqueda es entre 2 y 4 veces más rápida con mucha memoria, medido con 20.000 entradas sintéticas.
- El almacén de un proyecto sin Kairos ya no crece sin límite: descarta las versiones antiguas de las entradas, como los demás.

## 1.3.0

- Los mensajes, el contexto para el agente y el texto de las entradas nuevas están en inglés o en español, según tu sistema. Hasta ahora estaban siempre en español. Puedes elegirlo con `KAIROS_MEM_LANG` o con `language` en `~/.kairos/config.json`. Las claves del JSON y los códigos no cambian.
- `memory view` abre la memoria del proyecto en el navegador, solo para leer. Escucha únicamente en este equipo, el enlace sirve una vez y se cierra sola.

## 1.2.0

- El resumen de una sesión nombra sus commits. Hasta ahora, una sesión que había confirmado todo su trabajo parecía vacía y se podía descartar. Sus ficheros incluyen ahora los de los commits.
- `memory search --file` encuentra también las entradas que nombran el fichero en su texto, con las decisiones primero. Acepta rutas absolutas.
- El extracto de una sesión en una búsqueda muestra sus decisiones, no un encabezado común a todas.
- `setup --join` trae a un proyecto enlazado la memoria de antes del enlace, también cuando el proyecto ya tiene la suya.
- `memory export` y `memory import` copian la memoria de un proyecto a un fichero y la recuperan, sin cuenta de Kairos.
- Los ficheros con tildes en el nombre se guardan con su nombre real.
- Ya no se pierde una sesión con un fichero cambiado cuya ruta pasa de 500 caracteres. Antes bastaban unas 60 letras en cirílico o 40 caracteres chinos.

## 1.1.0

- El contexto inicial elige mejor cuando hay ficheros sin confirmar. Hasta ahora toda sesión tenía ficheros tocados, incluso una vacía, y solo se citaba la más nueva de cada día. Después de la más nueva, ahora prefiere las de los 7 días anteriores que tienen decisiones, pendientes, tareas o un resumen escrito, también del mismo día.
- El contexto de una iniciativa omite las sesiones que no dicen nada.
- Las búsquedas y el inicio de una sesión son más rápidos con mucha memoria: el índice se lee una vez, y el contexto lee solo las entradas que puede citar. Con 3.000 entradas sintéticas en Windows, una sesión empezó en 0,13 s en lugar de 41 s, que supera el límite de 30 s del hook.
- El inicio y el fin de una sesión son más rápidos en Windows: los hooks ya no ejecutan `whoami` ni `icacls` para decidir si lanzan la sincronización. La sincronización comprueba el token antes de usarlo.
- La búsqueda local da más peso a las palabras que tienen pocas entradas.
- `setup --client` pide a Kairos una lista corta de herramientas para el agente, si el servidor la ofrece. Ninguna versión publicada de Kairos lo hace todavía.
- Una sincronización abre una conexión para toda la pasada, en lugar de una por entrada.
- El almacén ya no crece sin límite: al final de una sincronización descarta las versiones antiguas de las entradas cuando son la mitad del fichero o más, a partir de 1 MiB.
- Una sincronización manual espera a la que está en segundo plano, en lugar de coincidir con ella. Si una sincronización se cortó, su cerrojo se toma tras 5 minutos como mucho, y `doctor` avisa de uno dañado.
- `kairos-mem doctor --online` dice si el proyecto tiene la captura apagada en Kairos, que es el valor por defecto de un proyecto nuevo. Esas entradas siempre siguen pendientes y suben cuando se activa.
- Un valor de `capture` que no es válido, o un fichero de configuración que no se puede leer, ahora apaga la captura y lo dice. Hasta ahora se ignoraba y la captura seguía encendida.
- `setup --client` no añade los hooks donde el plugin está activo, y quita los que había añadido: cada mensaje contaba dos veces.
- `kairos-mem doctor` lista los ids de los conflictos de sincronización y dice si hay memoria de antes de enlazar el proyecto. `kairos-mem help` lista todos los comandos.
- Una sesión que termina en la carpeta de otro repositorio ya no guarda los nombres de los ficheros cambiados allí. Con la sincronización activa, subían al proyecto de Kairos de la sesión. Lo mismo vale si la carpeta es un enlace a otro repositorio, o si el cliente se ejecuta con `GIT_DIR` u otras variables parecidas.
- La documentación está en inglés y en español, con páginas nuevas sobre configuración, comandos, privacidad, sincronización y problemas.

## 1.0.0

- La memoria funciona primero en local, sin cuenta. De tus mensajes solo guarda las frases con una decisión o un pendiente, no el texto entero. Permite buscar y curar recuerdos.
- La CLI de contrato y el contrato de memoria v1 permiten que otros plugins consulten y guarden memoria.
- El inicio de sesión con OAuth permite sincronizar la memoria con Kairos. Los cambios de curación del portal vuelven al almacén local (S3).
- Los hooks se quedan en tres: `SessionStart`, `UserPromptSubmit` y `SessionEnd`. Ya no se arranca un proceso por cada herramienta que usa el agente.
- El contexto inicial dice cada cosa una sola vez y ocupa como mucho 4.000 caracteres.
- `memory journal status` muestra las sesiones descartadas y por qué. `status --session-id` dice a otro plugin si kairos-mem capturó una sesión.
- Con varios perfiles de un cliente, `~/.kairos/install.json` recuerda todas las instalaciones y ofrece la más nueva que exista.
- El plugin integra la captura y la recuperación de contexto en Claude Code, Codex y OpenCode 2. El módulo trae también el adaptador de OpenCode 1, sin probar en esa versión: si la usas, añade tú la carpeta de la instalación a `plugin`.
- Sin cuenta de Kairos, `kairos-mem setup --client` registra solo la captura local.

Esta versión sustituye a `@daycry/kairos` 0.4.x. Se retiran el runtime por proyecto, la lectura de claves desde fichero (`--key-file`), el puente MCP por stdio y las herramientas `code_*`. En CI siguen siendo válidas las credenciales de servicio con `KAIROS_MEM_TOKEN` y `KAIROS_MEM_RESOURCE`. Consulta la [guía de actualización desde 0.4](https://github.com/daycry/kairos-mem/blob/HEAD/docs/upgrade-from-0.4.es.md).
