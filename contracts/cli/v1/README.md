[Español](README.es.md)

# `kairos-mem` CLI contract, version 1

> **Status: draft agreed** with the kairos and custom-agents sessions on 2026-12-16. It takes in CA-73 of the `identity-oauth` spec, extended with `status` and codes 5, 7 and 8. It is frozen when `kairos-mem` 1.0.0 is published. Until then, any change is announced to the consumers with the commit and the hashes.

This is the interface that other plugins, such as custom-agents, use to talk to Kairos through `kairos-mem`. The token format, the credential store and the files in `~/.kairos/` are **not** interface.

## Discovery

In this order: the `KAIROS_MEM_BIN` variable, then `kairos-mem` in the `PATH`, and then the `bin` field of `~/.kairos/install.json`. If the path found ends in `.mjs`, `.cjs` or `.js`, it is run with Node. **A `.cmd` or a `.bat` is never run**: on Windows they always go through `cmd.exe`, which does not escape `&`, `^` or `%` (CWE-78), and killing `cmd.exe` when a deadline expires leaves the grandchild `node` hanging. For an npm shim, the script it wraps is run with Node; if that script cannot be found, that candidate cannot be used. `~/.kairos/install.json` keeps in `bin` the absolute path of the entry `.mjs` (`bin/kairos-mem.mjs` of the package or of the plugin) and in `node` that of `process.execPath`, and never a shim. If the registered `bin` no longer exists, those in `installs` are tried in order. `installs` is the additive list of known installations (`{bin, node, version, contract, installed_via, seen_at}`): each profile of a client installs its own copy, and `bin` is the one with the highest version that exists and has been used in the last 30 days. **`install.json` only serves to locate the CLI:** there is one per user and it does not say that kairos-mem captures in the current profile, runtime or project. `@daycry/kairos-mem/discover` (`findKairosMem`) implements all this. On start, the consumer runs `version --json` and does not call if `contract` is not `"1"`.

## Commands

| Command | stdin | stdout with exit 0 | Schema |
|---|---|---|---|
| `kairos-mem version --json` | — | `{version, contract}` and, additively, `contracts: {cli, memory, enricher}` | [version.schema.json](version.schema.json) |
| `kairos-mem status --json [--root DIR] [--online] [--session-id ID [--session-at DATE]]` | — | `{logged_in, resource, project_id, scopes, expires_at, capture, kind, permissions, features, checked_at}` and, with `--session-id`, `session_captured` | [status.schema.json](status.schema.json) |
| `kairos-mem call <tool> --json [--root DIR] [--project ID] [--expect-resource URL] [--timeout-ms N]` | One JSON object with the arguments of the tool | The result of `tools/call`, unchanged | [call-result.schema.json](call-result.schema.json) |
| `kairos-mem token --resource <url>` | — | `{token, expires_at}` | [token.schema.json](token.schema.json) |

- In `status`, `kind`, `permissions` and `features` come from the last answer of `GET /v1/auth/me` (§9 of the Kairos OAuth contract, `docs/contracts/kairos-oauth-clients.md`), and `checked_at` says when it was read. `permissions` is what the token can do in the project of the binding; if it is `[]`, the token does not reach that project. `scopes` are the OAuth scopes (`read`, `write`), not permissions. Without `--online`, `status` does not use the network. With `--online`, it queries `/v1/auth/me` at that moment and, if that fails, returns a typed error.
- `resource` is `<url>`, the `/v1` resource that the `kairos-mem` token uses. Kairos accepts that token both on `/v1` and on `/mcp`.
- **Did kairos-mem capture this session?** Another plugin that keeps its own journal asks this with `--session-id` before saving its entry. It does not use the network. An earlier version answers `usage` (64).
  - `session_captured: true`: the kairos-mem hooks ran in that session and project with capture on. It does not mean that there is an entry: the filter discards trivial sessions and the user can forget one. In both cases, the other plugin must not save it.
  - `false`: it is known that they did not run. It requires `--session-at`, a moment of the session in RFC 3339, because this can only be stated if the record already existed then and has not failed since that date.
  - `null`: it is not known (without `--session-at`, a record later than the session or restarted by a failure, more than 45 days, or capture was off).
- **`capture: false` is a decision of the user:** nobody captures that project. Another plugin does not make up for it with its own capture.
- `--root` chooses the project binding, `.kairos/project.json`. By default the current directory is used.
- `--project`: if it does not match the binding, it returns `resource_mismatch` and sends nothing.
- `--expect-resource <url>` (since 1.10.0): the call is only sent to that Kairos instance. It goes with `--project` when the project also matters, because two instances can have the same `project_id`.
  - It is compared with the `resource` of the binding, whole and with its path, the same one that `status` returns. The value is normalized first: scheme and host in lower case, without default port, final slash, query or fragment.
  - If they differ, or the project has no binding, `resource_mismatch`, before looking at the session and before any request: a wrong instance is a 4 also without a session. The message names no address.
  - An empty value, one that is not an http(s) URL, or one with a user or a password, is `usage` (64). It is never taken as if the option were missing.
  - The binding is read once for each call: the instance compared is the one that receives the request.
  - **How to know if it is there:** by the `version` of `version --json`, 1.10.0 or later. An earlier version answers `usage` (64) and sends nothing, but that code has other causes, so it does not serve to detect it.
- `--timeout-ms` is the total deadline of the call, imposed by the consumer.
- In `call`, a result with `isError: true` exits with 0: the tool returned it, it is not a transport failure.
- `token` is an advanced command. custom-agents does not use it: it does everything with `status` and `call`, so the token does not enter its process.

## Errors

Any failure writes to stdout a single object that conforms to [error.schema.json](error.schema.json) and exits with the fixed code of [exit-codes.json](exit-codes.json):

| Exit | `code` | When | What the consumer does |
|---:|---|---|---|
| 2 | `not_logged_in` | There is no session for that `resource` | `kairos-mem login` |
| 3 | `expired` | The session has expired locally, or the server answered 401 `invalid_token`: token expired, revoked or user disabled | `kairos-mem login` |
| 4 | `resource_mismatch` | The `resource`, the `--expect-resource` or the `--project` do not match; nothing has been sent | Fix the configuration |
| 5 | `transient` | Network failure before sending, a 5xx on a read, or a 429 or 503 (with `retry_after` if it comes) | Retry |
| 6 | `insufficient_scope` | The token does not have the level needed | `kairos-mem login --scope write` |
| 7 | `rejected` | Definitive refusal by the server (403, 404, 409, 422…), with `server_code` and `http_status`. A 403 or a 404 on a project mean that the token no longer reaches it (§10 of the Kairos OAuth contract) | Dead-letter, no retry |
| 8 | `uncertain` | A write was cut after sending the body | Reconcile with `event_status`; never discard |
| 64 | `usage` | Invalid arguments or stdin | Fix the call |

Diagnostics go to stderr. **No field, message or log contains the token**; only `token` shows it, and only on its stdout.

## Evolution

Within version 1 there are only additive changes: new optional fields in the output, new options and new error codes with a new exit. Consumers must ignore the fields they do not know. Removing or changing a field, an option or an exit code requires moving to `contract: "2"` and creating the `v2/` folder.

## Examples

[examples/](examples/) contains one file per case, with `command`, `stdin` (when there is one), `exit` and `stdout`. They serve as the source for the test doubles of the consumers. `tests/contract-cli.test.mjs` checks that each example conforms to its schema and that its exit matches `exit-codes.json`.

To vendor it, copy this folder and note the commit of `daycry/kairos-mem` and the sha256 of each file.
