[English](how-it-works.md)

# Cómo funciona

```mermaid
flowchart LR
  P[Mensaje] -->|UserPromptSubmit| L[Registro de la sesión]
  A[Respuesta] -->|Stop| L
  E[Fin de sesión] -->|SessionEnd| Q[Cola]
  L --> M[Siguiente inicio de sesión]
  Q --> M
  M -->|SessionStart| S[(Almacén local)]
  S --> C[Contexto para el agente]
  S <-->|sincronización opcional| K[Kairos]
```

1. Cada mensaje deja sus decisiones y pendientes en un registro de la sesión, y cada respuesta, su primer párrafo.
2. El fin de la sesión deja una nota en una cola.
3. El siguiente inicio de sesión convierte esa nota en una entrada del almacén local.
4. Después da al agente la memoria más útil como contexto.
5. Si el proyecto está enlazado con Kairos, un proceso aparte sincroniza el almacén.

## Hooks

| Hook | Qué hace | Límite en Claude Code | Límite en Codex |
|---|---|---|---|
| `SessionStart` | Procesa cierres pendientes, recupera sesiones cortadas, da el contexto y lanza la sincronización | 30 s | 30 s |
| `UserPromptSubmit` | Extrae las decisiones y los pendientes del mensaje | 15 s, en segundo plano | 15 s |
| `Stop` | Guarda el comienzo de la respuesta del agente | 15 s, en segundo plano | 15 s |
| `SessionEnd` | Pone el cierre en la cola y lanza la sincronización | 5 s | 3 s |

- El límite lo aplica el cliente. En un uso normal los hooks tardan mucho menos.
- Un hook nunca detiene tu sesión: siempre termina con el código de salida 0.
- Ningún hook usa la red. La sincronización corre en su propio proceso, y la sesión no lo espera.
- No se arranca un proceso por cada herramienta que usa el agente.
- Los subagentes no se capturan.

**En Claude Code los hooks del mensaje y de la respuesta son asíncronos**, para no retrasarte. Una sesión que termina una fracción de segundo después de su mensaje puede perder ese turno, y una que termina justo después de la última respuesta, como hace `claude -p`, puede perder su resultado.

### OpenCode 2

No hay procesos aparte: el plugin corre dentro de OpenCode.

| OpenCode 2 | Equivalente |
|---|---|
| Hook `prompt` | `UserPromptSubmit` |
| Hook `context` | `SessionStart`. El contexto se calcula una vez por sesión y va en cada petición |
| Evento `session.execution.succeeded` | `Stop` y `SessionEnd`, cada vez que el agente termina de responder |

### Cursor

| Cursor | Equivalente | Límite |
|---|---|---|
| `sessionStart` | `SessionStart`. Cursor no lo espera, así que el contexto podría llegar después del primer mensaje | 30 s |
| `beforeSubmitPrompt` | `UserPromptSubmit`. Cursor lo espera | 15 s |
| `afterAgentResponse` | `Stop`, por cada mensaje del agente. Cuenta el último | 15 s |
| `sessionEnd` | `SessionEnd`. Cursor no lo espera | 30 s |

- El proyecto es el que Cursor indica en el evento. Con varias carpetas abiertas, es la primera que sea un proyecto, aunque estés trabajando en otra. Si no indica ninguno, no se captura nada.
- Cursor envía tu dirección de correo y la ruta de la transcripción. kairos-mem no guarda ninguna de las dos, y no lee la transcripción.
- Para contar un evento una sola vez cuando lo traen dos hooks, deja un fichero vacío durante un día en la carpeta `cursor` de su carpeta de estado. El nombre del fichero es un hash.

## Qué se toma de un mensaje

kairos-mem parte el mensaje en frases y guarda las que tienen un marcador de decisión o de pendiente. El texto pasa antes por la redacción de secretos.

| Tipo | Algunos marcadores en inglés | Algunos marcadores en español |
|---|---|---|
| Decisión | `we decided`, `decided to`, `decision:`, `let's use`, `we'll go with`, `going with`, `we chose` | `decidimos`, `decisión`, `acordamos`, `optamos por`, `vamos a usar`, `elegimos`, `descartamos` |
| Pendiente | `pending`, `next session`, `don't forget`, `remind me`, `todo:`, `to-do:` | `pendiente`, `queda por`, `falta por`, `más tarde`, `en otra sesión`, `recuérdame`, `no olvides` |

Lee los primeros 4.000 caracteres de cada mensaje. Guarda hasta 8 decisiones y 8 pendientes por sesión, de 200 caracteres cada uno. Una decisión dicha de otra forma no se detecta: guárdala con [`memory save`](cli.es.md#memory-save).

## El resultado de una sesión

Lo que se hizo está en las respuestas del agente, no en tus mensajes. kairos-mem guarda el primer párrafo de la última como resultado de la sesión, sin preguntar a ningún modelo:

- Deja fuera el código, las tablas, los títulos y las marcas de Markdown. Una introducción que termina en dos puntos va con lo que la sigue.
- Guarda 300 caracteres como mucho, cortados en una frase o en una palabra.
- Una respuesta que no dice nada, como `Hecho.`, se salta, y sigue el resultado anterior.
- No guarda ninguna respuesta posterior a un mensaje `<private>` en esa sesión, ni las de los subagentes.

Es una cita de lo que dijo el agente, no una comprobación de que sea verdad. Para apagarlo, escribe `"journal": { "result": false }` en tus [ajustes](configuration.es.md#claves-para-los-dos-ficheros). Para un resumen de toda la sesión está el [resumen con IA](configuration.es.md#resumen-con-ia), apagado por defecto.

## Cola

`SessionEnd` tiene poco tiempo, así que solo escribe un fichero pequeño. Funciona igual sin red.

| Situación | Qué pasa |
|---|---|
| Cierre normal | El fichero espera en la cola hasta el siguiente inicio de sesión |
| Al hook se le acaba el tiempo | Queda una copia en `pending/`, y el siguiente inicio la pone en la cola |
| El proceso falla por el disco o los permisos | Se intenta hasta 3 veces, con una espera de 60 s y después de 120 s |
| Falla 3 veces, o los datos no son válidos | Pasa a `dead-letter/`. Nunca se borra solo |
| Se procesa | Se queda en `done/` 30 días |

Al empezar una sesión, kairos-mem procesa hasta 3 cierres y no empieza otro pasados 300 ms, o pasado 1 segundo en OpenCode. El resto espera al inicio siguiente. En una máquina lenta, sube [`journal.replay.budget_ms`](configuration.es.md#claves-para-los-dos-ficheros).

## Entrada de sesión

Cada sesión tiene una entrada. Si reanudas una sesión, su entrada crece. Contiene:

- la fecha, el cliente, el id de la sesión y el motivo del cierre;
- el número de mensajes;
- las decisiones y los pendientes;
- el [resultado](#el-resultado-de-una-sesión);
- el asunto y el id corto de hasta 10 commits, del reflog de la carpeta de trabajo. Son los hechos allí entre el primer mensaje y el cierre, aunque los haya hecho otra sesión. Lo que trae un `git pull` no cuenta. No se guarda ninguno si esa carpeta ya no está o es de otro repositorio. Si era otra copia de trabajo (worktree) u otro clon del proyecto y ya no está, tampoco se guardan ficheros cambiados. Un commit deshecho después con `git reset` sigue en la lista;
- hasta 10 rutas de ficheros: primero las de los commits, y después las que tienen cambios sin confirmar, de `git status`. Estas últimas son las del árbol de trabajo cuando se procesa el cierre, aunque las haya cambiado otra sesión;
- datos que otro plugin añade con un [enriquecedor](../contracts/memory/v1/README.es.md#extensión-enriquecedores-enricher-1), como las tareas que cambiaron.

### Qué sesiones no dejan entrada

Una sesión se descarta si se cumple **todo** esto: un mensaje como mucho, sin ficheros cambiados, sin commits, sin decisiones, sin pendientes y sin datos de un enriquecedor. Una respuesta del agente no la salva. Se conserva si git no respondió, porque entonces no se sabe si había cambios.

`kairos-mem memory journal status` muestra las últimas descartadas y el porqué.

## Contexto al empezar

El límite es de **4.000 caracteres**. Se da al iniciar y al reanudar una sesión, y otra vez después de `/clear` y de una compactación, porque el agente ya no lo tiene.

Es un índice. La línea de cada sesión y de cada memoria validada dice su estado, su fecha, su id y cuántos tokens cuesta más o menos abrirla:

```text
- [decision · regla · 2026-12-20] Las fechas van siempre en UTC (km_01MARQCF18EMXMA728PTN1JSEK · ~180 tok)
```

`kairos-mem memory show <id>` abre cualquiera de ellas. Los tokens son una estimación: uno por cada 2 caracteres de lo que muestra `memory show`. La última línea pide al agente que nombre el id de la memoria que usa su respuesta, y así kairos-mem [cuenta su uso](privacy.es.md#las-cuentas-de-uso).

Después de tus memorias validadas van hasta 3 que están [solo en Kairos](sync.es.md#qué-vuelve-del-portal), o más si tienes menos de 8. Dicen `equipo`, su id es el de Kairos y nunca ocupan el sitio de una tuya.

| Cliente | Después de `/clear` o en una conversación nueva | Después de compactar |
|---|---|---|
| Claude Code | Sí | Sí |
| Codex | Sí | Sí, salvo si compacta en los 3 segundos siguientes a recibirlo |
| OpenCode | Sí | No lo pierde nunca: el contexto va en cada petición |
| Cursor | Sí, como en cualquier conversación nueva | No: Cursor no da un momento para añadirlo |

La fila de Cursor sale de su documentación: no está probada en un Cursor real.

| Orden | Bloque | Qué lleva | Límite |
|---:|---|---|---|
| 1 | Sesiones | La más nueva que dice algo, y otra más. Para la segunda se prefiere una con un resultado, decisiones, pendientes, tareas, commits o un resumen escrito, también del mismo día, si es como mucho 7 días anterior a la primera. Si no hay ninguna, la más nueva de otra fecha. Su resultado, y hasta 3 decisiones, 3 tareas y 3 ficheros de cada una, de 120 caracteres | 2 |
| 2 | Memoria validada | Primero las entradas que promoviste a regla o flujo, después las validadas | 8 |
| 3 | Pendientes | Los de las sesiones anteriores, después los de las 3 últimas. Si su sesión no está arriba, la línea termina con su fecha y su id | 6 |

Si no cabe todo, los pendientes ocupan la mitad como mucho, las sesiones toman lo que necesitan del resto y la memoria validada ocupa lo que queda. Corta por líneas enteras.

Todo se presenta al agente como citas, no como instrucciones. Las entradas olvidadas, sustituidas o borradas en Kairos no aparecen.

Para ver ese contexto en cualquier momento:

```sh
echo '{"max_chars":4000}' | kairos-mem memory context --json
```

## Recuperación de sesiones cortadas

Una sesión puede terminar sin su cierre: se mata la terminal, se apaga el equipo o el hook no acaba a tiempo. Sus mensajes siguen en el registro de la sesión. En el siguiente inicio de sesión, kairos-mem la recupera si lleva suficiente tiempo sin actividad:

| Caso | Tiempo sin actividad |
|---|---|
| kairos-mem conoce la transcripción del cliente, y tampoco tiene actividad (Claude Code y Codex) | 30 minutos |
| No la conoce | 24 horas |

**Codex da a `SessionEnd` 3 segundos como mucho.** Un cierre cortado se recupera tras 30 minutos sin actividad, en el siguiente inicio de sesión.

Estas entradas dicen `cierre: recuperado_sin_cierre`. Para recuperar una ahora, sin esperar:

```sh
kairos-mem memory journal recover --session-id <id>
```

## Almacén local

Cada proyecto tiene su carpeta en la carpeta de estado. Las entradas están en `entries.jsonl`, un fichero donde cada cambio añade una línea. Solo cuenta la última versión de cada entrada.

**Compactación.** Al final de una sincronización, o al guardar una sesión en un proyecto sin Kairos, si el fichero ocupa 1 MiB o más y las versiones antiguas son la mitad o más, se reescribe sin ellas. No se hace si el fichero tiene una línea dañada, que aún se podría reparar. `memory forget` también lo reescribe.

**Varios procesos.** Un cerrojo deja escribir solo a uno cada vez. El cerrojo de un proceso que ha muerto se recupera solo. El de la sincronización se recupera también si lleva 5 minutos sin renovarse.

| Datos | Cuánto se conservan |
|---|---|
| Entradas | Hasta que las olvidas |
| Registros de sesión | Hasta que se convierten en entrada, o 30 días |
| Cierres procesados, `done/` | 30 días |
| Cierres fallidos, `dead-letter/` | Hasta que los reintentas o los borras |
| Marcas de qué sesiones ejecutaron los hooks | 45 días |

## Sincronización

Con el proyecto enlazado y la sesión iniciada, los hooks lanzan `kairos-mem sync --background` al empezar y al terminar una sesión. No hace nada si hay otra en marcha, si la última fue hace menos de 60 segundos o si el servidor pidió esperar.

Cada pasada envía los borrados y hasta 50 entradas, y después trae lo que se ha curado en el portal de Kairos. Un envío repetido no crea copias: los identificadores son siempre los mismos para la misma entrada.

Si editas una entrada aquí y también cambió en el portal, hay un **conflicto**: no se envía ni se sustituye nada hasta que eliges. Consulta [Sincronizar con Kairos](sync.es.md#conflictos).
