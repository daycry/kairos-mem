# Diseño del port del journal (L2)

> Complementa a [`port-journal-spec.md`](port-journal-spec.md), la especificación del comportamiento de custom-agents en `feat/kairos-cliente` `cc5fa24`. Aquí se decide qué se porta tal cual, qué se adapta al almacén local de `kairos-mem` (§5.4 del plan) y qué tiene que aportar otro plugin. **Estado: acordado el 2026-12-17.** Las tres preguntas de §6 están resueltas.

## 1. Principio

`kairos-mem` funciona solo, en cualquier proyecto (CA-75), y su memoria vive en el almacén local, fuera del repositorio (CA-78). El journal de custom-agents está escrito para proyectos de custom-agents: `.claude/dev.json`, `docs/roadmap/`, el usage-meter y entradas Markdown versionadas en `docs/knowledge/journal/` con su `README.md`. El port conserva **el comportamiento de la memoria** y cambia **dónde vive y de dónde salen los datos del dominio de custom-agents**.

Se conservan sin cambios los seis principios de §1 de la especificación:
1. el texto del turno nunca llega al disco;
2. el journal nunca bloquea una sesión;
3. ante la duda, se conserva;
4. nunca se inventa contenido;
5. el resumen determinista nunca cita;
6. al menos una vez, con idempotencia por `session_id`.

## 2. Dónde vive cada cosa

| custom-agents | kairos-mem | Motivo |
|---|---|---|
| `.claude/session-prompts-<sid>.log` en el repositorio | `<estado>/journal/<partición>/prompts/<sid_seguro>.log` | Nada de `kairos-mem` va en el repositorio. Desaparece la siembra de `.claude/.gitignore` (§3.6 de la especificación) |
| `.claude/session-prompts-pendiente-<eid>.json` | `<estado>/journal/<partición>/pending/<eid>.json` | Ídem |
| `.claude/journal/{outbox,processing,done,dead-letter}` | `<estado>/journal/<partición>/queue/…` | Ídem. Se porta la outbox con las mismas reglas (§5 de la especificación) |
| `docs/knowledge/journal/AAAA-MM-DD-<slug>.md` + `README.md` | Una entrada `kind: "session"` del almacén local con `source = {plugin: "kairos-mem", id: "session/<session_id>"}` | La idempotencia por `session_id` la da la clave de `source` del almacén. El Markdown del cuerpo se conserva como `body` (para mostrarlo y para buscar), y los campos del frontmatter van en `data.journal` (§3) |
| `.claude/dev.json`, bloque `sesion` | `.kairos/project.json` y `~/.kairos/config.json` (§4) | Configuración propia |

`<partición>` es la misma clave del almacén (`partitionFor`). Las capas de identidad de rutas de §14 de la especificación se aplican **dentro del estado privado**: sin enlaces simbólicos ni junctions, `nlink == 1`, publicación por enlace exclusivo y temporales `.tmp-*`. Al no escribir en el repositorio, desaparecen los casos de «`.gitignore` ajeno», «README ajeno» y «carpeta de la cola dentro del repositorio» (`sesion.journal.dir`).

## 3. La entrada de sesión en el almacén

```json
{
  "kind": "session",
  "title": "<resumen>",
  "body": "<Markdown con las secciones de §8.2 de la especificación>",
  "files": ["<paths de ficheros_tocados>"],
  "session_id": "<sid>",
  "source": { "plugin": "kairos-mem", "id": "session/<sid>" },
  "data": { "journal": {
    "fecha": "AAAA-MM-DD", "reason": "…", "runtime": "claude|codex|opencode",
    "iniciativa": "…|n/a", "regla_iniciativa": "vigente"?, "fuente": "hook|recover|manual|import",
    "cierre": "materializado|recuperado_sin_cierre", "resumen_por": "determinista|ia|manual",
    "turnos": 0, "materializado_en": "…", "derivados_en": "…", "captura_hasta": "…", "log_hasta": "…",
    "decisiones": [], "pendientes": [], "ficheros_tocados": [], "tareas_cambiadas": [], "marcadores_cerrados": [],
    "continuidad": {}, "avisos": [], "filtro": "ca79-v1"?
  } }
}
```

- El almacén se amplía con un campo `data` opcional: un objeto JSON acotado (≤ 32 KiB) que es interno del proveedor y no forma parte del contrato.
- **Marca del filtro (decisión de kairos-mem):** `data.journal.filtro = "ca79-v1"`. La escribe solo el materializador (`replay` desde un envelope y `recover`) cuando ejecutó el predicado de §10.2 y decidió conservar la sesión. No la escriben `write` manual, `import-journal` ni el resumen IA. `depurar` usa la lista blanca de §10.4 **con** esta marca.
- La viñeta `conservada: …` vive en `avisos` y en la sección `## Avisos` del cuerpo, igual que hoy.

## 4. Configuración

| custom-agents (`sesion.*`) | kairos-mem |
|---|---|
| `journal: false` | `capture: "off"` en `.kairos/project.json` (o en la configuración de usuario). Igual que hoy, **apagar no es una pausa**: se borran los logs de captura |
| `captura: false` | `journal.turns: false` |
| `resumen: true` | `journal.ai_summary: true` (U-4: opcional y apagado por defecto) |
| `journal.ventanaHuerfanaMin`, `ventanaInactividadMin` | `journal.orphan_window_min`, `journal.inactivity_window_min` |
| `journal.replay.budgetMs`, `.max` | `journal.replay.budget_ms`, `journal.replay.max` |
| `journal.dir` | No existe: la cola vive en el estado privado |
| «Rastro del plugin» (`docs/roadmap`, `docs/knowledge`, `.claude/dev.json`) | **Pregunta U-5** (§6) |

## 5. Lo que es del dominio de custom-agents

La iniciativa (§4.7, §8.4), las tareas que cambiaron de estado (§8.3, con el parser de ledgers) y los marcadores del usage-meter (§8.1) son datos de custom-agents. Hay dos opciones:

- **A (recomendada): enriquecedor externo.** custom-agents registra un enriquecedor en `~/.kairos/enrichers/custom-agents.json` (`{command, contract: "1"}`). `kairos-mem` lo llama **solo al materializar**, nunca en el teardown, con un plazo de 2 s. Le pasa por stdin `{root, session_id, captured_at, ficheros_tocados}` y recibe `{iniciativa, regla_iniciativa, tareas_cambiadas, marcadores_cerrados}`. La iniciativa «fijada al capturar» la calcula custom-agents a partir de `captured_at` y de los `inicio`/`ultimoCierre` de sus marcadores, así que no hace falta nada en el teardown. Si falla o tarda, la entrada sale sin enriquecer y con un aviso. Las reglas de §4.7 y §8.4 y sus pruebas siguen en custom-agents.
- **B: leer en `kairos-mem` los ficheros de custom-agents** (`.claude/usage-state.json`, `docs/roadmap/*/tasks.md`) en modo de solo lectura, cuando existen. Da más paridad inmediata, pero convierte esos formatos internos de custom-agents en interfaz.

Sin custom-agents, `iniciativa` es `"n/a"` y las listas de tareas y marcadores quedan vacías. El resumen determinista dice «Sesión sin iniciativa…», como hoy.

## 6. Preguntas (resueltas el 2026-12-17)

| ID | Para | Pregunta | Propuesta |
|---|---|---|---|
| U-5 | Usuario | ¿En qué proyectos captura `kairos-mem` sin que nadie lo active? claude-mem captura en todos. custom-agents, solo donde hay «rastro» del plugin | **Decidido por el usuario: en cualquier repositorio git** (local, sin cuenta y fuera del repositorio, como claude-mem). Se apaga por proyecto con `capture: "off"` o globalmente en `~/.kairos/config.json`. Fuera de un repositorio git no captura |
| CA-1 | custom-agents | ¿Opción A (enriquecedor) o B (leer tus ficheros)? | **A, acordada.** Es la extensión `enricher: "1"` del contrato de memoria: argv sin shell, sin `.cmd`, árbol de procesos entero al vencer el plazo y degradación con aviso |
| CA-2 | custom-agents | Importación del journal heredado: sin la marca del filtro, la lista blanca no puede demostrar que nada sea basura | **Acordado.** `import-journal` lo importa todo, sin la marca. Las entradas con firma de basura salvo la marca se listan aparte en `depurar --legacy`, y borrarlas exige la confirmación del usuario en cada ejecución |

## 7. Qué se porta, qué se adapta y qué no

- **Se porta tal cual**:
  - la captura del turno (§3: extracción, límites, redacción antes de recortar, `<private>`, subagentes, cerrojo, rotación y purga);
  - el envelope (§4: `event_id` con el hash del log, write-ahead y plazos desde el arranque);
  - la outbox (§5);
  - `replay` y `recover` (§6 y §7: orden, purgas, reapertura y ventanas);
  - el borrador (§8.1), salvo los datos del dominio de custom-agents;
  - el resumen determinista y el resumen IA (§9);
  - los filtros (§10.2);
  - la línea de aviso (§11.4);
  - las candidatas (§12, en L7);
  - `status` y `purge` (§13);
  - la E/S acotada y la identidad de rutas (§14) dentro del estado privado.
- **Se adapta**:
  - la escritura de la entrada (§8.5) y su lectura (§8.7), que pasan a ser el almacén;
  - `latest` y `select` (§11.1 y §11.2): mismos estados, topes, proyección pública y `linea_segura`, pero leyendo del almacén. El parser estricto de YAML desaparece porque el almacén es estructurado, aunque se conserva la regla de que los textos reinyectados se tratan como datos;
  - la reinyección (§11.3), que sale del hook `SessionStart` de `kairos-mem`;
  - `depurar` e `import-journal` (§10.3 y §10.4, en L4).
- **No se porta**:
  - el índice `README.md` (§8.8) y la siembra de `.gitignore` (§3.6);
  - `sesion.journal.dir` (§4.4);
  - la regla de la iniciativa y el parser de ledgers (§8.3 y §8.4, en el lado de custom-agents con la opción A);
  - lo que lista §15 de la especificación.

La tabla de paridad (§16 de la especificación) recibe una columna «kairos-mem» con `port`, `adapt` o `n/a` y la prueba equivalente, bloque a bloque, a medida que avanza L2.

## 8. Orden de L2

| Bloque | Contenido | Pruebas de paridad |
|---|---|---|
| L2a | `lib/redact.mjs` (cobertura de §3.3; en F1 se unifica con `privacy.mjs` y se verifica con `redaction-cases.json`) y la captura del turno (`kairos-mem hook --event UserPromptSubmit`) | §3 |
| L2b | Envelope de `SessionEnd`, pendiente write-ahead, outbox y plazos desde el arranque | §4 y §5 |
| L2c | `replay`, `recover`, borrador, datos de git, resumen determinista, filtros y escritura en el almacén | §6 a §10.2 |
| L2d | `latest`, `select`, la reinyección y la línea de aviso en `SessionStart` | §11 |
| L2e | `status`, `purge` y el resumen IA opcional | §9.2 y §13 |

## 9. Tras la revisión de paridad (2026-12-17)

La revisión independiente está en [`port-journal-parity.md`](port-journal-parity.md): 351 filas que aplican, 148 cubiertas por pruebas, 13 fallos verificados. Están corregidos con su prueba B1, B2, B3, B6, B9, B11 y B13. B4, B5, B7, B8 y B12 se corrigieron con cambios pequeños, y B10 no tiene efecto. Decisiones sobre los huecos:

| Hueco | Decisión |
|---|---|
| Esperas del §4.6 (mínimo de 0,10 s, plazo compartido, recorrido de 255 entradas) | **n/a.** El port nunca espera un estado transitorio: publica por enlace exclusivo, y el pendiente write-ahead cubre el kill. Solo queda el presupuesto del proceso (350 ms desde el arranque) |
| Capa de E/S segura del §14 (ancestros, plazo de 5 s por escritura, estado de dos enlaces) | **Adaptada y reducida.** Nada se escribe en el repositorio. Dentro del estado privado se comprueba que logs, cola, pendientes y cerrojos no sean enlaces y tengan `nlink == 1`. No se recorren los ancestros |
| Selección: `ambiguous`, `max_total_bytes` y la línea «omitida(s)» del arranque | **n/a.** El almacén es único por `session_id` y no hay `require_rule` en el arranque (§7). `latest --initiative` queda para L2f |
| Escritura manual, `--enrich` y continuidad D-085 | **Abierto con custom-agents.** Probablemente `memory save` de un `summary` con continuidad, en L8 |
| `depurar` y candidatas | L4 y L7, como estaba previsto |
| 116 filas implementadas sin prueba, sobre todo de `recover` y `replay`, y muestras de payloads de los runtimes | **L2f:** completar las pruebas antes de cerrar la fase 9 |
