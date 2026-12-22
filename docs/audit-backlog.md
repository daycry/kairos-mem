# Deuda e ideas para la auditoría de kairos-mem

Notas de partida para la auditoría que encargó el usuario el 2026-12-22: producción, optimización con medidas y funciones nuevas con su coste y prioridad. Cada repo hace la suya. Empieza cuando kairos-mem haya terminado lo que tiene en marcha. Aquí se apunta lo visto; la prioridad se decide en la auditoría.

## Producción

- **Proyecto nuevo con la captura apagada en Kairos.** Es el valor por defecto del servidor. `setup` y `status --online` terminan bien y el problema aparece en el primer `sync`. `setup` podría avisar antes.
- **`sync.lock` solo ordena las pasadas en segundo plano.** Una pasada manual puede coincidir con una de fondo.
- **Rechazo por error JSON-RPC.** «Capture is disabled» se detecta en un error de herramienta. Si llegara como error JSON-RPC (`lib/mcp.mjs`), las entradas quedarían `rejected`.
- **Conflicto que no se puede resolver con un servidor anterior a la fix3 de T-108,** si el ítem siempre viene omitido.
- **T-27 parcial:** faltan por vendorizar el OpenAPI, `privacy-budget-cases.json` y el contrato OAuth, o decidir que no hacen falta.
- **CI de macOS:** a veces GitHub no tiene máquinas y cancela los jobs a los 15 minutos sin empezarlos («not acquired by Runner»). No depende de `timeout-minutes`: basta relanzarlos.
- **Codex y OpenCode reales en la CI:** se probaron en una rama temporal (2026-12-22, Codex 0.169 y OpenCode 2.0.12, Ubuntu y Windows, modelo simulado). Falta dejarlo como prueba fija.
- **Entorno `release` sin revisor.** Hoy nada pide aprobación antes de publicar.

## Optimización (medir antes)

- **Arranque de la CLI en Windows:** alrededor de 1,5 s por llamada en la prueba del ciclo. Leer el token añade `whoami` e `icacls`, y la caché de esa comprobación solo vive dentro de un proceso.
- **Purga del journal:** con logs antiguos que no se pueden purgar, lee la cola y el índice; ya está limitada a una vez por hora.
- **El almacén solo crece:** es de solo añadir y no se compacta solo.
- **Duración de la suite** en una máquina cargada.

## Funciones (sin evaluar)

- **Contexto con iniciativa:** `selectEntries` no omite las sesiones que solo traen un número de turnos, como ya hace el contexto sin iniciativa.
- **Varias sesiones el mismo día:** el contexto inicial solo cita la última útil de cada día; las demás se encuentran con la búsqueda. Valorar citar más decisiones del día dentro del mismo tope.
- Que `setup` compruebe permisos y captura del proyecto antes de terminar.

## Hecho en la 1.0.0 (2026-12-22)

| Qué | Antes | Después |
|---|---|---|
| Procesos Node por cada uso de herramienta | 1, bloqueante y sin función | 0 |
| Contexto inicial, sesiones cortas | 1.325 caracteres | 1.019 |
| Contexto inicial, sesiones normales | 2.807 | 2.208 |
| Contexto inicial, sesiones muy cargadas | 4.087 | 3.428 |
| Tope del contexto inicial | 9.500 | 4.000 |

Son medidas con sesiones sintéticas; falta medirlo en un proyecto real. En cada turno kairos-mem no añade nada al contexto.

- Las sesiones descartadas y su motivo se ven en `memory journal status`.
- `install.json` aguanta varios perfiles.
- `status --session-id` (`session_captured`), acordado con custom-agents.
