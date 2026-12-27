[English](README.md)

# Eventos de captura de referencia (v1)

Son los eventos exactos que `kairos-mem` envía a Kairos con `remember {event}`, generados a partir de entradas fijas por `scripts/golden-events.mjs`. Kairos los vendoriza con su commit y su sha256 para probar su ingesta contra lo que el cliente envía de verdad (plan de extracción, §2.3). Esta es la única dependencia en sentido inverso entre los dos repositorios.

| Fichero | Qué es |
|---|---|
| `session-summary.remember.json` | Una sesión materializada: `event_type: summary`, `category: agent-session`, `structured` con `session-summary.v1` |
| `session-full.remember.json` | Una sesión con todos los campos que pueden subir. Lo que solo se guarda en el equipo, como el idioma o los commits, no está |
| `session-changed.remember.json` | La misma sesión después de un cambio local: el mismo `item_id`, `version: 2` y un `event_id` nuevo |
| `milestone.remember.json` | Un hito de custom-agents guardado con `memory save`: `category`, etiqueta de iniciativa y un `fact` de CA-70 que cita literalmente el `content` |
| `forget.remember.json` | El olvido de la sesión ya subida: `event_type: delete`, el mismo `item_id`, la versión siguiente y sin el texto |

Los identificadores son deterministas (`uuid('kairos:event:'+clave)` y `uuid('kairos:item:'+clave)`, como el cliente 0.4). `npm test` comprueba que estos ficheros están al día con el código.
