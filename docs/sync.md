[Español](sync.es.md)

# Sync with Kairos

> **It needs Kairos 0.7.0 or later**, with `MEMORY_PUBLIC_URL` set by whoever manages it. Earlier versions do not have the login of `kairos-mem login`: with them, only an API key of Kairos that can read and write works, in `KAIROS_MEM_TOKEN` and with the address in `KAIROS_MEM_RESOURCE`, [as in CI](#in-ci). The local memory works the same without Kairos.

Syncing is optional. It lets you use the same memory on several computers and see it in the Kairos portal. You need the address of a Kairos server and the id of a project you can write to.

The examples use the server `https://kairos.example.com` and the project `my-project`. They need the [`kairos-mem` command](getting-started.md#the-cli).

## 1. Link the project

Inside the repository, look at what would change:

```sh
kairos-mem setup --url https://kairos.example.com --project my-project
```

```json
{"status":"preview","project":{"schema":1,"url":"https://kairos.example.com","project_id":"my-project"},"changes":[{"path":".kairos/project.json","action":"create"},{"path":"<estado>/store/local-7c57172b75bc739e → my-project--8e37ace4d471812b","action":"move"}]}
```

Apply it:

```sh
kairos-mem setup --url https://kairos.example.com --project my-project --yes
```

It writes `.kairos/project.json`, without secrets, and moves the memory the repository already had to the project. You can commit that file.

**Use `setup`, do not write `url` and `project_id` by hand.** Only `setup` moves the previous memory. If the file already arrived with the binding, for example with a `git pull`, bring your memory in with [`kairos-mem setup --join`](troubleshooting.md#move-the-local-memory-to-a-project-already-linked).

## 2. Log in

### With a browser

```sh
kairos-mem login
```

The browser opens. **Tick the project** in the consent page; none is ticked at the start. You have 10 minutes. With `--no-browser`, it only prints the address, and you open it on the same computer.

```json
{"status":"logged_in","resource":"https://kairos.example.com","expires_at":"2027-03-22T21:27:11Z","scope":"read write","project":{"project_id":"my-project","permissions":["read","write","publish","validate"]}}
```

If `permissions` is empty, the token does not reach the project: log in again and tick it.

### Without a browser on this computer (SSH, container)

```sh
kairos-mem login --device
```

It shows an address and a code, which you approve on any device. Approve only a code that you asked for. At the end it says whose account it is: if it is not yours, run `kairos-mem logout`, because the memory would go up to it.

### Log in again

Run `kairos-mem login` again when the session expires, or to change what it reaches. The new session replaces the previous one, which is revoked in Kairos: tick again every project that you use with that server, not only the current one. If it could not be revoked, `login` warns you and answers `"previous_revoked":false`: revoke it in the Kairos portal.

### Read only

```sh
kairos-mem login --scope read
```

You can search in Kairos, but the sync cannot upload. The default is read and write. If you change your mind, run `kairos-mem login` again: what was waiting goes up.

### Log out

```sh
kairos-mem logout
```

It revokes the token in Kairos and deletes it from the computer. If the server does not answer, it deletes it from the computer all the same and says `"revoked":false`. It also deletes the copy of the [memories of the team](privacy.md#the-memories-of-the-team) of every project of that Kairos.

## 3. Check it

```sh
kairos-mem doctor --online
```

```text
kairos-mem 1.14.1 · 1 warning(s)
project: /home/ana/shop · capture summary · context auto · my-project at https://kairos.example.com
login: active until 2027-03-22T21:27:11Z
memory: 3 entries, the last one of 2026-12-22
sync: 3 pending · last never
server: /v1/auth/me ok · MCP ok
- the capture of the project my-project is off in Kairos and it accepts no entries: its administrator turns it on in the Kairos portal
```

`--online` checks the token, the access to the project, the connection and the capture of the project **in Kairos**. A new Kairos project has it off by default. Whoever manages the project turns it on in the portal. Meanwhile, the entries wait and are not lost. This check is new in 1.1.

## 4. Sync

The hooks do it at the start and at the end of a session. To do it by hand:

```sh
kairos-mem sync
```

```json
{"sent":3,"duplicates":0,"reconciled":0,"rejected":0,"rejections":[],"uncertain":0,"deleted":0,"pending":0,"stopped":null,"state":{"checked":3,"updated":0,"conflicts":0,"unknown":0,"omitted":0}}
```

| Field | Meaning |
|---|---|
| `sent` | Entries uploaded |
| `duplicates` | Entries that Kairos already had |
| `reconciled` | Uploads whose answer was lost, and that had arrived |
| `rejected`, `rejections` | Entries that Kairos refused, and why (5 different reasons at most) |
| `uncertain` | Uploads cut half-way, or that Kairos could not confirm. The next pass asks the server before sending them again |
| `deleted` | Deletions sent |
| `pending` | Entries that are left for another pass, and deletions that wait a minute to know whether a cut upload arrived. `memory status` counts all the deletions that wait |
| `stopped` | Why it stopped before the end, or that Kairos was unavailable or too late for something. `null` does not mean that nothing is left: look also at `uncertain` and `pending` |
| `state` | What was brought from the portal, or `"unsupported"` |

- Each pass uploads 50 entries at most. If `pending` is not 0, repeat it, or use `--max` with up to 1000.
- **It ends with exit code 0 even if `stopped` or `pending` have something.** In a script, look at those fields.
- A manual sync waits up to 10 seconds for one in the background. If it does not finish, it answers `transient` (exit code 5). A lock that was not renewed for 5 minutes is taken over. A damaged one is an error that names the path: delete it and try again.

### The counts of use

After the entries, the sync sends how many times each memory was given to the agent and named in an answer ([what is counted](privacy.md#the-counts-of-use)). Kairos takes them from version 0.11.0. With an earlier one, the counts stay on your computer.

- They have no field in the output of `sync`, and a failure there does not stop the sync. The counts wait for the next pass, and a repeat is not counted twice.
- They spend one write of your daily quota in Kairos for every 200 memories.
- If Kairos was updated, kairos-mem finds out by itself: while there are counts to send, it asks once a day at most. So after the update they start to go up the next day at the latest, or in the next sync if you run `kairos-mem doctor --online`, which asks now.
- If Kairos refuses a batch as not valid, it is not sent again, and `doctor` says it.

### What comes back from the portal

If the server supports it, the sync brings the validation, replacement and deletion of the entries you uploaded. An entry deleted in the portal stops appearing in the context and in the searches. The content edited in the portal only replaces yours when you resolve a conflict with `take-remote`. Entries of other computers are not downloaded: search for them with `--scope all`.

- **Archived** in Kairos (0.12.0 or later): it is hidden in the same way, and comes back when it is unarchived. `memory search --include-superseded` still finds it. Archiving is never a conflict. [`memory review`](cli.md#memory-review) lists what Kairos proposes to archive.
- **Recovered** in Kairos after it was deleted there: it comes back here, only when Kairos says that it is live again. A cut or an answer without that changes nothing. If you changed it here in the meantime, it is a [conflict](#conflicts).
- What you deleted here with `memory forget` does not come back, even if someone recovers it in Kairos.

The exception are the validated ones. Each sync brings a copy of the newest that are not here, up to 30, and the context at the start shows some of them with the word `team`. It needs Kairos 0.7.0 or later.

- It looks at the 100 newest validated memories of the project. It leaves out the sessions.
- A sync that is cut keeps the previous list. A complete one replaces it.
- `kairos-mem memory show <id>` opens the copy, which has the first 300 characters.

What it keeps and when it is deleted: [The memories of the team](privacy.md#the-memories-of-the-team).

### Tags and category

The tags of an entry can change here and in Kairos, and what each side did is kept. There is nothing to choose:

- One that was added in Kairos stays there when the entry goes up again, and one that was removed there does not come back. In a session, the tags that kairos-mem puts do come back.
- One that you add or remove here is added or removed there.
- Kairos takes 64 tags in an entry. If there are more, the ones that it already had go first.

The category that was changed in Kairos stays too. If you changed it here as well, to another one, it is a [conflict](#conflicts). A session always keeps its own category.

Neither of them is brought to your computer: `memory show` and `memory search` use the ones of here.

## Conflicts

There is a conflict when you change an entry here and its text in Kairos is not the one that went up from this computer, for example because somebody edited it in the portal. That entry stops syncing until you choose; the rest goes on. If only its validation, its tags or its [category](#tags-and-category) changed there, there is no conflict once a sync has seen it.

There is also one when two computers save an entry with the same `source`: the first one that syncs goes up, and the other one is a conflict in its computer. If both have the same title and the same text, there is nothing to choose and they become the same entry, with the tags and references that Kairos already had; yours are added the next time that it goes up from here. It needs a Kairos that gives the state of the entries (`state_supported` in `kairos-mem memory status --json`); without that, the entry is rejected.

`kairos-mem doctor` says how many there are and the ids of the first five.

Look at your version:

```sh
kairos-mem memory show <id>
```

Choose one of the two:

| Command | Result |
|---|---|
| `kairos-mem sync --resolve <id> keep-local` | Yours goes up as a new version |
| `kairos-mem sync --resolve <id> take-remote` | The one in Kairos replaces yours |

`take-remote` cannot bring an entry that was deleted in Kairos, or whose content is too large. In that case, use `keep-local`.

With both, the [tags](#tags-and-category) of Kairos stay. So does its category, unless you changed it here and choose `keep-local`.

After `keep-local` the entry in Kairos is yours too: if you forget it, it is also deleted there.

## Rejected entries

If Kairos refuses an entry for good, it stays on your computer, marked as rejected, and is **not** tried again by itself. `doctor` shows the reason. Fix the cause and run:

```sh
kairos-mem sync --retry-rejected
```

In three cases nothing is wrong with the entries, so they wait and go up by themselves later:

- The capture of the project is off in Kairos, until it is turned on.
- Your session cannot write in the project, or does not reach it. `stopped` says `insufficient_scope`. Run `kairos-mem login` and give it writing on the project. If Kairos cannot say at that moment whether it can write, they wait too.
- Kairos is unavailable, busy or has reached a limit. `stopped` says `transient` or `uncertain`, and the next sync tries again.

Entries that an earlier version already marked as rejected need `--retry-rejected` once: up to 1.4.3 because of the session, and up to 1.5.1 because Kairos was unavailable or busy.

A deletion does not remove what another person wrote. If somebody changed the entry after your last sync, or if its text there is not the one that went up from this computer, the deletion waits and `rejections` shows it as a conflict. Look at the entry in the portal: if it is yours, delete it there and the next sync ends the deletion. For both things, to end it and to tell your upload from another one after a cut, the session has to be able to read the project.

## In CI

Without a person who logs in, use a credential that Kairos gives you, in two variables:

```sh
export KAIROS_MEM_RESOURCE=https://kairos.example.com
```

```sh
export KAIROS_MEM_TOKEN="$MY_SECRET"
```

```sh
kairos-mem sync
```

- Keep the credential in the secrets of your CI. kairos-mem does not store it or show it.
- The repository needs `.kairos/project.json` with the same address. If it does not match, it answers `resource_mismatch` (exit code 4) and sends nothing.
- With these variables, a stored login is not used.
- If only one is set, `status` and `sync` answer `usage` (exit code 64).
- `kairos-mem token` does not hand out this credential.

## The Kairos tools in the agent (MCP)

> **The logins of this section also need Kairos 0.7.0 or later.** With an earlier version, register the server by hand with an API key, as the [Kairos guide](https://github.com/daycry/kairos/blob/v0.6.0/docs/integration.md) says. kairos-mem does not give the clients the key of `KAIROS_MEM_TOKEN`.

The sync does not need this. It lets the agent use the tools of Kairos directly. Each client does its own login. The plugin does not register the server; do it once.

**Keep the final slash of `/mcp/`.** Without it, Kairos up to 0.6.0 sends the client to an `http` address. If your Kairos uses `https`, the client loses its credential on the way and does not connect. The versions of kairos-mem up to 1.4.2 registered the address without it: to correct it, [register the clients again](#correct-an-address-without-the-final-slash).

Claude Code. Then type `/mcp` to log in:

```sh
claude mcp add --transport http --scope user kairos https://kairos.example.com/mcp/
```

Codex:

```sh
codex mcp add kairos --url https://kairos.example.com/mcp/
```

```sh
codex mcp login kairos
```

OpenCode, inside the linked project:

```sh
kairos-mem setup --client opencode --yes
```

```sh
opencode mcp auth kairos
```

Cursor, inside the linked project. Then log in to `kairos` in **Customize**, in the MCP servers:

```sh
kairos-mem setup --client cursor --yes
```

Cursor registers itself in Kairos with an address of `www.cursor.com`, and Kairos only takes those of your own computer by default. Whoever manages Kairos has to add that host to `MEMORY_OAUTH_REDIRECT_HOSTS`. This comes from the documentation of both; it is not tested.

### Correct an address without the final slash

In Codex and OpenCode, if `setup` registered it, repeat it inside the linked project, with `codex` or `opencode`. It corrects the address and keeps the rest of the entry:

```sh
kairos-mem setup --client codex --yes
```

If the entry has other settings, for example an API key, `setup` refuses to change it: add the slash by hand and do not use `--replace`, which would remove them. Add it by hand too in an `opencode.jsonc`. In Claude Code, remove the server and add it again with the command that `kairos-mem setup --client claude` shows in `next_steps`:

```sh
claude mcp remove --scope user kairos
```

### The short list of tools

A Kairos server can offer a short list of tools for agents, which takes less of the context of the model. It only changes the list: the permissions are the same. Kairos has it since 0.6.0; if you registered the server with an API key, add the header to that entry by hand and skip the rest of this section: `setup` refuses to change that entry, and with `--replace` it would remove the key.

kairos-mem asks for it with the header `X-Kairos-Tool-Profile: agent`, only if the server said that it has it the last time it was asked, which needs a login or a credential. After updating Kairos, ask it again:

```sh
kairos-mem doctor --online
```

Then register the clients again. Where the kairos-mem plugin is on, `setup` does not add its hooks.

```sh
kairos-mem setup --client all --yes
```

In Codex, OpenCode and Cursor it adds the header. In Claude Code you have to do it by hand: remove the server and add it again with the command that `setup` shows in `next_steps`.

```sh
claude mcp remove --scope user kairos
```

```sh
claude mcp add --transport http --scope user kairos https://kairos.example.com/mcp/ --header "X-Kairos-Tool-Profile: agent"
```

## Unlink the project

Remove `url` and `project_id` from `.kairos/project.json`. The project goes back to local memory, with an empty store: the previous one stays in its folder and comes back if you link the project again to the same server and id. To link it again, use `setup` with `--url`, `--project` and `--join`: the new local memory goes into the project too.
