[Español](privacy.es.md)

# Privacy

kairos-mem works on your computer. It has no telemetry. It only talks to the Kairos server you configure, and only if you link the project and log in. The one exception is the [AI summary](configuration.md#ai-summary), which is off by default.

## What is captured and what is not

| Kept | Not kept |
|---|---|
| Sentences of your prompts with a decision or a pending item: up to 8 of each for a session, of 200 characters | The rest of your prompts |
| The start of the last answer of the agent: its first paragraph, up to 300 characters | The rest of its answers |
| Number of prompts, date, client and session id | The reasoning of the model |
| Paths of up to 10 files, changed or committed | The content of your files |
| Subject and short id of up to 10 commits made in the repository while the session was open | The rest of the commit message and its changes |
| Path of the working folder and of the transcript of the client | The content of the transcript: it is never opened |
| What you save with `memory save` | What the tools of the agent do |
| | The prompts that the model writes to its subagents |

The sentences and the start of that answer are **literal quotes**. They are in the local store, and they go to Kairos if you sync. To keep nothing of the answers, write `"journal": { "result": false }` in [either settings file](configuration.md#keys-for-both-files).

The [AI summary](configuration.md#ai-summary), off by default, keeps more for a while: see [its texts](#the-texts-of-the-ai-summary).

## Redaction

Before writing to disk, the text goes through a filter that replaces secrets with `[REDACTED]`. It looks for known formats, for example:

- values with a secret name: `password=…`, `api_key: …`, `clave: …`, `contraseña: …`, also with Markdown format (`**password:** …`) or in a list under the name;
- access tokens, also those of `kairos-mem login`, the token of a Kairos invitation link, Google OAuth client secrets and random-looking strings;
- private keys, credentials in addresses and in commands such as `curl`, `mysql` or `docker login`.

It is applied again before sending to Kairos, and on showing results.

When a new version of kairos-mem brings another filter, what is already kept goes through it too. The hooks start it in the background, and so does `kairos-mem sync`. The file is written again without the old text.

- `kairos-mem doctor` says for 30 days which entries had something that looks like a secret; `kairos-mem doctor --json` always lists all of them, in `memory.cleaned`. **Change those secrets**: they were on your disk.
- If the entry was in Kairos, its clean text goes up as a new version. The previous one stays in the history of Kairos and in its backups. The clean text does not replace the current one if someone changed it there, or if your session cannot, for example because the entry is validated and you cannot validate: `doctor` says it when that text can still have the secret.
- What the filter hides by mistake cannot be recovered.
- It does not clean: an entry whose upload was cut, until that upload ends; a field whose text the filter cannot analyse, which stays in the file and `doctor` names; anything, while `entries.jsonl` has a damaged line; nor the session logs and the queue of `journal/`, which are deleted after 30 days.

If the filter cannot analyse a text, it replaces the whole of it.

**No filter detects everything.** A password in an ordinary sentence, in a table or under a heading can pass. Do not write secrets in a prompt. If one is kept, [forget the entry](#delete-one-entry) and change the secret.

## The `<private>` tag

| Where you write it | What happens |
|---|---|
| In a prompt | The **whole** prompt is not captured, nor any answer of the agent from there on in that session, since it could repeat it. Your other prompts are |
| In an answer of the agent | That answer is not captured |
| In `memory save` or `memory correct` | The block is removed. Without a closing tag, everything after it is removed |

```text
<private>The client is Example Ltd.</private> We decided to use SQLite.
```

Nothing of this prompt is captured. The tag only affects kairos-mem: the client and the model still receive the text.

## Where the files are

State folder: `%LOCALAPPDATA%\kairos-mem` on Windows; `$XDG_STATE_HOME/kairos-mem` or `~/.local/state/kairos-mem` on Linux and macOS.

| Place | What it has |
|---|---|
| `store/<project>/` | The memory: `entries.jsonl`, its index and the state of the sync. In `usage.json`, the [counts of use](#the-counts-of-use). In `team.json`, the [validated memories of the team](#the-memories-of-the-team) |
| `journal/<project>/` | Session logs, pending closes and the queue. In `texts/`, the [texts of the AI summary](#the-texts-of-the-ai-summary) |
| `sessions/` | Empty files whose name is a hash of the session id |
| `private/` | The same, for the sessions with a `<private>` prompt. Each one is deleted after 45 days |
| `cursor/` | Empty files whose name is a hash of an event of Cursor. Each one is deleted after a day, at the next session start or prompt in Cursor |
| `auth-me/` | Permissions of your token in Kairos. Not the token or your name |
| `~/.kairos/tokens/` | The token of `kairos-mem login` |
| `~/.kairos/install.json` | Where kairos-mem is installed |
| `~/.kairos/config.json` | Your settings, if you created it |

`<project>` is `<project_id>--<code>` with a binding, or `local-<code>` without one. `meta.json` in each folder of `store/` says which project it is.

### Permissions

On Linux and macOS, the files of memory, the queue and the token are only for your user (`0600`). On Windows, the token file gets a permission only for your user; the others inherit those of your profile folder. If other users can read the token, kairos-mem does not use it and asks for a new login.

The files are **not encrypted**. Whoever can read your user files can read the memory. If the state folder or `~/.kairos/tokens` is in a synced folder, such as OneDrive or Dropbox, `doctor` warns you.

## What goes to Kairos, and when

It needs three things: a `url` and a `project_id` in `.kairos/project.json`, and a login (or a CI credential). Then:

| What | When |
|---|---|
| Session entries: decisions, pending items, start of the last answer of the agent, subjects of commits, file paths, dates, client, session id and warnings | At the start and end of a session, or with `kairos-mem sync` |
| Entries of `memory save`: title, body, category, tags, references and relations | The same |
| Deletion of an entry already uploaded, without its text | The same |
| Identifiers of entries, to ask for their state | The same |
| [Counts of use](#the-counts-of-use) of the entries already in Kairos: their identifier there, the day, and how many times each one was given and named | With the sync, only to a Kairos that says it takes them |
| Text of a search | Only with `--scope all` or `--scope server` |
| The plugin and the id that `memory save` received as `source`, and its session id | With the entry |
| Initiative and tasks of a session, if an enricher of another plugin adds them | With the entry |
| What you pass to `kairos-mem call` | When you run it. **It is sent as it is, without redaction** |

It uses HTTPS if your `url` starts with `https://`. With `http://`, the token and the memory travel unencrypted: use it only on your own computer. With any other address that starts with `http://`, `login` and `doctor` warn you.

### Which server it connects to

Before each connection, kairos-mem checks the addresses that the name in your `url` leads to, and connects to one of those same addresses:

- It does not connect to a link-local address (`169.254.x.x`, `fe80::…`) or to the metadata address of a cloud. Clouds use them to give the credentials of a machine, and no Kairos is there. If the name also has other addresses, it uses only those. A Kairos in your private network works.
- With `http://localhost`, or a name that ends in `.localhost`, it only connects to your own computer.
- It does not follow redirects, so the token does not go to another server.

If it refuses, it sends nothing, and what was waiting to go up stays for the next sync. These checks are for the connections of kairos-mem: the client that uses [the Kairos tools](sync.md#the-kairos-tools-in-the-agent-mcp) connects by itself. If Node uses a proxy of your system (`NODE_USE_ENV_PROXY`), the proxy resolves the name, and the first two are only checked for an address written as numbers.

The memory that you already had goes up too, once you link the project. Review it before with `kairos-mem memory search`.

### The texts of the AI summary

With [`journal.ai_summary`](configuration.md#ai-summary) on, and only then, your prompts and the final answers of the agent in Claude Code go to **Anthropic**, through your `claude`, also without a linked project. They do not go to Kairos: what goes up is the summary, as part of the entry.

Until the summary is done, they are in `journal/<project>/texts/`, without the secrets that the filter knows. What has `<private>` is not there. They are deleted:

- when the summary is done, or after 3 attempts;
- at the next session start in the project, if you turned off the summary or the capture there;
- those of all your projects at the next session start in any of them, if you turned off the summary in your user file;
- with the session, if it leaves no entry, or if you [forget its entry](#delete-one-entry) before the summary;
- after 7 days without changes, at the next session start in any project.

`resumen-ia.json`, next to that folder, keeps how many summaries were done, what they cost, the last error, and the ids and attempts of the sessions that wait. It has no text of the sessions.

### The counts of use

kairos-mem counts how much each memory is used, on your computer and also without an account:

- **given**: the context at the start had it. Once for each session and day;
- **named**: the last answer of the agent has its id. Once for each session and day;
- **opened**: you or the agent ran `memory show`. Once a day. This count never leaves your computer.

`usage.json`, in the folder of the store, has only ids, days and numbers. It does not have the question, the answer or the title. To count once for each session it keeps a hash of the session id. That hash, from the day after, and the days older than 30 are deleted the next time that something is counted or sent in the project.

What goes to Kairos is, for each memory and day, its identifier there and the two numbers. An answer with `<private>` and those of subagents are not looked at. With `capture` set to `off`, nothing is counted or sent.

[`memory forget`](#delete-one-entry) deletes the counts of the entry too, also those that waited to go up. If `usage.json` cannot be changed at that moment, the entry is deleted all the same, and the command says which file still has its id and numbers. The numbers that Kairos already has stay there, without any text, until the project is deleted or an administrator erases the text of the entry for good.

These changes stay on your computer: `promote`, `supersede`, `dedupe` and the area and files of an entry of `memory save`.

## The memories of the team

If the project is linked to Kairos and its context is on, each sync brings the memories of the project that are validated in Kairos and are not in this computer. So **there is text of other people in your computer**, and text of yours in theirs, if they can read the project. It can also be yours, from another computer.

- `team.json`, in the folder of the store, has at most 30: the id in Kairos, the kind, the title, the date and the first 300 characters, after the secret filter. It is not encrypted, like the rest.
- They are not entries of yours: they are not uploaded, exported or found by `memory search`.
- Each complete sync replaces the list. What is no longer validated, or was replaced, archived or deleted in Kairos, stays here **until the next sync**.
- The copy is deleted when you log out, when you link the project to another one, when the session expires, when you turn the context off, and when Kairos says that you no longer have access. The logout and `setup` delete it at once. A link that was changed in another way is seen at the next sync, or at the next session if the folders are on the same drive. The rest is seen at the next session or sync **of that project**: without a connection to see that you lost access, or if kairos-mem is not used again in the project, the copy stays. Then delete `team.json` by hand.
- `memory forget <id> --confirm` removes one from this computer for good. It keeps its id, so that it does not come back. In Kairos it stays.
- In a linked project, `team.json` also keeps the ids of the entries of yours that you forget, except the sessions, for the same reason and also with the context off. They are ids without any text, 3000 at most: the oldest ones go first.

## Copy the memory to a file

`kairos-mem memory export --out <file>` writes the whole memory of the project **without encryption**. Keep it as you would keep the store. What you delete later stays in the copy, and importing that copy brings it back.

## Delete one entry

```sh
kairos-mem memory forget <id> --confirm
```

It rewrites the store without any version of its text, and deletes its [counts of use](#the-counts-of-use). If the entry was in Kairos, the next sync deletes it there. Kairos stops showing it, but keeps its versions until the project is deleted: if it had a secret, change it. To do it now:

```sh
kairos-mem sync
```

If the session is still in progress, its next prompts create a new entry.

## Delete everything

Follow the order: the token is needed to delete in Kairos.

1. **In Kairos**, if you synced. Forget the entries one by one and run `kairos-mem sync`, or delete them in the portal. Deleting the local folders does not delete anything on the server.
2. Close the session with Kairos. It revokes the token and deletes it from the computer:

   ```sh
   kairos-mem logout
   ```

3. [Uninstall](getting-started.md) the plugin, or remove the hooks from the client.
4. Delete the state folder.

   Linux and macOS:

   ```sh
   rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/kairos-mem"
   ```

   Windows, in PowerShell:

   ```powershell
   Remove-Item -Recurse -Force "$env:LOCALAPPDATA\kairos-mem"
   ```

5. Delete `~/.kairos`. Other plugins may have registered enrichers in `~/.kairos/enrichers`.
6. Delete `.kairos/project.json` in each project, and the copies `*.kairos-mem-*.bak` next to the configuration of your clients.

To delete only one project, find its folder with `meta.json`, and delete it in `store/` and in `journal/`.
