[Español](README.es.md)

# Memory provider contract, version 1

> **Status: draft agreed** between kairos-mem and custom-agents on 2026-12-17. **Implemented** in kairos-mem (L8): JSON schemas, examples in [`examples/`](examples/) and conformance test `tests/contract-memory.test.mjs`, which also runs the real commands. It is frozen with 1.0.0. It is CA-81 of the `identity-oauth` spec (decision «Reparto de la memoria (2026-12-17)»). The JSON schemas and the examples are written once the draft is agreed, as was done with [`contracts/cli/v1/`](../../cli/v1/README.md).

## What it is for

custom-agents 5.0.0 does not manage agent memory, neither local nor in the cloud (CA-74). When it needs it, it asks the **memory provider** for it through this contract. Two providers are planned:

| Provider | How it fulfils the contract |
|---|---|
| `kairos-mem` | Natively, with the `kairos-mem memory …` subcommands of this document. It works locally without an account and syncs with Kairos after `kairos-mem login` (CA-78) |
| claude-mem | With an **adapter on the custom-agents side** that translates these operations to the claude-mem API. It declares in `status.capabilities` what claude-mem cannot do |

Without a provider, custom-agents keeps working with its ledger and its canon, without session memory.

**What is not memory and does not go through here:** the curated canon (`docs/knowledge/approved/`), `knowledge-curator`, the categories, the ledger and the milestones belong to custom-agents. Publishing the canon to Kairos is still `kairos-mem call publish_document` (CLI v1), because it only makes sense with Kairos.

## Principles

1. **Local first.** The five operations work without an account and without network. Syncing with a server is a detail of the provider that is reflected in `status.sync`.
2. **The provider owns the capture.** custom-agents does not capture sessions or keep a journal of its own. What custom-agents contributes it saves with `save`.
3. **The provider does not touch the canon.** `candidates` only **proposes**. `knowledge-curator` decides, and it is the only one that writes `docs/knowledge/approved/` (CA-80).
4. **Same transport as CLI v1.** One subcommand per operation, the input as one JSON object on stdin, the output as one JSON object on stdout, and the errors and exit codes of [`contracts/cli/v1/`](../../cli/v1/README.md). No output contains secrets.
5. **Additive within version 1.** Consumers ignore the fields they do not know.

## Discovery and version

The `kairos-mem` provider is found as CLI v1 says (`KAIROS_MEM_BIN`, the `PATH` and `~/.kairos/install.json`). `kairos-mem version --json` adds, additively, `"contracts": {"cli": "1", "memory": "1"}`, **from the first version that implements this contract**. custom-agents negotiates by that key: if it does not find `memory: "1"`, it works as «without a provider».

## Operations

All of them accept `--root DIR`: the project. By default it is the current directory. Memory is separated by project: the `project_id` of `.kairos/project.json` if it exists and, if not, a local identifier derived from the root of the git repository.

### `memory status --json [--root DIR]`

No stdin. It does not use the network.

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

- `capabilities` says which operations are available. A claude-mem adapter that cannot give candidates does not include `candidates`. The operations that do not appear return `usage`.
- `capture`: the provider captures the sessions of this project. It is the same as `status.capture` of CLI v1.
- `sync` is `null` when the provider does not sync with any server. In kairos-mem it will be so until syncing arrives (F3).
- `warnings` (additive) warns of what the user must fix; for example, that custom-agents is also capturing sessions in the project.

### `memory save --json [--root DIR]`

Saves something that custom-agents wants to remember and that does not come out of the capture: for example, the conclusion of a retro or the close of a milestone.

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
  "source": { "plugin": "custom-agents", "id": "retro/2026-12-17-identity-oauth#3" },
  "category": "hito",
  "relations": [{ "predicate": "toca", "subject": "T-30", "object": "lib/cli.mjs", "evidence_quote": "T-30 toca lib/cli.mjs" }]
}
```

- `kind` can be `decision`, `lesson`, `milestone`, `relation`, `note` or `summary`. A provider that does not know the `kind` saves it as `note`.
- `category` (optional, up to 200 characters) and `relations` (optional) are for the milestones and the relations of the ledger, which no longer go through `call`. `relations` admits at most 30 elements `{predicate, subject, object, evidence_quote}`. `predicate` has to be from the closed list of Kairos (CA-70 v1: `tiene_tarea`, `toca`, `pertenece_a`, `tiene_artefacto`, `se_apoya_en`, `afecta_a`), and `evidence_quote` has to appear literally in `body`. custom-agents generates the relations. On sync, the provider translates them to `facts` and passes `category` to `payload.category`. A provider without a server saves them with the entry.
- `source.plugin` and `source.id` form the **idempotency key**: saving the same thing twice returns the same entry. If it is saved again with a different text, it replaces the previous one and records it (`replaced`).

stdout: `{"id": "km_01J…", "created": true, "replaced": false, "synced": false}`. `synced` becomes `true` only if it has already been uploaded. If not, the upload stays in the queue and is not an error.

### `memory search --json [--root DIR]`

stdin: `{"query": "migración de tokens", "area": "auth", "id": "km_01J…", "file": "lib/tokens.mjs", "kind": ["decision", "lesson"], "since": "2026-11-01", "limit": 10, "scope": "local"}`. All the fields are optional, but there has to be at least one of `query`, `area`, `id` or `file`. `limit` goes from 1 to 50, and is 10 by default. `file` finds the entries that list that file or name it in their text; it can be an absolute path of the project.

- `scope`: `local` (default) searches only on this disk. `all` adds the server if there is a session, and if there is none it degrades to local with `partial: true`. `server` searches only on the server, and if there is no session it fails with `not_logged_in`.

stdout, compact (layer 1 of the three-layer search):

```json
{
  "items": [
    { "id": "km_01J…", "kind": "decision", "title": "…", "excerpt": "≤ 240 caracteres", "area": "auth",
      "files": ["lib/tokens.mjs"], "created_at": "2026-12-16T18:00:00Z", "origin": "local", "source": { "plugin": "kairos-mem", "id": "session/…" } }
  ],
  "partial": false
}
```

The detail is requested with `memory search` and `id`, which also returns `body`, bounded to `max_chars` (4000 by default).

### `memory context --json [--root DIR]`

stdin: `{"purpose": "session_start", "max_chars": 6000, "initiative": "2026-12-16-identity-oauth"}`. `purpose` is `session_start`, `resume` or `task`.

stdout: `{"text": "Markdown listo para inyectar", "items": ["km_01J…"], "truncated": false}`. It is the same that the provider injects on its own at `SessionStart`. custom-agents asks for it when it needs context outside that moment, for example when resuming an initiative with `/work-resume`.

### `memory candidates --json [--root DIR]` and `memory candidates ack --json [--root DIR]`

Lesson candidates: patterns that repeat in several different sessions. They are computed with the same rule as today's `journal.py candidatas`: at least 2 sessions, at least 2 roots and a Jaccard of 0.6 or more.

stdin of `candidates`: `{"min_sessions": 2, "cursor": null, "limit": 20}`. stdout:

```json
{
  "items": [
    { "fingerprint": "c_9f2…", "category": "gotcha", "title": "…", "area": "auth",
      "body": "Texto de la propuesta, ya redactado", "occurrences": 3,
      "evidence": [{ "id": "km_01J…", "date": "2026-12-10", "session_id": "…", "file": "lib/tokens.mjs" }] }
  ],
  "cursor": "opaco"
}
```

custom-agents converts each candidate with `knowledge-curation.py propose`. Its `categoria`, `titulo`, `cuerpo`, `fuentes` and `tags` come from `category`, `title`, `body`, `evidence` and `area`.

`candidates ack` receives on stdin `{"fingerprint": "c_9f2…", "decision": "accepted", "canon_id": "LES-031"}`. `decision` can be `accepted`, `rejected` or `deferred`. custom-agents calls it with `deferred` after `propose`, and with `accepted` and `canon_id` when `knowledge-curator` approves, so that the provider does not offer that candidate again. With `accepted`, the provider links its entries with `canon_id`, but does not write the canon.

## Errors

Those of CLI v1, with their shape and their exit codes. In this contract:

| Exit | `code` | When |
|---:|---|---|
| 2 | `not_logged_in` | Only with `scope: "server"` without a session |
| 4 | `resource_mismatch` | `--root` is not a valid project or the binding does not match |
| 5 | `transient` | The local store is locked by another process for longer than the deadline, or the server fails with `scope: "server"` |
| 64 | `usage` | Invalid input or an operation that is not in `capabilities` |

The local operations never return `expired`, `insufficient_scope`, `rejected` or `uncertain`: sync problems are seen in `status.sync` and in `kairos-mem doctor`, and do not block custom-agents.

## Extension: enrichers (`enricher: "1"`)

A plugin can add to the session entries data of its domain that the provider does not know. custom-agents, for example, adds the initiative, the tasks that changed state and the markers of the usage-meter. `version --json` announces it in `contracts.enricher: "1"`.

- **Registration.** The plugin writes `~/.kairos/enrichers/<name>.json` with `{"command": ["<absolute executable>", "<absolute script>", …], "contract": "1"}`. `command` is an argv list. It is never a string, never a `.cmd` or `.bat`, and it runs without a shell.
- **When.** Only when a session is materialized, never in the teardown of `SessionEnd`.
- **Input on stdin.** `{"root", "session_id", "captured_at", "ficheros_tocados"}`. It never carries text of the turn, decisions or pending items.
- **Output on stdout.** `{"iniciativa", "regla_iniciativa", "tareas_cambiadas", "marcadores_cerrados"}`. The provider validates types and lengths and redacts it before saving it.
- **Deadline of 2 s.** If it expires, the provider kills the whole process tree. An expired deadline, a failure or invalid JSON neither block nor lose the session: the entry is materialized without those fields and with a warning of the reason.
- **Responsibilities.** The `/setup` of custom-agents writes the registration only if it detects `contracts.memory`, and its `/doctor` checks it. The rules of the initiative and their tests belong to custom-agents.

## Agreements with custom-agents (2026-12-17)

1. The milestones and the relations of the ledger go through `save`, with `category` and `relations`. The translation to Kairos `facts` is only in the provider. The canon still goes through `call publish_document`.
2. The candidates carry `body`, `area` and `evidence` with `date`, `session_id` and `file`, which is what `knowledge-curation.py propose` needs.
3. claude-mem adapter: `status`, `search` and `context`; `save` only if claude-mem exposes a stable write; `candidates`, no. Without `save`, custom-agents does not send milestones to that provider and says so in `/doctor`.
4. `docs/knowledge/journal/` is not deleted: after the one-time import it stays as a read-only history, and deleting it is for the user to decide. The import (`kairos-mem memory journal import`, outside this contract) does not repeat an entry already imported, because it recognizes it by the `session_id` of its frontmatter. It keeps the «conservada: …» mark of `## Avisos` and only discards what has a positive signature of garbage (see `docs/plan-extraccion.md` §5.4).
5. The enricher (option A) and its conditions, according to the previous section. `kairos-mem memory journal import` imports everything without the mark of the filter. `depurar --legacy` only lists what has a signature of garbage except the mark, and deleting it requires the explicit confirmation of the user in each run.
