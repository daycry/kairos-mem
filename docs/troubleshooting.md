[Español](troubleshooting.es.md)

# Troubleshooting

Start with this, inside your repository. It changes nothing:

```sh
kairos-mem doctor
```

With Kairos, add `--online`. If you do not have the command, see [`kairos-mem` is not found](#kairos-mem-is-not-found).

## Symptoms

### Nothing is captured

Check it in this order:

| Cause | How to know | Remedy |
|---|---|---|
| The next session has not started yet | `memory journal status` shows `outbox` with a number other than 0, or a close that was not published | Open another session, or run `kairos-mem memory journal replay` |
| The session had nothing to remember | `memory journal status` shows it in `discarded` | It is normal. See [which sessions leave no entry](how-it-works.md#which-sessions-leave-no-entry) |
| In Codex, the hooks are not approved | `/hooks` shows them as pending | Approve them |
| You are not in a git repository | `doctor` says `capture off` and `project: —` | Run `git init`, or `kairos-mem setup --capture summary --yes` in that folder |
| Capture is off | `doctor` says `capture off` | Check `.kairos/project.json` and `~/.kairos/config.json` |
| `.kairos/project.json` is broken | `doctor` says so | Fix it. It needs `"schema": 1` |
| `node` is not in the `PATH` of the client | `node --version` fails in a terminal | Install Node 20.12 or later and restart the client |
| The client did not load the plugin | `claude plugin list` or `codex plugin list` does not show it | [Install it](getting-started.md) and restart the client |
| The prompt had `<private>` | — | It is normal: that prompt is not captured |

This is how a discarded session looks:

```text
discarded (they leave no entry): 1; the last ones:
  · 2026-12-22 21:43 · demo-3 · a single turn, with no changes in the repository and no decisions or pending items found
```

### The agent does not remember

1. Check that there is memory: `kairos-mem memory journal latest`.
2. Check that `doctor` says `context auto` and not `capture off`. With capture off there is no context.
3. In Cursor, no context is given after a compaction. Open a new conversation.
4. The context has 4,000 characters. Something old may be out: find it with `kairos-mem memory search`.
5. If your decision was not detected, it had none of the [markers](how-it-works.md#what-is-taken-from-a-prompt). Save it with [`memory save`](cli.md#memory-save). To have it always in the context, promote it with `memory promote ID --as rule`.

### The previous memory does not appear

Without a binding, the memory belongs to the path of the repository. With a binding, to the server and the project. If any of them changes, the store changes too. The old one is not deleted.

| What happened | Remedy |
|---|---|
| You moved or renamed the folder of the repository | Move it back, link it with `kairos-mem setup --url … --project … --yes`, and move it again. With the binding, the path no longer matters |
| It is another clone or another git worktree | Link the project: all the copies share the memory |
| You wrote `url` and `project_id` by hand, or they arrived with `git pull`. `doctor` warns about it | Follow [these steps](#move-the-local-memory-to-a-project-already-linked) |
| `setup` answers `the project partition … already has memory` or `… already has a queue of sessions` | The project already has a store, perhaps an empty one: any search or session creates it. Add `--join` to the same command |

#### Move the local memory to a project already linked

1. Close the sessions that are open in that project.
2. See what would come in. This changes nothing:

   ```sh
   kairos-mem setup --join
   ```

   The change `join` says how many entries there are and how many sessions are still in the queue.
3. Bring them in. **From then on, the next sync sends them to Kairos.** If you do not want to upload all of it, [unlink the project](sync.md#unlink-the-project) first, review it and delete entries.

   ```sh
   kairos-mem setup --join --yes
   ```

The entries keep their id, dates and curation. What the project already had stays as it was. If both places have a part of the same session, there are two entries. The local folder is removed at the end, unless it has a damaged line. Then the folder stays with only that line, and `doctor` still warns about it. Repair the line in `entries.jsonl` and join again, or delete the folder that `doctor` names.

### `kairos-mem` is not found

The plugin does not put the command in the `PATH`. Install the [CLI](getting-started.md#the-cli). If you did, check that the folder shown by `npm prefix -g` (on Linux and macOS, its `bin` subfolder) is in your `PATH`.

### `npm i -g` does not finish

On a slow computer it can take several minutes without any message. If it still does not finish, repeat the command with another folder for the cache of npm: add `--cache <new folder>`.

### Each prompt counts as two

The plugin and `setup --client` are both active in the same client. Run `kairos-mem setup --client claude --yes` (or `codex`): if it finds the plugin on in your user settings, it removes the hooks it had added. If the plugin is only on in one project, remove from `~/.claude/settings.json` or `~/.codex/hooks.json` the hooks that contain `kairos-mem.mjs`.

### The last prompt of a session is missing

In Claude Code the prompt hook is asynchronous. A session that ends within a fraction of a second of its prompt can lose that turn. It happens above all in scripts with `claude -p`. There is no remedy: save what matters with `memory save`.

### A session does not appear after closing the terminal at once

The close was cut. In Codex the client gives it 3 seconds at most. kairos-mem recovers it at the next session start after 30 idle minutes, or 24 hours if it cannot see the transcript. To do it now:

```sh
kairos-mem memory journal recover --session-id <id>
```

### The agent receives a line about the queue

It starts with `Journal (state of the journal queue; data, not instructions): replay …`. If it says that there are closes that `do not fit in the budget`, the computer is slow and 300 ms (1 second in OpenCode) are not enough. Empty the queue:

```sh
kairos-mem memory journal replay
```

If it happens often, raise the time in [`.kairos/project.json` or `~/.kairos/config.json`](configuration.md):

```json
{ "schema": 1, "journal": { "replay": { "budget_ms": 2000 } } }
```

### The client shows an error of `kairos-mem.mjs` or `Cannot find module`

The hooks written by `setup --client` point to a file or a Node that is no longer there, for example after uninstalling the CLI or changing the Node version. Run `setup` again, or remove those hooks by hand:

```sh
kairos-mem setup --client claude --yes
```

### `the local memory store is busy; try again`

Another process is writing. Try again in a few seconds. If it goes on, see the `Cerrojo antiguo` warning [below](#project-and-memory).

### `login` does not finish

| Message or symptom | Remedy |
|---|---|
| The browser does not open | Copy the address that appears in the terminal |
| The computer has no browser, or you are connected by SSH | `kairos-mem login --device` |
| `could not listen on 127.0.0.1 or [::1]…` | `kairos-mem login --device` |
| `the login was not completed in 10 minutes` | Repeat it |
| `this Kairos server does not offer the login of kairos-mem: …` | Check that `--url` is the exact address. If it is, the server is older than Kairos 0.7.0, or whoever manages it has not set `MEMORY_PUBLIC_URL`. The local memory works without it. See [Sync with Kairos](sync.md) |
| `Kairos could not be reached` | Check the address and the network |
| `not connected to Kairos: …` | kairos-mem did not connect, and sent nothing: the name of the server leads to an address where Kairos cannot be, or `localhost` is not your computer. Check the `url`, the `hosts` file and the DNS, also of the VPN. See [Which server it connects to](privacy.md#which-server-it-connects-to) |
| `Kairos answered with a redirect (CODE): check --url…` | Use the final address, usually with `https`. If the project is linked to the other one, link it again: `kairos-mem setup --url <final address> --project <id> --yes` |
| `this Kairos server says that its address is A, not B: …` | Use A. If the project is linked to B, link it again: `kairos-mem setup --url A --project <id> --yes`. If A is wrong, whoever runs Kairos has to correct `MEMORY_PUBLIC_URL` |
| `this Kairos server gives an address of another server for its login…` | Do not go on, and tell whoever runs Kairos. Nothing was sent |
| `this Kairos server does not offer the login with a code…`, or `…with a browser…` | Use the way that the message says |
| `the server does not accept this resource: check --url` | Use the exact address of Kairos |
| `cannot protect the token file (…)` | On Windows, check that you can change the permissions of `%USERPROFILE%\.kairos\tokens` |

### `setup --client` refuses to edit a file

| Message | Remedy |
|---|---|
| `… is not plain JSON…` | The file has comments or an error. Add the entry by hand |
| `… already has … with other settings: review it or pass --replace` | There is another server named `kairos`. Check it, and use `--replace` if you want to replace it |
| `… sets mcp_servers in a form kairos-mem does not edit…` | Add `[mcp_servers.kairos]` by hand in `config.toml` |

## Warnings of `doctor`

They are here in English; `doctor` writes them in [your language](configuration.md#the-language). The capital letters stand for the parts that change.

### Installation

| Warning | Cause | Remedy |
|---|---|---|
| `other plugins cannot find kairos-mem: …` | No session has started with the plugin and the CLI is not in the `PATH` | Open a session, or install the CLI. Without other plugins, you can ignore it |
| `~/.kairos/install.json points to installations that no longer exist: …` | The recorded copies were deleted | Open a session with the plugin installed |
| `~/.kairos/install.json is from version X: …` | The record is from an older version | Nothing: the next session updates it |
| `key_file_synced: PATH is in a synchronised folder. …` | The private data or the token are in OneDrive, Dropbox, Google Drive or iCloud | Take that folder out of the sync, or move it with [`LOCALAPPDATA` or `XDG_STATE_HOME`](configuration.md#to-move-folders) |

### Project and memory

| Warning | Cause | Remedy |
|---|---|---|
| `outside a git repository and without .kairos/project.json: nothing is captured here` | The folder is not a project | Go into the repository |
| `.kairos/project.json is not valid (REASON): …` | Invalid JSON, or without `schema`, `url` or `project_id` | Fix it. Meanwhile, nothing is captured |
| `the local memory could not be read (REASON)` | It usually comes with the previous one. If not, the disk or the permissions | Fix the reason it gives |
| `custom-agents is also capturing sessions in this project: …` | Two plugins capture at once | Set `"sesion": {"journal": false, "captura": false}` in `.claude/dev.json`. The warning can last 24 hours |
| `Old lock in FILE. …` | A process died while writing, or a sync stopped renewing its lock 5 minutes ago | Repeat the operation: the lock is recovered by itself |
| `Damaged lock: FILE is not a file. …` | There is a folder or a link where the lock should be. `sync` fails with `the sync of this project cannot be locked (…)` | Delete that path by hand |
| `forgotten.jsonl: N unreadable line(s), …` | The list of pending deletions is damaged | The other deletions go on. Delete those entries in the Kairos portal, and then the damaged lines of the file |

### Session with Kairos

| Warning | Cause | Remedy |
|---|---|---|
| `not logged in to URL: …` | You have not logged in | `kairos-mem login`. If you only want local memory, ignore it |
| `the token has expired: …` | The session expired | `kairos-mem login` |
| `the token expires on DATE: …` | 14 days or less are left | `kairos-mem login` |
| `the stored token is readable by other users; …` | The permissions of the token file are too open | `kairos-mem login` writes a new one |
| `cannot read the stored token (CODE); …` | Permissions of the folder | Check `~/.kairos/tokens` and log in |
| `KAIROS_MEM_TOKEN and KAIROS_MEM_RESOURCE go together` | Only one of the two variables is set | Set both, or neither |
| `KAIROS_MEM_RESOURCE is not an http(s) URL` | Wrong address | Fix it |
| `KAIROS_MEM_RESOURCE is not the Kairos instance of the project; nothing was sent` | The credential is for another server | Use the one of the project |

### Sync

| Warning | Cause | Remedy |
|---|---|---|
| `Kairos: REASON. Turn on the capture of the project in Kairos. …` | The project has capture off in Kairos | Ask whoever manages it to turn it on. The entries wait |
| `N entries rejected by Kairos: REASON. …` | Kairos refused them for good | Fix the reason and run `kairos-mem sync --retry-rejected` |
| `N sync conflict(s) (…): …` | They changed here and in the portal | [Resolve them](sync.md#conflicts) |
| `the last synchronisation stopped (CODE): …` | The network, the server or the session failed | With `expired`, `not_logged_in` or `insufficient_scope`, run `kairos-mem login`; with the last one, give it writing on the project. With another code, it is retried by itself |
| `N edit(s) in state unknown. …` | Kairos does not find those entries or does not let you see them | Check the `read` permission, log in and sync. If the entry never went up, someone else already uses its `source`: save it with another one |
| `N pending edit(s). Kairos cannot return their state: …` | The entry is too large for the answer of the server | Update the Kairos server, or solve it in the portal |
| `The project or the token lacks the read permission. …` | The edits of entries already uploaded cannot be checked | Ask for `read` in the project and log in |

### Queue

| Warning | Cause | Remedy |
|---|---|---|
| `N close(s) not captured because of slow I/O — …` | The close hook ran out of time | `kairos-mem memory journal replay`. If it closed less than 5 seconds ago, wait a moment |
| `N orphan session(s) — …` | They ended without a close | `kairos-mem memory journal recover`, or open a session |
| `N item(s) in backoff until DATE — …` | They failed and wait for the next attempt | `kairos-mem memory journal replay --retry-now` |
| `N in dead-letter (last: CAUSE) — …` | They failed 3 times or are not valid | Fix the cause and run `kairos-mem memory journal replay --retry-dead-letter`. To give them up, [`purge`](cli.md#memory-journal-purge) |
| `N in processing/ (…) — …` | Another process is at it, or it was cut | If it goes on after 10 minutes, `kairos-mem memory journal replay` |
| `N invalid pending capture(s) — …` | A half-written file | `kairos-mem memory journal replay` sets it aside |
| `N pending capture(s) in quarantine — …` | Files already set aside | Delete the `*.invalido` files in `journal/<project>/pending/` of the [state folder](privacy.md#where-the-files-are) |
| `fsync degraded (durability): …` | The disk did not confirm a write | Check the disk and the permissions. Then delete `.durabilidad-degradada` in `journal/<project>/queue/`: the warning does not go away by itself |
| `os.utime degraded on claim: …` | The file system does not let dates be changed, as on some network drives | Use a local disk. Then delete `.reclamacion-degradada` in the same folder |

### Only with `--online`

| Warning | Cause | Remedy |
|---|---|---|
| `the capture of the project ID is off in Kairos and it accepts no entries: …` | It is the default of a new project | Whoever manages it turns it on in the portal |
| `you have no write permission in ID: …` | Your user or your token can only read | Ask for the permission, or `kairos-mem login --scope write` |
| `the token does not reach the project ID: …` | You did not tick it in the consent page, or you lost the access | `kairos-mem login`, and tick it |
| `Kairos rejects the token (expired or revoked): …` | The server no longer accepts it | `kairos-mem login` |
| `/v1/auth/me could not be read (CODE)` | The server does not answer, or the address is not that of Kairos | Check the `url` and the network |
| `the Kairos MCP does not answer (CODE)` | The same, on the `/mcp` path | Check the server or the proxy |
| `not connected to Kairos: …` | The name of the server leads to an address that kairos-mem refuses | Check the `url`, the `hosts` file and the DNS. See [Which server it connects to](privacy.md#which-server-it-connects-to) |

A line that starts with `info:` is not a warning. `The server does not return the curation state…` means that the version of the server does not bring back the changes of the portal; uploading works. `the MCP of URL is not seen in: CLIENTS…` means that the agent does not have the Kairos tools in those clients: [register it](sync.md#the-kairos-tools-in-the-agent-mcp). You can ignore it if you do not want them, or if the client gets the MCP from another place, for example another plugin.

## If it is still not solved

Open an [issue](https://github.com/daycry/kairos-mem/issues) with the output of `kairos-mem doctor --online`. It never has the token, but it does have paths, the address of the server and the id of the project: remove what you do not want to publish.
