[Español](upgrade-from-0.4.es.md)

# Upgrade from the Kairos client 0.4.x to `kairos-mem` 1.0

`kairos-mem` 1.0 replaces the `@daycry/kairos` 0.4.x package. It is not compatible with it: it uses neither `mp_` keys nor the stdio bridge, and it does not copy any runtime inside each project. It is a clean cut: the two do not run side by side.

> **If you need the memory in Kairos, the server has to be on 0.7.0 or later first.** The login of step 4 needs it. With an earlier version, `kairos-mem` keeps the memory on your computer only, unless you give it an API key in `KAIROS_MEM_TOKEN`. Stay on 0.4.x, with its key, until your server is updated. To know if it has the login, install `kairos-mem` (step 2) and run `kairos-mem login --url <Kairos url>`: it does not touch 0.4.x. See [Sync with Kairos](sync.md).

## What changes

| 0.4.x | 1.0 |
|---|---|
| `kairos install` in each project: it copies the runtime to `.kairos/runtime/`, and writes `.kairos/installation.json` and an `mp_` key in a file | A plugin (Claude Code, Codex or OpenCode) or the `.tgz` package of the release. The project only has `.kairos/project.json`, without secrets |
| The `mp_` key in a file (`--key-file`) | `kairos-mem login`: OAuth with Google, without keys to copy. The token lives outside the project, in `~/.kairos/tokens/` |
| The MCP through a local stdio bridge with the key | The remote MCP of Kairos (`<url>/mcp/`), with the OAuth of each client |
| The capture goes straight to the server | **Local first** memory: it is saved, searched and injected without an account. With a session, `kairos-mem sync` uploads it, and the hooks start it on their own |
| `code_*` tools (tree-sitter) | Not in 1.0 |

## Steps

1. **Disconnect 0.4 from each project.** First send what it still has to send: `node .kairos/runtime/<version>/bin/kairos.mjs sync --root .`, and repeat the same command with `status` instead of `sync` until `pending`, `admission_pending` and `unknown`, inside `phases`, are 0: after the next change, 0.4.x no longer lets you look or send. If it answers `automation_not_enabled`, there is nothing to send. Then keep a copy of the files that you are going to edit, and remove the `kairos` entry of the stdio bridge from the project's `.mcp.json`, `.codex/config.toml` or `opencode.json`, and the Kairos hooks from `.claude/settings.json`, `.codex/hooks.json` or `.opencode/plugins/`. Do not delete the key file or `.kairos/runtime/` yet: without them and the copies you cannot go back.
2. **Install `kairos-mem`.** In Claude Code: `claude plugin marketplace add daycry/kairos-mem` and then `claude plugin install kairos-mem@kairos-mem`. In Codex: `codex plugin marketplace add daycry/kairos-mem` and `codex plugin add kairos-mem@kairos-mem`. Without the plugin, `npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.5.1/daycry-kairos-mem-1.5.1.tgz` (the package is not in the npm registry yet).
3. **Link the project:** `kairos-mem setup --url <Kairos url> --project <id> --yes`. If you already had local memory in that repository, it moves to the partition of the project.
4. **Log in:** `kairos-mem login`, or `kairos-mem login --device` without a browser. In the consent page, tick the project it tells you.
5. **Without the plugin**, register the MCP and the hooks in each client: `kairos-mem setup --client all --yes`, and run the login command of each client that is shown. In Codex, with or without the plugin, also approve the `kairos-mem` hooks (`/hooks`).
6. **Check:** `kairos-mem doctor --online`.
7. **Delete what is left of 0.4**, once the check says that the login works: `.kairos/runtime/`, `.kairos/installation.json`, `.kairos/backups/`, `.kairos/.gitignore` (it hides `.kairos/project.json` from Git) and the key file. Then revoke the `mp_` key in the Kairos portal (**Proyecto → Claves**, Project → Keys; up to Kairos 0.7.0, **Configuración → Tokens y claves**), unless you use it in `KAIROS_MEM_TOKEN` or somewhere else. Kairos does not show a key again.

## If you use custom-agents

custom-agents 5.0.0 no longer has a journal of its own and uses `kairos-mem` as its memory provider. Import its journal (`docs/knowledge/journal/`) once with `kairos-mem memory journal import`, and review with `kairos-mem memory journal depurar --legacy` the old entries that look like garbage. They are only deleted if you confirm them with the code that the same listing gives. Until you upgrade to custom-agents 5.0.0, set `"sesion": {"journal": false, "captura": false}` in `.claude/dev.json`, so that the two do not capture at once (`kairos-mem memory status` warns if it happens).
