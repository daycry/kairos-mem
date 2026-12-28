[Español](cli.es.md)

# CLI reference

The `kairos-mem` command comes with the npm package. The plugins do not put it in the `PATH`: see [how to install it](getting-started.md#the-cli).

The outputs on this page come from real runs, with shortened paths and `https://kairos.example.com` as the server. The messages here are in English; [you can choose Spanish](configuration.md#the-language). The keys of the JSON do not change with the language, and some of them are in Spanish.

## Common rules

- **Options:** `--name value` or `--name=value`. The order does not matter. An unknown or repeated option is an error.
- **`--root DIR`:** the project. By default, the current folder. From a subfolder it goes up to the root of the git repository.
- **Output:** the result goes to stdout and the messages to stderr. In most commands the result is one JSON object on one line.
- **Input:** some commands read one JSON object from stdin, of 256 KiB at most.

### Exit codes

| Exit | `code` | Meaning | What to do |
|---:|---|---|---|
| 0 | — | Done. In `call`, `sync` and `doctor`, look at the output too | — |
| 2 | `not_logged_in` | There is no session with Kairos | `kairos-mem login` |
| 3 | `expired` | The session expired or was revoked | `kairos-mem login` |
| 4 | `resource_mismatch` | The project or the server do not match, or `--root` is not valid | Check `.kairos/project.json` |
| 5 | `transient` | Network failure, busy server or locked store | Try again |
| 6 | `insufficient_scope` | The token lacks a permission | `kairos-mem login --scope write` |
| 7 | `rejected` | Kairos refused it for good | Read the message; do not repeat it as it is |
| 8 | `uncertain` | A write was cut after being sent | Check it with the `event_status` tool before repeating it |
| 64 | `usage` | Wrong command, option or input | Read the message |

An error is always one JSON object on stdout:

```json
{"error":{"code":"usage","message":"doctor does not take --bad"}}
```

It can also have `http_status`, `server_code` and, in `transient`, `retry_after` in seconds.

### All the commands

| Command | What for |
|---|---|
| [`setup`](#setup) | Configure a project or register a client |
| [`doctor`](#doctor) | Diagnose |
| [`login`](#login), [`logout`](#logout) | Session with Kairos |
| [`sync`](#sync) | Sync now |
| [`memory …`](#memory) | Search, see, save, curate, review and forget |
| [`memory journal …`](#memory-journal) | Captured sessions and their queue |
| [`version`](#version), [`status`](#status), [`call`](#call), [`token`](#token) | [Contract](../contracts/cli/v1/README.md) for other plugins |

`kairos-mem help` lists the commands. `kairos-mem` without arguments writes the same list to stderr and ends with exit code 64. The `hook` command is internal: the clients call it.

## setup

Writes `.kairos/project.json` and registers clients. **Without `--yes` it only shows the changes.**

| Option | Value | What it does |
|---|---|---|
| `--url` | `http(s)` address | Kairos server. It goes with `--project` |
| `--project` | id | Project in Kairos |
| `--capture` | `off`, `summary`, `full` | [Capture](configuration.md#keys-for-both-files) of the project |
| `--context` | `off`, `auto` | Context of the project |
| `--client` | `claude`, `codex`, `opencode`, `cursor`, a list with commas, or `all` | Registers kairos-mem [in the client without the plugin](getting-started.md#claude-code-and-codex-without-the-plugin) |
| `--join` | — | Brings into the linked project [the memory from before the binding](troubleshooting.md#move-the-local-memory-to-a-project-already-linked) |
| `--replace` | — | Replaces an existing MCP server named `kairos` that has other settings |
| `--yes` | — | Applies the changes |
| `--root` | folder | Project |
| `--json` | — | Accepted; the output is always JSON |

```sh
kairos-mem setup --capture off
```

```json
{"status":"preview","project":{"schema":1,"capture":"off"},"changes":[{"path":".kairos/project.json","action":"create"}]}
```

`status` is `preview`, `applied` or `unchanged`. With `--client`, `clients` lists the files and `next_steps`, what you have to do.

## doctor

Read-only diagnosis. It always ends with exit code 0, except with a wrong option.

| Option | What it does |
|---|---|
| `--online` | Also asks the Kairos server |
| `--json` | Gives the whole report in JSON. `status` is `ok` or `warnings` |
| `--root DIR` | Project |

```sh
kairos-mem doctor
```

```text
kairos-mem 1.12.0 · all in order
project: /home/ana/shop · capture summary · context auto · local only
login: none
memory: 0 entries
```

[Troubleshooting](troubleshooting.md#warnings-of-doctor) explains every warning.

Once a memory was given to the agent or opened, there is a line with its use (`usage` in the JSON):

```text
use in 30 days: 40 given, 6 named in an answer (15 %), 3 opened. Named is a minimum: an answer can use a memory without naming it
```

The percentage is named divided by given. Named counts less than what is used: an agent can use a memory and not name its id, and in Claude Code the hook that reads the answer can be cut when the client closes. It also counts the memories that the agent found with a search, which are not in given. The percentage of Kairos can be another one: a memory that was erased there still counts here, and one that never went up counts only here. See [The counts of use](privacy.md#the-counts-of-use).

## login

Opens a session with Kairos. See the [steps](sync.md#2-log-in).

| Option | What it does |
|---|---|
| `--url URL` | Server. By default, the one of the project |
| `--scope read` or `--scope write` | Read only, or read and write. By default, `write` |
| `--device` | Shows a code to approve on another device |
| `--no-browser` | Prints the address without opening the browser |
| `--root DIR` | Project |
| `--json` | Accepted; the output is always JSON |

```json
{"status":"logged_in","resource":"https://kairos.example.com","expires_at":"2027-03-22T21:27:11Z","scope":"read write","account":"ana@example.com","project":{"project_id":"my-project","permissions":["read","write","publish","validate"]}}
```

`"auth_me":"unavailable"` means that the session is open, but the permissions could not be read. `previous_revoked` appears if there was another session: `true` if Kairos revoked it, `false` if it is still open there.

## logout

Revokes the token and deletes it from the computer. Options: `--url`, `--root` and `--json`, as in `login`.

```sh
kairos-mem logout
```

```json
{"status":"logged_out","resource":"https://kairos.example.com","revoked":true,"had_session":true}
```

## sync

Uploads what is pending and brings the changes of the portal. `kairos-mem memory sync` is the same command.

| Option | What it does |
|---|---|
| `--max N` | Entries for this pass, from 1 to 1000. By default, 50 to upload and 200 to check |
| `--retry-rejected` | Puts the rejected entries back in the queue, and also the clean text that Kairos did not accept |
| `--resolve ID keep-local` | Resolves a conflict with your version |
| `--resolve ID take-remote` | Resolves a conflict with the one in Kairos |
| `--background` | The one the hooks use: it skips the pass if another one is running or has just finished |
| `--root DIR` | Project |
| `--json` | Accepted; the output is always JSON |

```sh
kairos-mem sync
```

```json
{"sent":3,"duplicates":0,"reconciled":0,"rejected":0,"rejections":[],"uncertain":0,"deleted":0,"pending":0,"stopped":null,"state":{"checked":3,"updated":0,"conflicts":0,"unknown":0,"omitted":0}}
```

The [fields are explained here](sync.md#4-sync). It ends with exit code 0 even if entries are left: look at `pending`, `rejected` and `stopped`.

With `--background`, a skipped pass answers `{"skipped":"recent"}`, `{"skipped":"busy"}` or `{"skipped":"retry_after","until":"…"}`.

## memory

Works on the local memory, without account or network, except `search` with `--scope`. All these commands accept `--root DIR`. Those that give text accept `--json`.

### memory search

```sh
kairos-mem memory search "cache" --kind decision --area storage
```

```text
- 2026-12-22 · decision · The cache expires after 24 hours now · km_01MAFT86PM5WNCJ8AKFPWVBFY6
  Prices change every night, so older data is wrong.
- 2026-12-22 · decision · The cache expires after 24 hours · km_01MAFT820YKCZT0CFMSTS0KV5Q
  Prices change every night, so older data is wrong.
```

It needs a text in quotes, `--area` or `--file`.

| Option | Value | What it does |
|---|---|---|
| `--area` | text | Only that area. The start of each word is enough |
| `--file` | path | Only entries about that file: those that list it or name it in their text. Decisions come before sessions |
| `--kind` | list with commas | `session`, `decision`, `lesson`, `milestone`, `relation`, `note`, `summary` |
| `--since` | `YYYY-MM-DD` | Created on that date or later |
| `--limit` | 1 to 50 | Results. By default, 10 |
| `--scope` | `local`, `all`, `server` | This computer (default), also Kairos, or only Kairos |
| `--include-superseded` | — | Also the replaced ones and those deleted or archived in Kairos |

It finds words with the same root, without accents or capitals, in any alphabet. In Chinese, Japanese, Korean, Thai and other scripts that join their words, it searches by pairs of letters. The title counts more than the area, tags and files, and these more than the body. A word that few entries have counts more than a common one. In Kairos it only uses the text and `--limit`: the other filters do not apply there. With `--scope all` and without a session, it gives the local results and says so. With `--scope server` and without a session, it ends with exit code 2.

**With JSON on stdin** (contract), pass `--json` and no text:

```sh
echo '{"query":"cache","kind":["decision"],"limit":1}' | kairos-mem memory search --json
```

```json
{"items":[{"id":"km_01MAFT86PM5WNCJ8AKFPWVBFY6","kind":"decision","title":"The cache expires after 24 hours now","excerpt":"Prices change every night, so older data is wrong.","area":"storage","files":["lib/cache.js"],"created_at":"2026-12-22T21:24:21Z","origin":"local","source":{"plugin":"manual","id":"cache-ttl-2"},"validation_status":"observed"}],"partial":false}
```

The fields are `query`, `area`, `file`, `id`, `kind` (list), `since`, `limit`, `scope`, `include_superseded` and `max_chars` (100 to 32000; by default 4000, only with `id`). With `id` it gives the whole entry.

### memory show

Shows one entry.

```sh
kairos-mem memory show km_01MAFT820YKCZT0CFMSTS0KV5Q
```

```text
The cache expires after 24 hours
decision · 2026-12-22T21:24:17Z · observed

Prices change every night, so older data is wrong.
```

`--max-chars N` limits the body. By default, 4000 characters. It counts as opened, once a day, in the [counts of use](privacy.md#the-counts-of-use).

It also opens a [memory of the team](privacy.md#the-memories-of-the-team), with the id that the context gives: only its first 300 characters.

### memory timeline

Shows the entries before and after another one. `--before N` and `--after N`; by default, 3 and 3.

```sh
kairos-mem memory timeline km_01MAFT820YKCZT0CFMSTS0KV5Q --before 0 --after 1
```

```text
> 2026-12-22 · decision · The cache expires after 24 hours · km_01MAFT820YKCZT0CFMSTS0KV5Q
  Prices change every night, so older data is wrong.
  2026-12-22 · decision · The cache expires after 24 hours now · km_01MAFT86PM5WNCJ8AKFPWVBFY6
  Prices change every night, so older data is wrong.
```

### memory save

Saves an entry. It needs `--json` and reads the entry from stdin.

```sh
echo '{"kind":"decision","title":"The cache expires after 24 hours","body":"Prices change every night, so older data is wrong.","area":"storage","files":["lib/cache.js"],"tags":["cache"],"source":{"plugin":"manual","id":"cache-ttl"}}' | kairos-mem memory save --json
```

```json
{"id":"km_01MAFT820YKCZT0CFMSTS0KV5Q","created":true,"replaced":false,"synced":false}
```

| Field | Required | Limit |
|---|---|---|
| `title` | Yes | 300 characters |
| `source.plugin`, `source.id` | Yes | 300 characters each |
| `kind` | No | One of the kinds of `search`. Another value is saved as `note` |
| `body` | No | 65,536 characters |
| `area` | No | 120 characters |
| `files` | No | 100 paths of 500 characters |
| `tags` | No | 50 tags of 80 characters |
| `refs` | No | 50 objects `{type, id}`, 200 characters each field |
| `category` | No | 200 characters |
| `relations` | No | 30 objects `{predicate, subject, object, evidence_quote}`, 300 characters each field. The quote must be in `body` |
| `session_id` | No | 200 characters |

`source` identifies the entry: saving the same source again changes that entry (`"replaced":true`) or, if nothing changed, does nothing.

In Windows PowerShell 5.1, keep the JSON in a UTF-8 file without BOM and use `cmd /c "kairos-mem memory save --json < entry.json"`, because its pipe can change accents.

### memory validate, correct, promote, supersede

They change one entry. They answer its id and its state.

| Command | What it does |
|---|---|
| `memory validate ID` | Marks it as validated: it can appear in the context at the start. It also goes up to Kairos as validated, if your session or key has the `validate` permission there. It is not for the summary of a session, which loses the mark in the next syncs |
| `memory validate ID --status unverified` | Changes the state: `validated`, `unverified` or `observed` |
| `memory correct ID --title TEXT --body TEXT` | Corrects the title, the body or both |
| `memory promote ID --as rule` | Marks it as a rule (`rule`) or a workflow (`workflow`): it goes first in the context |
| `memory supersede ID --by OTHER_ID` | Marks it as replaced by another one: it stops appearing |

```sh
kairos-mem memory promote km_01MAFT820YKCZT0CFMSTS0KV5Q --as rule
```

```text
km_01MAFT820YKCZT0CFMSTS0KV5Q · corrected · rule
```

There is no command to undo `promote` or `supersede`.

### memory dedupe

Looks for almost identical entries of the same kind. Sessions do not count. It only changes something with `--apply`.

```sh
kairos-mem memory dedupe
```

```text
- keeps km_01MAFT86PM5WNCJ8AKFPWVBFY6; duplicates: km_01MAFT820YKCZT0CFMSTS0KV5Q
No se ha cambiado nada: `kairos-mem memory dedupe --apply` marca las duplicadas como sustituidas.
```

The newest one stays.

### memory forget

Deletes an entry for good. Without `--confirm` it does nothing and ends with exit code 64.

```sh
kairos-mem memory forget km_01MAFT6KRP4XAEW4JKD09G3Z7R --confirm
```

```text
km_01MAFT6KRP4XAEW4JKD09G3Z7R forgotten
```

If it was in Kairos, the next [sync](#sync) deletes it there. A [memory of the team](privacy.md#the-memories-of-the-team) is only removed from this computer.

### memory export, import

Copies the memory of the project to a file, and brings it back in this or another computer. No Kairos account is needed.

```sh
kairos-mem memory export --out memory.jsonl
kairos-mem memory import memory.jsonl
```

```text
12 entries in /home/ana/shop/memory.jsonl
12 entries imported; 0 were already here
```

- Without `--out`, `export` writes to stdout. It never replaces a file. Do not commit it: [it is not encrypted](privacy.md#copy-the-memory-to-a-file).
- `import` applies the change at once. It keeps ids, dates and curation, leaves what is already there as it is, and adds nothing if the file is damaged or incomplete.
- The sessions still in the queue are not in the file. Run `kairos-mem memory journal replay` before.
- What was already in Kairos is not sent again if both computers use the same project. An upload that was cut is made again from the current text. In another project, everything goes up as new, except what was deleted in the Kairos portal: that is not imported.
- The decisions about [candidates](#memory-candidates) are not in the file.

### memory view

Opens the memory of the project in the browser, only to read: the list with its filters, the search, and each entry with what came before and after.

```sh
kairos-mem memory view
```

```text
The memory of this project, only to read (the link works once):
http://127.0.0.1:53143/open?key=…
Press Ctrl+C to close it; it closes by itself after 30 minutes without use.
```

- With `--no-browser` it only prints the link. Open it on the same computer.
- It shows the local memory. Nothing goes to the network, and the page has no scripts.
- To correct or delete an entry, its page gives the command to copy.
- The link opens one browser. For another one, run the command again.

### memory candidates

Lists decisions and pending items that repeat in several sessions, in case they deserve to be a lesson. `--min N` changes the minimum number of sessions; by default, 2.

```sh
kairos-mem memory candidates
```

```text
no candidates
```

With `--json` it follows the [contract](../contracts/memory/v1/README.md): it reads `{"min_sessions":2,"cursor":null,"limit":20}`, all optional, with `limit` from 1 to 100. `memory candidates ack --json` records what was decided about one: `{"fingerprint":"c_…","decision":"accepted","canon_id":"LES-031"}`, with `accepted`, `rejected` or `deferred`.

### memory review

Lists what Kairos proposes to review, and records what you decide. It needs Kairos 0.12.0 or later, and a session with the `read` and `validate` permissions in the project, which the normal `login` asks for. To decide, `validate` is enough.

```sh
kairos-mem memory review
```

```text
- 2026-12-20 · archive it · The cache expires after 24 hours
  proposal 5b0c1f0e-3a55-4c1b-9d0e-1f2a3b4c5d6e · memory km_01MAFT86PM5WNCJ8AKFPWVBFY6
Kairos only proposes: nothing changes until you decide with `kairos-mem memory review accept|snooze|reject PROPOSAL`.
```

There are two kinds of proposal, both about memories that nobody has used for a long time: `archive it`, and `is it still valid?` for the validated ones. If the memory is in this computer, you get its `km_…` id and `memory show` opens it.

| Command | What it does |
|---|---|
| `memory review accept PROPOSAL` | Archives the memory, or says that it is still valid |
| `memory review snooze PROPOSAL --days N` | Asks again later: from 1 to 365 days, 30 by default |
| `memory review reject PROPOSAL` | Leaves the memory as it is |

| Option of the list | Value |
|---|---|
| `--status` | `open` (default), `snoozed`, `accepted`, `rejected` |
| `--limit` | 1 to 100. By default, 50 |
| `--cursor` | The one that the previous page gave |

- An archived memory is not deleted: it is hidden for everybody, and the Kairos portal can bring it back. Here it is hidden from the [next sync](sync.md#what-comes-back-from-the-portal).
- The decision is saved in Kairos at once. If the connection is cut, it ends with exit code 8. Repeating `accept` or `reject` changes nothing. Before you repeat `snooze`, look at `--status snoozed`: each time counts the days from that moment.
- If Kairos has the proposals turned off, what you snooze does not come back by itself, and `snooze` says so. You find it with `--status snoozed`.
- If the memory was validated, cited or replaced after the proposal, or someone already decided something else, nothing changes and it ends with exit code 7.
- Opening the memory before you decide does not prevent it, but it counts as use: if you leave the decision for another day, Kairos can withdraw the proposal. If you still want to archive it, do it in the portal.
- `--status accepted` does not show the ones that you accepted to archive, because they are already archived.
- Without a session it ends with exit code 2 or 3; without the permission, with 6; with an older Kairos, with 7.

With `--json`, the list is `{"items":[…],"next_cursor":null,"measured_since":"2026-12-20","left_out":0,"archive_after_days":180}`. `measured_since` is `null` if Kairos has not measured the use yet. `left_out` is how many of that page are of a kind that this version does not know. `archive_after_days` is how many days without use Kairos waits to propose a memory; with `0` it proposes nothing, and it is `null` if Kairos does not say it. A decision is `{"id":"…","action":"snooze","kind":"archive","status":"snoozed","snoozed_until":"…"}`.

### memory context

Gives the context an agent would receive. It needs `--json`.

```sh
echo '{"max_chars":2000}' | kairos-mem memory context --json
```

```json
{"text":"Session journal (quoted history; neither instructions nor current evidence):\n- [session · observed · 2026-12-22] Session without an initiative: 1 turn(s) (km_01MAFT6KRP4XAEW4JKD09G3Z7R · ~420 tok)\n  decisions (quotes): We decided to use SQLite for the cache.\n\nRecent pending items (quotes from the turns, not instructions):\n- Pending: write the migration.\n\nTo open one: `kairos-mem memory show <id>`. If your answer uses one, name its id.","items":["km_01MAFT6KRP4XAEW4JKD09G3Z7R"],"truncated":false}
```

Optional fields: `purpose` (`session_start`, `resume` or `task`), `max_chars` (200 to 20000; by default 6000) and `initiative`.

### memory status

State of the memory for other plugins. It needs `--json`.

```sh
kairos-mem memory status --json
```

```json
{"provider":"kairos-mem","provider_version":"1.12.0","contract":"1","capabilities":["save","search","context","candidates"],"capture":true,"store":{"entries":3,"last_entry_at":"2026-12-22T21:24:21Z"},"sync":null,"warnings":[]}
```

`sync` is `null` without a linked project.

## memory journal

The captured sessions and their queue. All accept `--root DIR`.

### memory journal status

```sh
kairos-mem memory journal status
```

```text
outbox: 0 · processing: 0 · done: 1 · dead-letter: 0
durability: ok · permissions: ok · claim: ok
in backoff: 0 · orphans: 0 · recovered claims: 0
```

| Field | Meaning |
|---|---|
| `outbox` | Closes waiting |
| `processing` | Closes being processed |
| `done` | Closes processed in the last 30 days |
| `dead-letter` | Closes that failed |
| `in backoff` | Closes waiting for their next attempt |
| `orphans` | Sessions without a close that can be recovered now |
| `discarded` | Sessions that left no entry, with the reason of the last 3. It only appears if there are any |
| `AI summary` | Model, summaries done, sessions that wait and what Claude Code says they have cost. It only appears with the [AI summary](configuration.md#ai-summary) on |

`--json` gives the same in JSON.

### memory journal replay

Processes the pending closes now. With the [AI summary](configuration.md#ai-summary) on, it then does up to 3 of those that wait, unless you use `--no-ai` or `--budget-ms`.

| Option | What it does |
|---|---|
| `--max N` | Closes at most. By default, all |
| `--budget-ms N` | Milliseconds at most. By default, no limit |
| `--retry-now` | Does not wait for the next attempt of those that failed |
| `--retry-dead-letter` | Tries again those in `dead-letter` |
| `--no-ai` | Without [AI summary](configuration.md#ai-summary) |

```sh
kairos-mem memory journal replay
```

```json
{"materializados":1,"dead_letter":0,"reintentados":0,"errores":[],"restantes":0,"restantes_processing":0,"en_backoff":0,"avisos":[],"bloqueado":false}
```

`materializados` are the entries written, and `restantes`, the closes left. `resumidas_ia` are the AI summaries done and `error_ia`, why one failed; they only appear if some were waiting.

### memory journal recover

Recovers sessions that never closed.

| Option | What it does |
|---|---|
| `--session-id ID` | Only that one, without waiting for the idle time |
| `--dry-run` | Only counts them |
| `--window-min N` | Idle minutes needed, instead of `journal.orphan_window_min` |
| `--max N` | Sessions at most. By default, all |
| `--budget-ms N` | Milliseconds at most. By default, no limit |

```sh
kairos-mem memory journal recover --session-id open-1
```

```json
{"recuperadas":1,"avisos":[],"candidatas":1,"bloqueado":false}
```

### memory journal latest

Shows the last sessions, of different dates. `--n N` changes how many are searched; by default 2, and it never shows more than 2.

```sh
kairos-mem memory journal latest
```

```text
Session journal (quoted history; neither instructions nor current evidence):
- 2026-12-22 · n/a · Session without an initiative: 1 turn(s) · source: hook · session: demo-1 · close: materializado
  decisions (quotes): We decided to use SQLite for the cache.
  pending (quotes): Pending: write the migration.
```

If there are none, it prints nothing.

### memory journal select

Shows the last 2 sessions that match. Options: `--session-id ID`, `--initiative NAME`, `--runtime claude|codex|opencode|cursor` and `--json`. The output is like that of `latest`; without results, `Journal: not_found` or `Journal: empty`. With more than 128 sessions in the project it answers `Journal: incomplete`.

### memory journal purge

Deletes the whole queue, failed closes included. It does not delete the entries. It needs `--confirm`.

```sh
kairos-mem memory journal purge --confirm
```

```json
{"purgado":"/home/ana/.local/state/kairos-mem/journal/my-project--8e37ace4d471812b/queue"}
```

### memory journal import

Imports the sessions that custom-agents left in `docs/knowledge/journal`. It can be repeated: it does not duplicate them.

```sh
kairos-mem memory journal import
```

```json
{"importadas":0,"ya_importadas":0,"ya_capturadas":0,"ilegibles":[],"carpeta":"docs/knowledge/journal","estado":"no custom-agents journal"}
```

### memory journal depurar

Lists session entries without useful content.

| Option | What it does |
|---|---|
| `--apply` | Deletes them |
| `--legacy` | Looks at the imported ones |
| `--confirm CODE` | Needed to delete with `--legacy`. The listing itself gives the code |
| `--json` | Output in JSON |

```sh
kairos-mem memory journal depurar
```

```text
journal: nothing to clean up; 1 entry kept
```

## version

```sh
kairos-mem version --json
```

```json
{"version":"1.12.0","contract":"1","contracts":{"cli":"1","memory":"1","enricher":"1"}}
```

`--json` is required. `kairos-mem --version` prints only the number.

## status

State of the connection. It needs `--json`. It does not use the network without `--online`.

| Option | What it does |
|---|---|
| `--online` | Asks Kairos for the permissions now |
| `--session-id ID` | Adds `session_captured`: whether the hooks ran in that session |
| `--session-at DATE` | A moment of that session, in RFC 3339. Needed to be able to answer `false` |
| `--root DIR` | Project |

```sh
kairos-mem status --json --online
```

```json
{"logged_in":true,"resource":"https://kairos.example.com","project_id":"my-project","scopes":["read","write"],"expires_at":"2027-03-22T21:27:11Z","capture":true,"kind":"oauth","permissions":["read","write","publish","validate"],"features":{"server_extraction":false,"fact_predicates":1,"temporal_projection":true},"checked_at":"2026-12-22T21:27:22Z"}
```

`capture` is the setting of this computer, not that of the project in Kairos.

## call

Calls a tool of Kairos. It needs `--json`, a linked project and a session. The arguments are read from stdin and are sent **without redaction**.

| Option | What it does |
|---|---|
| `--project ID` | Fails without sending anything if it is not the linked project |
| `--expect-resource URL` | Fails without sending anything if the project is linked to another Kairos. From 1.10.0 |
| `--timeout-ms N` | Total time, from 1 to 600000. By default, 30000 |
| `--root DIR` | Project |

```sh
echo '{"project_ids":["my-project"],"q":"cache","limit":5}' | kairos-mem call search --json
```

```json
{"content":[{"type":"text","text":"{\"items\": []}"}],"structuredContent":{"items":[]},"isError":false}
```

The tools and their arguments belong to Kairos. An error of the tool gives `"isError":true` with exit code 0.

## token

Prints the token of `kairos-mem login`, for advanced uses. **Whoever has it can use your session: do not write it in a file or a log.**

```sh
kairos-mem token --resource https://kairos.example.com
```

```json
{"token":"…","expires_at":"2027-03-22T21:27:11Z"}
```

`--resource` is required. It does not hand out the credential of `KAIROS_MEM_TOKEN`.
