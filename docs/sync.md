[Español](sync.es.md)

# Sync with Kairos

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

**Use `setup`, do not write `url` and `project_id` by hand.** Only `setup` moves the previous memory. If the file already arrived with the binding, for example with a `git pull`, see [The previous memory does not appear](troubleshooting.md#the-previous-memory-does-not-appear).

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

It shows an address and a code, which you approve on any device. Approve only a code that you asked for.

### Read only

```sh
kairos-mem login --scope read
```

You can search in Kairos, but the sync cannot upload. The default is read and write. If you change your mind, run `kairos-mem login` again and then `kairos-mem sync --retry-rejected`.

### Log out

```sh
kairos-mem logout
```

It revokes the token in Kairos and deletes it from the computer. If the server does not answer, it deletes it from the computer all the same and says `"revoked":false`.

## 3. Check it

```sh
kairos-mem doctor --online
```

```text
kairos-mem 1.0.0 · 1 aviso(s)
proyecto: /home/ana/shop · captura summary · contexto auto · my-project en https://kairos.example.com
sesión: activa hasta 2027-03-22T21:27:11Z
memoria: 3 entrada(s), la última del 2026-12-22
sincronización: 3 pendiente(s) · última nunca
servidor: /v1/auth/me ok · MCP ok
- el proyecto my-project tiene la captura apagada en Kairos y no admite entradas: quien lo administra la activa en el portal de Kairos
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
| `uncertain` | Uploads cut half-way. The next pass asks the server before sending them again |
| `deleted` | Deletions sent |
| `pending` | Entries that are left for another pass |
| `stopped` | Why it stopped before the end, or `null` |
| `state` | What was brought from the portal, or `"unsupported"` |

- Each pass uploads 50 entries at most. If `pending` is not 0, repeat it, or use `--max` with up to 1000.
- **It ends with exit code 0 even if `stopped` or `pending` have something.** In a script, look at those fields.
- A manual sync waits up to 10 seconds for one in the background. If it does not finish, it answers `transient` (exit code 5). A lock that was not renewed for 5 minutes is taken over. A damaged one is an error that names the path: delete it and try again.

### What comes back from the portal

If the server supports it, the sync brings the validation, replacement and deletion of the entries you uploaded. An entry deleted in the portal stops appearing in the context and in the searches. The content edited in the portal only replaces yours when you resolve a conflict with `take-remote`. Entries of other computers are not downloaded: search for them with `--scope all`.

## Conflicts

There is a conflict when you change an entry here and it also changed in the portal. That entry stops syncing until you choose; the rest goes on.

`doctor` says how many there are, but not which ones. To list their ids, take the folder of the project in the [state folder](privacy.md#where-the-files-are) and run this. The format of that file can change between versions:

```sh
node -e "const m=new Map();for(const l of require('fs').readFileSync(process.argv[1],'utf8').split('\n')){try{const e=JSON.parse(l);if(e.id)m.set(e.id,e)}catch{}}for(const e of m.values())if(e.sync?.conflict)console.log(e.id,e.title)" "<state folder>/store/<project>/entries.jsonl"
```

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

## Rejected entries

If Kairos refuses an entry for good, it stays on your computer, marked as rejected, and is **not** tried again by itself. `doctor` shows the reason. Fix the cause, for example the permission in the project, and run:

```sh
kairos-mem sync --retry-rejected
```

The refusal because of the capture being off in Kairos is different: the entries stay pending and go up by themselves when it is turned on.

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

The sync does not need this. It lets the agent use the tools of Kairos directly. Each client does its own login. The plugin does not register the server; do it once.

Claude Code. Then type `/mcp` to log in:

```sh
claude mcp add --transport http --scope user kairos https://kairos.example.com/mcp
```

Codex:

```sh
codex mcp add kairos --url https://kairos.example.com/mcp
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

### The short list of tools

A Kairos server can offer a short list of tools for agents, which takes less of the context of the model. It only changes the list: the permissions are the same. **No released version of Kairos offers it yet**; 0.5.0 does not.

kairos-mem asks for it with the header `X-Kairos-Tool-Profile: agent`, only if the server said that it has it the last time it was asked. After updating Kairos, ask it again:

```sh
kairos-mem doctor --online
```

Then register the clients again. This also installs the hooks of kairos-mem: with the plugin in Claude Code or Codex, [each prompt would count as two](troubleshooting.md#each-prompt-counts-as-two), so use only the clients without the plugin instead of `all`.

```sh
kairos-mem setup --client all --yes
```

In Codex and OpenCode it adds the header. In Claude Code you have to do it by hand: remove the server and add it again with the command that `setup` shows in `next_steps`.

```sh
claude mcp remove --scope user kairos
```

```sh
claude mcp add --transport http --scope user kairos https://kairos.example.com/mcp --header "X-Kairos-Tool-Profile: agent"
```

## Unlink the project

Remove `url` and `project_id` from `.kairos/project.json`. The project goes back to local memory, with an empty store: the previous one stays in its folder and comes back if you link the project again to the same server and id.
