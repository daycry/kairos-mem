[Español](upgrade-from-0.4.es.md)

# Upgrade from the Kairos client 0.4.x to `kairos-mem` 1.0

`kairos-mem` 1.0 replaces the `@daycry/kairos` 0.4.x package. It is not compatible with it: it uses neither `mp_` keys nor the stdio bridge, and it does not copy any runtime inside each project. It is a clean cut: the two do not run side by side.

> **If you need the memory in Kairos, the server has to be on 0.7.0 or later first.** The login of step 5 needs it. With an earlier version, `kairos-mem` keeps the memory on your computer only, unless you give it an API key in `KAIROS_MEM_TOKEN`. Stay on 0.4.x, with its key, until your server is updated. To know if it has the login, install `kairos-mem` (step 3) and run `kairos-mem login --url <Kairos url>`: it does not touch 0.4.x. See [Sync with Kairos](sync.md).

## What changes

| 0.4.x | 1.0 |
|---|---|
| `kairos install` in each project: it copies the runtime to `.kairos/runtime/`, and writes `.kairos/installation.json` and an `mp_` key in a file | A plugin (Claude Code, Codex or OpenCode) or the `.tgz` package of the release. The project only has `.kairos/project.json`, without secrets |
| The `mp_` key in a file (`--key-file`) | `kairos-mem login`: OAuth with Google, without keys to copy. The token lives outside the project, in `~/.kairos/tokens/` |
| The MCP through a local stdio bridge with the key | The remote MCP of Kairos (`<url>/mcp/`), with the OAuth of each client |
| The capture goes straight to the server | **Local first** memory: it is saved, searched and injected without an account. With a session, `kairos-mem sync` uploads it, and the hooks start it on their own |
| `code_*` tools (tree-sitter) | Not in 1.0 |

## Steps

1. **Empty the queue of 0.4 in each project.** Do it before you change any file: after step 2, 0.4.x no longer lets you look, send or drop (`managed_hook_changed`). Run these commands in the project, with your version in the path. If they answer `automation_not_enabled`, the project does not capture and you can go to step 2. If you turned the capture off while something was still to be sent, turn it on again first.

   ```sh
   node .kairos/runtime/<version>/bin/kairos.mjs sync --root .
   ```

   ```sh
   node .kairos/runtime/<version>/bin/kairos.mjs status --root .
   ```

   If `sync` answers `dispatcher_start_timeout`, or `status` answers `dispatcher_not_running`, run `sync` again.

   Repeat `status` until `pending`, `admission_pending`, `unknown` **and `failed`**, inside `phases`, are 0, and also the `admission_pending` outside `phases`: those captures are only in the memory of a process, and they are lost if you turn off the computer. A capture that used up its five attempts stays in `failed`, and `sync` does not try it again. `attention` lists up to 20 of them with their `event_id`. For each one, send it again or drop it:

   ```sh
   node .kairos/runtime/<version>/bin/kairos.mjs queue-retry --event-id <id> --root . --yes
   ```

   ```sh
   node .kairos/runtime/<version>/bin/kairos.mjs queue-retire --event-id <id> --root . --yes
   ```

   `queue-retire` loses that capture if it never reached the server. It is the only way out for one with `capture_source_corrupt`. One with `capture_processing_failed` is already on the server: if it comes back to `failed`, drop it.
2. **Disconnect 0.4 from each project.** Do steps 1 and 2 in **all** your projects before you go on. The plugin of step 3 captures in all of them, so in one that is still on 0.4 each session would go to Kairos twice. And Codex does not start in a project that still has the old entry when the new one of step 6 is in `~/.codex/config.toml` (`url is not supported for stdio`). Keep a copy of the files that you are going to edit. Then remove the `kairos` entry of the stdio bridge from the project's `.mcp.json`, `.codex/config.toml` or `opencode.json`, and the Kairos hooks from `.claude/settings.json`, `.codex/hooks.json` or `.opencode/plugins/`. Do not delete the key file or `.kairos/runtime/` yet: without them and the copies you cannot go back. If you go back after step 6, also remove `[mcp_servers.kairos]` from `~/.codex/config.toml`.
3. **Install `kairos-mem`.** The next steps use the `kairos-mem` command, and the plugins do not put it in the `PATH`: install the package always, also with a plugin (it is not in the npm registry yet).

   ```sh
   npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.10.1/daycry-kairos-mem-1.10.1.tgz
   ```

   And the plugin of your client. In Claude Code: `claude plugin marketplace add daycry/kairos-mem` and then `claude plugin install kairos-mem@kairos-mem`. In Codex: `codex plugin marketplace add daycry/kairos-mem` and `codex plugin add kairos-mem@kairos-mem`.
4. **Link the project:** `kairos-mem setup --url <Kairos url> --project <id> --yes`. If you already had local memory in that repository, it moves to the partition of the project.
5. **Log in:** `kairos-mem login`, or `kairos-mem login --device` without a browser. In the consent page, tick **all** the projects that you are going to move to this Kairos: there is one session per server, and a new login replaces the previous one. In the other projects repeat step 4, not this one.
6. **Register the new MCP, also with the plugin.** In step 2 you removed the old `kairos` entry, and the plugin does not add the new one: without this step the memory works, but the agent does not have the Kairos tools. Inside the project, with your clients separated by commas and in quotes, which PowerShell needs (`claude`, `codex`, `opencode`, `cursor`):

   ```sh
   kairos-mem setup --client "claude,codex" --yes
   ```

   Then do what `next_steps` says: in Claude Code, run the `claude mcp add` command that it shows; in every client, log in. Where the plugin is on, `setup` does not add its hooks; without the plugin, it also registers them. In Codex, with or without the plugin, approve the `kairos-mem` hooks (`/hooks`).
7. **Check:** `kairos-mem doctor --online`. A line with `info:` says in which clients it does not see the MCP. It cannot know if the client logged in: check it with `/mcp` in Claude Code or `codex mcp list` in Codex.
8. **Delete what is left of 0.4 in the project**, once the check says that the login works: `.kairos/runtime/`, `.kairos/installation.json`, `.kairos/backups/`, `.kairos/.gitignore` (it hides `.kairos/project.json` from Git) and the key file, if no other project still on 0.4 uses it. Then, with the same condition, revoke the `mp_` key in the Kairos portal (**Proyecto → Claves**, Project → Keys; up to Kairos 0.7.0, **Configuración → Tokens y claves**), unless you use it in `KAIROS_MEM_TOKEN` or somewhere else. Kairos does not show a key again.
9. **Delete the old queue**, when you have finished with **all** your projects: they share the folder. It can keep the text of captures that were never sent. It is `%LOCALAPPDATA%\Kairos\memory` on Windows and `~/.local/state/Kairos/memory` on Linux and macOS, or the one you gave to `--state-dir`. Close the agents and wait 15 minutes first: the process that sends the queue ends on its own. Do not mistake it for `kairos-mem`, in the same place, which is the new memory.

## If you use custom-agents

custom-agents 5.0.0 no longer has a journal of its own and uses `kairos-mem` as its memory provider. Import its journal (`docs/knowledge/journal/`) once with `kairos-mem memory journal import`, and review with `kairos-mem memory journal depurar --legacy` the old entries that look like garbage. They are only deleted if you confirm them with the code that the same listing gives. Until you upgrade to custom-agents 5.0.0, set `"sesion": {"journal": false, "captura": false}` in `.claude/dev.json`, so that the two do not capture at once (`kairos-mem memory status` warns if it happens).
