# Deuda e ideas para la auditoría de kairos-mem

Notas de partida para la auditoría que encargó el usuario el 2026-12-22: producción, optimización con medidas y funciones nuevas con su coste y prioridad. Cada repo hace la suya. Empieza cuando kairos-mem haya terminado lo que tiene en marcha. Aquí se apunta lo visto; la prioridad se decide en la auditoría.

## Producción

- **Sesión descartada sin explicación.** El filtro de CA-79 descarta las sesiones de un turno sin cambios. El motivo solo queda en el manifiesto de `done/`: ni `memory journal status` ni `doctor` lo dicen. Le pasó al usuario en la prueba local de la T-80 y parecía un fallo.
- **Proyecto nuevo con la captura apagada en Kairos.** Es el valor por defecto del servidor. `setup` y `status --online` terminan bien y el problema aparece en el primer `sync`. `setup` podría avisar antes.
- **`sync.lock` solo ordena las pasadas en segundo plano.** Una pasada manual puede coincidir con una de fondo.
- **Rechazo por error JSON-RPC.** «Capture is disabled» se detecta en un error de herramienta. Si llegara como error JSON-RPC (`lib/mcp.mjs`), las entradas quedarían `rejected`.
- **Conflicto que no se puede resolver con un servidor anterior a la fix3 de T-108,** si el ítem siempre viene omitido.
- **T-27 parcial:** faltan por vendorizar el OpenAPI, `privacy-budget-cases.json` y el contrato OAuth, o decidir que no hacen falta.
- **CI de macOS:** el tope de 15 minutos cuenta la espera de runner, y cancela jobs que no llegaron a empezar.
- **Entorno `release` sin revisor.** Hoy nada pide aprobación antes de publicar.

## Optimización (medir antes)

- **Arranque de la CLI en Windows:** alrededor de 1,5 s por llamada en la prueba del ciclo. Leer el token añade `whoami` e `icacls`, y la caché de esa comprobación solo vive dentro de un proceso.
- **Purga del journal:** con logs antiguos que no se pueden purgar, lee la cola y el índice; ya está limitada a una vez por hora.
- **El almacén solo crece:** es de solo añadir y no se compacta solo.
- **Duración de la suite** en una máquina cargada.

## Funciones (sin evaluar)

- Que `status` o `doctor` muestren las últimas sesiones descartadas y su motivo.
- Que `setup` compruebe permisos y captura del proyecto antes de terminar.
