# Auditoría de kairos-mem para la 1.1 y la 1.2

La encargó el usuario el 2026-12-22: producción, optimización con medidas y funciones nuevas con su coste y prioridad. Cada repo hace la suya. Punto de partida: 1.0.0 (`9fce5a3`).

## Hecho en la 1.1

### Producción

| Hallazgo en la 1.0.0 | Arreglo |
|---|---|
| Con cambios sin confirmar en git, toda sesión tiene ficheros tocados. Una sesión de un solo «sigue» tapaba las decisiones de ese día | Tras la sesión más reciente, el contexto prefiere las que tienen decisiones, pendientes o tareas, también del mismo día |
| Un proyecto nuevo tiene la captura apagada en Kairos y nada lo decía hasta el primer rechazo | `doctor --online` lo avisa, y también si falta permiso de escritura |
| «Capture is disabled» como error JSON-RPC dejaba las entradas `rejected` | Quedan pendientes, igual que con el error de herramienta |
| Un envío manual podía coincidir con uno de fondo | Comparten cerrojo: el manual espera hasta 10 s |
| El almacén solo crecía: cada envío y cada cambio de estado copia la entrada entera | Se reescribe al final de un envío cuando pasa de 1 MB y más de la mitad son versiones antiguas |
| El contexto con iniciativa citaba sesiones que solo traen un número de turnos | Se omiten, como sin iniciativa |
| Un `capture` mal escrito (`"Off"`, `"none"`) o un `~/.kairos/config.json` roto se ignoraba y la captura seguía encendida | Queda apagada, y lo dicen el inicio de sesión y `doctor` |
| `setup --client` añadía los hooks aunque el plugin estuviera activo: cada mensaje contaba dos veces y el contexto se inyectaba dos veces | Detecta el plugin, no los añade y quita los suyos |
| La memoria de antes de enlazar queda oculta si el enlace llega por `git pull` | `doctor` lo avisa e indica cómo pasarla a mano |
| `doctor` contaba los conflictos sin decir cuáles eran; `help` acababa en error | Lista los ids; `help` lista los comandos |
| Nada probaba el plugin en los clientes reales de forma continua | `clients-live`: Claude Code, Codex y OpenCode en Ubuntu y Windows, en cada cambio con versiones fijas y cada lunes con la última |

### Optimización

Mediana de 7 procesos, arranque en frío incluido, las dos versiones en la misma máquina de GitHub (`scripts/bench.mjs`, workflow `bench`). Entradas sintéticas de unos 2 KB.

| Qué | Entradas | Linux 1.0.0 | Linux 1.1 | Windows 1.0.0 | Windows 1.1 |
|---|---|---|---|---|---|
| Inicio de sesión | 500 | 925 ms | 58 ms | 1.384 ms | 120 ms |
| Inicio de sesión | 3.000 | 28,8 s | 70 ms | 40,9 s | 129 ms |
| `memory search` | 500 | 597 ms | 80 ms | 853 ms | 164 ms |
| `memory search` | 3.000 | 17,4 s | 202 ms | 25,7 s | 479 ms |
| `memory context` | 3.000 | 28,6 s | 65 ms | 41,5 s | 112 ms |
| Inicio de sesión, enlazado a Kairos | 0 | 47 ms | 47 ms | 150 ms | 115 ms |
| Cierre de sesión, enlazado a Kairos | 0 | 43 ms | 43 ms | 141 ms | 98 ms |

- **Causa:** cada lectura de una entrada volvía a analizar el índice entero, así que el coste crecía con el cuadrado. En Windows, con 3.000 entradas, la 1.0.0 supera los 30 s del hook y pierde el contexto inicial.
- **Elegir las sesiones del contexto** se hace solo con el índice: el coste no depende de cuántas sesiones sin contenido haya entre medias.
- **Peticiones HTTP al subir N entradas:** de 3N a N + 2, con una sola sesión MCP por envío.
- **Búsqueda:** las palabras raras pesan más que las que están en todas las entradas.
- **Hooks de prompt y de cierre:** no dependen del tamaño de la memoria (unos 40 ms en Linux y 80 ms en Windows, de los que 17 son el arranque de Node en Linux).

## Hecho en la 1.4.1

| Hallazgo de la revisión de la 1.4 | Arreglo |
|---|---|
| Dos candidatos que solo se distinguen en letras de otro alfabeto o en signos como `µ` podían compartir huella | La huella sale de todas las palabras del candidato y no depende de los demás. Las decisiones de antes, que no llevan `full` en `candidates-ack.json`, valen para el candidato que tenía esa huella en la 1.4, y `candidates ack` aún la acepta. Lo que se decidió con la 1.3 para dos textos a la vez puede volver a salir para el segundo, como ya pasaba en la 1.4 |
| Una búsqueda de 1.000 caracteres en chino con 2.000 entradas en chino: unos 5 s en este equipo | De 0,4 a 0,7 s. Los pares se buscan en una sola pasada, sin partir el texto. Buscar una palabra latina ahí pasa de unos 3 s a 0,4 s |

## Hecho en la 1.4

| Hallazgo | Arreglo |
|---|---|
| La búsqueda solo reconocía letras latinas: en ruso, griego, chino o japonés devolvía toda la memoria | Palabras de cualquier alfabeto, y pares de letras donde no hay espacios |
| Tres cuartas partes de una búsqueda grande se iban en partir en palabras textos que no la contienen | Solo se parten los que la contienen: entre 2 y 4 veces menos con 20.000 entradas |
| Un secreto guardado por una versión que no conocía su formato salía en claro al subir, en el JSON de la búsqueda, en la vista y en la exportación | Cada entrada se redacta otra vez al salir |
| Un proyecto sin Kairos no compactaba | Compacta al guardar una sesión |
| `npm i -g` del paquete no terminaba en menos de 2 minutos en un equipo muy cargado | No era del paquete ni de la caché: se cortaba antes de tiempo. Sin cortarla, la 1.3.0 tarda 61 s con la caché de siempre y 67 s con una nueva. La página de problemas dice que puede tardar |

## Hecho en la 1.3

| Función | Qué hace |
|---|---|
| Mensajes en inglés | Los mensajes, el contexto y las entradas nuevas están en inglés o en español: `KAIROS_MEM_LANG`, `language` de `~/.kairos/config.json` o el idioma del sistema. Cada entrada en inglés lleva `journal.idioma`, porque una subida cortada se repite con el mismo texto aunque cambie el idioma. Las claves JSON, los códigos y los contratos no cambian |
| Vista local de la memoria | `memory view`: páginas sin scripts en `127.0.0.1`, solo para leer. El enlace sirve una vez y pasa a ser una cookie. Para curar, enseña el comando |

Límite: los errores de la CLI (`error.message`) están siempre en inglés, también con los mensajes en español.

## Hecho en la 1.2

| Función o hallazgo | Qué hace |
|---|---|
| Resumen útil sin IA | El resumen nombra los commits de la sesión. No cita decisiones ni mensajes, que es la regla heredada de custom-agents (ADR-010) |
| Memoria por fichero | `memory search --file` encuentra también las menciones en el texto, con las decisiones primero, y la skill le pide al agente que lo use |
| `memory export` e `import` | Copia de la memoria a un fichero y de vuelta, sin cuenta de Kairos |
| Memoria oculta tras un `git pull` con el enlace | `setup --join` la une a la del proyecto, solo si se pide |
| Sesiones perdidas por una ruta de más de 500 caracteres, ya en la 1.0.0 | La ruta queda solo en el texto de la entrada |

La 1.1 corrigió además una fuga que ya estaba en la 1.0.0: nombres de ficheros de otro repositorio en la memoria del proyecto.

## Límites conocidos

- **Claude Code:** el hook del prompt es asíncrono para no frenar al usuario. Una sesión que acaba en décimas de segundo puede perder ese turno. Hacerlo síncrono costaría entre 40 y 80 ms en cada mensaje.
- **CI de macOS:** a veces GitHub no tiene máquinas y cancela los jobs a los 15 minutos sin empezarlos. Basta relanzarlos.
- **Commits deshechos con `git reset`:** siguen en la lista de la sesión.
- **`.git` vacío dentro de otro repositorio:** si la ruta de la carpeta que lo contiene lleva `;` (`:` en Linux y macOS), git puede responder sobre el repositorio exterior.
- **`ai_summary`:** desde `ci/1.9` lo hace el proceso de fondo que lanzan los hooks, con el inicio de sesión de `claude` y aislado con `--safe-mode`; sigue apagado por defecto y solo lo enciende el fichero del usuario.
- **`sync` acaba con código 0** aunque Kairos rechace entradas o el envío se detenga: hay que mirar el JSON.
- **Secretos ya guardados:** cada filtro nuevo pasa por lo guardado (`Store.scrub`) en el proceso de fondo o en `sync`, no al instalarse, y con `KAIROS_MEM_NO_AUTOSYNC=1` solo en `sync`. No limpia una subida cortada hasta que termina, un campo que el filtro no puede analizar, ni nada con una línea dañada (se vuelve a mirar una vez al día). Con una sesión de solo escritura, el aviso de que Kairos aún puede tener el secreto no se quita solo. Kairos conserva las versiones antiguas del ítem: hace falta que ofrezca borrarlas. Sin sesión de Kairos, lo que guarde después una versión anterior instalada a la vez espera al siguiente `sync`. La subida del texto limpio sustituye también las etiquetas o la categoría que alguien cambiara en Kairos. Lo que un filtro oculte por error se pierde; de la 1.0.0 a hoy cambian 12 de los 1.275 casos del corpus, todos secretos.
- **Equipo muy lento:** el tope de 300 ms al iniciar puede agotarse antes del primer cierre y dejarlos en cola. Se sube con `journal.replay.budget_ms`.
- **Conflicto que no se puede resolver con un servidor anterior a la fix3 de T-108,** si el ítem siempre viene omitido. Tampoco se muestra como conflicto una entrada con el `source` de otro equipo si sola ya no cabe en la respuesta: queda pendiente.
- **Olvidar una entrada cuya subida se cortó, con una sesión que no puede leer el proyecto:** no hay forma de saber si lo que hay en Kairos es de otra persona que subió el mismo `source`, y el borrado lo quitaría. Con lectura se distingue por la fecha del evento. Los borrados que escribió la 1.5.1 no llevan ese dato.
- **Al vendorizar la próxima versión de Kairos,** que retira `client/`: `mcp-write-tools.json` se copia de su ubicación nueva (`vendor/kairos/SOURCE.json` apunta aún a `client/lib/`) y se añade `privacy-budget-cases.json` de `docs/contracts/`. Según Kairos, la 1.6.0 coincide en sus 14 casos (2026-12-25).
- **Entrada importada de otro equipo cuya primera subida se cortó:** olvidarla en el segundo equipo no envía ningún borrado. Ya pasaba en la 1.5.1.

- **`http://` a otro equipo:** el token viaja sin cifrar. `login` y `doctor` avisan, no lo impiden.
- **Codex en Windows con `cmd.exe`:** el plugin llama a `node` por su nombre, y `cmd.exe` busca antes en la carpeta actual. Codex usa PowerShell salvo que no lo encuentre. `setup --client codex` registra la ruta completa.

## Pendiente de otros

- **Perfil `agent` de herramientas** (cabecera `X-Kairos-Tool-Profile`): `setup` ya la escribe si Kairos lo anuncia en `/v1/auth/me`. Kairos lo publica desde la 0.6.0; para preguntárselo hace falta una credencial, que `login` ya consigue con la 0.7.0. Falta verlo con una sesión real.
- **Duplicados con el conocimiento aprobado de custom-agents:** descartado el 2026-12-25. Una entrada de kairos-mem no comparte `id` con los `.md` de `docs/knowledge/approved/`: `candidates ack` pone `canon_id` solo en las sesiones que sirven de prueba, y la lista del contexto no las usa. Se retoma si custom-agents empieza a llamar a `candidates` o a `save`.
- **Entorno `release` de GitHub sin revisor:** hoy nada pide aprobación antes de publicar. Lo configura el dueño del repo.
- **Formas raras de un token en un texto** y códigos de dispositivo (M5 y M6 de [review-k8b.md](review-k8b.md)): el motor de redacción es común, así que se propone a Kairos.

## Funciones nuevas propuestas

Ninguna sin empezar. Las dos últimas, los mensajes en inglés y la vista local, están en la 1.3.

## Hecho en la 1.0.0 (2026-12-22)

| Qué | Antes | Después |
|---|---|---|
| Procesos Node por cada uso de herramienta | 1, bloqueante y sin función | 0 |
| Contexto inicial, sesiones cortas | 1.325 caracteres | 1.019 |
| Contexto inicial, sesiones normales | 2.807 | 2.208 |
| Contexto inicial, sesiones muy cargadas | 4.087 | 3.428 |
| Tope del contexto inicial | 9.500 | 4.000 |

Son medidas con sesiones sintéticas; falta medirlo en un proyecto real. En cada turno kairos-mem no añade nada al contexto.
