# Contrato del proveedor de memoria, versión 1

> **Estado: borrador propuesto por kairos-mem el 2026-12-17**, pendiente de acordar con la sesión custom-agents. Es CA-81 de la spec `identity-oauth` (decisión «Reparto de la memoria (2026-12-17)»). Los esquemas JSON y los ejemplos se escriben cuando el borrador esté acordado, igual que se hizo con [`contracts/cli/v1/`](../../cli/v1/README.md).

## Para qué sirve

custom-agents 5.0.0 no gestiona memoria de agentes, ni local ni en la nube (CA-74). Cuando la necesita, la pide al **proveedor de memoria** a través de este contrato. Hay dos proveedores previstos:

| Proveedor | Cómo cumple el contrato |
|---|---|
| `kairos-mem` | De forma nativa, con los subcomandos `kairos-mem memory …` de este documento. Funciona en local sin cuenta y sincroniza con Kairos tras `kairos-mem login` (CA-78) |
| claude-mem | Con un **adaptador del lado de custom-agents** que traduce estas operaciones a la API de claude-mem. Declara en `status.capabilities` lo que claude-mem no puede hacer |

Sin proveedor, custom-agents sigue funcionando con su ledger y su canon, sin memoria de sesión.

**Qué no es memoria y no pasa por aquí:** el canon curado (`docs/knowledge/approved/`), `knowledge-curator`, las categorías, el ledger y los hitos son de custom-agents. Publicar el canon en Kairos sigue siendo `kairos-mem call publish_document` (CLI v1), porque solo tiene sentido con Kairos.

## Principios

1. **Local primero.** Las cinco operaciones funcionan sin cuenta y sin red. La sincronización con un servidor es un detalle del proveedor que se refleja en `status.sync`.
2. **El proveedor es dueño de la captura.** custom-agents no captura sesiones ni guarda journal propio. Lo que custom-agents aporta lo guarda con `save`.
3. **El canon no lo toca el proveedor.** `candidates` solo **propone**. Decide `knowledge-curator`, que es el único que escribe `docs/knowledge/approved/` (CA-80).
4. **Mismo transporte que la CLI v1.** Un subcomando por operación, la entrada como un objeto JSON por stdin, la salida como un objeto JSON por stdout, y los errores y códigos de salida de [`contracts/cli/v1/`](../../cli/v1/README.md). Ninguna salida contiene secretos.
5. **Aditivo dentro de la versión 1.** Los consumidores ignoran los campos que no conocen.

## Descubrimiento y versión

El proveedor `kairos-mem` se encuentra como dice la CLI v1 (`KAIROS_MEM_BIN`, el `PATH` y `~/.kairos/install.json`). `kairos-mem version --json` añade, de forma aditiva, `"contracts": {"cli": "1", "memory": "1"}`. Un consumidor que no encuentre `memory: "1"` no usa este contrato.

## Operaciones

Todas aceptan `--root DIR`: el proyecto. Por defecto es el directorio actual. La memoria se separa por proyecto: el `project_id` de `.kairos/project.json` si existe y, si no, un identificador local derivado de la raíz del repositorio git.

### `memory status --json [--root DIR]`

Sin stdin. No usa la red.

```json
{
  "provider": "kairos-mem",
  "provider_version": "1.0.0",
  "contract": "1",
  "capabilities": ["save", "search", "context", "candidates"],
  "capture": true,
  "store": { "entries": 128, "last_entry_at": "2026-12-17T10:00:00Z" },
  "sync": { "enabled": true, "logged_in": true, "pending": 0, "last_sync_at": "2026-12-17T10:01:00Z" }
}
```

- `capabilities` dice qué operaciones están disponibles. Un adaptador de claude-mem que no pueda dar candidatas no incluye `candidates`. Las operaciones que no aparecen devuelven `usage`.
- `capture`: el proveedor captura las sesiones de este proyecto. Es lo mismo que `status.capture` de la CLI v1.
- `sync` es `null` cuando el proveedor no sincroniza con ningún servidor.

### `memory save --json [--root DIR]`

Guarda algo que custom-agents quiere recordar y que no sale de la captura: por ejemplo, la conclusión de una retro o el cierre de un hito.

stdin:

```json
{
  "kind": "decision",
  "title": "Usar node:sqlite cuando Node 22 sea el mínimo",
  "body": "Texto en Markdown. Se redacta antes de guardarse; <private>…</private> se descarta.",
  "area": "almacenamiento",
  "files": ["lib/store.mjs"],
  "tags": ["kairos-mem"],
  "refs": [{ "type": "initiative", "id": "2026-12-16-identity-oauth" }, { "type": "task", "id": "T-30" }],
  "source": { "plugin": "custom-agents", "id": "retro/2026-12-17-identity-oauth#3" }
}
```

- `kind` puede ser `decision`, `lesson`, `milestone`, `relation`, `note` o `summary`. Un proveedor que no conozca el `kind` lo guarda como `note`.
- `source.plugin` y `source.id` forman la **clave de idempotencia**: guardar dos veces lo mismo devuelve la misma entrada. Si se guarda otra vez con un texto distinto, sustituye a la anterior y deja constancia (`replaced`).

stdout: `{"id": "km_01J…", "created": true, "replaced": false, "synced": false}`. `synced` pasa a `true` solo si ya se ha subido. Si no, la subida queda en la cola y no es un error.

### `memory search --json [--root DIR]`

stdin: `{"query": "migración de tokens", "area": "auth", "id": "km_01J…", "file": "lib/tokens.mjs", "kind": ["decision", "lesson"], "since": "2026-11-01", "limit": 10, "scope": "local"}`. Todos los campos son opcionales, pero tiene que haber al menos uno de `query`, `area`, `id` o `file`. `limit` va de 1 a 50, y es 10 por defecto.

- `scope`: `local` (por defecto) busca solo en este disco. `all` añade el servidor si hay sesión, y si no la hay se degrada a local con `partial: true`. `server` solo busca en el servidor, y si no hay sesión falla con `not_logged_in`.

stdout, compacto (la capa 1 de la búsqueda en tres capas):

```json
{
  "items": [
    { "id": "km_01J…", "kind": "decision", "title": "…", "excerpt": "≤ 240 caracteres", "area": "auth",
      "files": ["lib/tokens.mjs"], "created_at": "2026-12-16T18:00:00Z", "origin": "local", "source": { "plugin": "kairos-mem", "id": "session/…" } }
  ],
  "partial": false
}
```

El detalle se pide con `memory search` y `id`, que devuelve además `body`, acotado a `max_chars` (por defecto 4000).

### `memory context --json [--root DIR]`

stdin: `{"purpose": "session_start", "max_chars": 6000, "initiative": "2026-12-16-identity-oauth"}`. `purpose` es `session_start`, `resume` o `task`.

stdout: `{"text": "Markdown listo para inyectar", "items": ["km_01J…"], "truncated": false}`. Es lo mismo que el proveedor inyecta solo en `SessionStart`. custom-agents lo pide cuando necesita contexto fuera de ese momento, por ejemplo al retomar una iniciativa con `/work-resume`.

### `memory candidates --json [--root DIR]` y `memory candidates ack --json [--root DIR]`

Candidatas a lección: patrones que se repiten en varias sesiones distintas. Se calculan con la misma regla que el `journal.py candidatas` de hoy: al menos 2 sesiones, al menos 2 raíces y un Jaccard de 0,6 o más.

stdin de `candidates`: `{"min_sessions": 2, "cursor": null, "limit": 20}`. stdout:

```json
{
  "items": [
    { "fingerprint": "c_9f2…", "category": "gotcha", "title": "…", "occurrences": 3,
      "evidence": [{ "id": "km_01J…", "date": "2026-12-10", "session": "…" }] }
  ],
  "cursor": "opaco"
}
```

`candidates ack` recibe por stdin `{"fingerprint": "c_9f2…", "decision": "accepted", "canon_id": "LES-031"}`. `decision` puede ser `accepted`, `rejected` o `deferred`. Lo llama custom-agents después de que `knowledge-curator` decida, para que el proveedor no vuelva a ofrecer esa candidata. Con `accepted`, el proveedor enlaza sus entradas con `canon_id`, pero no escribe el canon.

## Errores

Los de la CLI v1, con su forma y sus códigos de salida. En este contrato:

| Exit | `code` | Cuándo |
|---:|---|---|
| 2 | `not_logged_in` | Solo con `scope: "server"` sin sesión |
| 4 | `resource_mismatch` | `--root` no es un proyecto válido o el enlace no coincide |
| 5 | `transient` | El almacén local está bloqueado por otro proceso más tiempo del plazo, o el servidor falla con `scope: "server"` |
| 64 | `usage` | Entrada inválida o una operación que no está en `capabilities` |

Las operaciones locales nunca devuelven `expired`, `insufficient_scope`, `rejected` ni `uncertain`: los problemas de la sincronización se ven en `status.sync` y en `kairos-mem doctor`, y no bloquean a custom-agents.

## Preguntas abiertas para custom-agents

1. ¿Te bastan los `kind` (`decision`, `lesson`, `milestone`, `relation`, `note`, `summary`) para lo que hoy envías a Kairos (hitos y relaciones del ledger)? ¿O los hitos y las relaciones deben seguir yendo por `call` a herramientas propias de Kairos?
2. Candidatas: ¿`/retro` y `knowledge-curator` consumen el formato de `candidates` tal cual, o necesitan los campos de `knowledge-curation.py propose`?
3. Adaptador de claude-mem: ¿qué operaciones crees que puede cumplir? Yo diría que `search` y `context` sí; `save`, solo si claude-mem expone una escritura; y `candidates`, no.
4. Importación única del journal (`docs/knowledge/journal/`, CA-79): la hace `kairos-mem memory import-journal`, fuera de este contrato. ¿Hay que borrar el journal de custom-agents después, o lo dejas tú en el repositorio como histórico?
