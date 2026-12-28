[Español](CHANGELOG.es.md)

# Changelog

## 1.14.1

- **OpenCode on a slow computer: more time to have the last session ready.** The start of a session has up to 1 second, instead of 300 ms, to process the closes that are pending; when it ran out, the last session arrived one session later. You only notice it if there is something pending and the computer is slow. If you have set `journal.replay.budget_ms`, your value still counts. Nothing changes in the other clients.

## 1.14.0

- **OpenCode: only version 2.** The adapter for OpenCode 1, which was never tested, is gone. If you still use OpenCode 1, stay in kairos-mem 1.13.1 or remove kairos-mem from `plugin` in `opencode.json`. Nothing changes in OpenCode 2, and `setup` still understands the keys of version 1 in a configuration that OpenCode 2 reads.
- **Tested with OpenCode 2.6.7** in each change; until now, with 2.0.12.

## 1.13.1

- **Fixed: a session with a lot of data was not kept.** With more than 32 KB of data, for example with 50 tasks that changed and long titles, the close failed and nothing of the session was saved. Now it is saved without a part of its longest lists, and it says so in its warnings; the decisions and the pending items always stay. If you have a close that failed because of this, `kairos-mem memory journal replay --retry-dead-letter` recovers it.
- **Fixed: one entry that was too large stopped the import of the custom-agents journal.** Now it is shortened in the same way, and an entry that still cannot be saved is listed with the unreadable ones while the import goes on.

## 1.13.0

- **It checks which server it connects to.** kairos-mem no longer connects to a link-local address or to the metadata address of a cloud, whatever name leads there, and `http://localhost` is only your own computer. It connects to the same address that it checked. A Kairos in a private network works as before. See [Which server it connects to](docs/privacy.md#which-server-it-connects-to).

## 1.12.0

- **Review what is no longer used**: `kairos-mem memory review` lists the memories that Kairos proposes to archive or to look at again, and `accept`, `snooze` and `reject` record what you decide. The agent can list and explain them; you decide. It needs Kairos 0.12.0 or later. See [memory review](docs/cli.md#memory-review).
- **What is archived in Kairos is hidden here too**, in the context and in the search, and comes back when it is unarchived.
- **What is recovered in Kairos comes back here** at the next sync. Until now, a deletion there was final in this computer. What you deleted here with `memory forget` does not come back.
- **The tags and the category that change in Kairos are kept.** The tags that were added or removed there, such as the mark of a rule, stay when the entry goes up again from here, together with the ones that you change here. So does its category; if you changed it here too, it is a conflict that you decide. See [Tags and category](docs/sync.md#tags-and-category).
- Fixed: Kairos refused every session captured from a client, because it went up with fields that Kairos does not take. The memories that you save were not affected. The sessions now go up with only what it takes, and the ones that were refused for this go up on the next sync, on their own.

## 1.11.1

- Fixed: a sync only replaces a text in Kairos when it is the one that went up from this computer. Any other text stays there, and if you also changed the entry here, it is a conflict that you decide. The same goes for deletions: another text stays there, and the deletion waits. Update to this version. See [Conflicts](docs/sync.md#conflicts).

## 1.11.0

- **The context at the start is an index**: the line of each session and of each validated memory says its state, its date, its id and about how many tokens it takes to open it with `kairos-mem memory show <id>`. The limit is still 4,000 characters.
- **The context comes back after `/clear` and after a compaction** in Claude Code and Codex. OpenCode never lost it. Cursor gives no moment to add it after a compaction. See [Context at the start](docs/how-it-works.md#context-at-the-start).
- **It counts how much each memory is used**: given in the context, named in an answer and opened. `kairos-mem doctor` shows it. It keeps only ids, days and numbers, and the context now asks the agent to name the id of the memory that it uses. The first two counts go up to Kairos 0.11.0 or later. See [The counts of use](docs/privacy.md#the-counts-of-use).
- **What your team validated reaches your agent**: each sync brings a copy of the newest validated memories of the project that are not on your computer, up to 30 with 300 characters each, and the context at the start shows a few, marked `team`. The copy is replaced in each sync and deleted when you log out or lose access. It needs a project linked to Kairos 0.7.0 or later. See [The memories of the team](docs/privacy.md#the-memories-of-the-team).
- Fixed: `kairos-mem memory show` did not open the id of a session that the context gave. Now it opens every id of the context.

## 1.10.1

- Fixed: Kairos refused every memory that you marked with `memory validate` (not the sessions), because it went up without the evidence that Kairos asks for. It now goes up with it. The ones that were refused for this go up on the next sync, on their own, also if their upload was cut; if nobody can tell what Kairos has, you get a conflict to decide. Your session or key needs the `validate` permission in the project; if it is missing, `kairos-mem doctor` says so.
- Fixed: `kairos-mem sync --retry-rejected` could send a memory over a text that someone had changed in Kairos in the meantime. Now the text there stays, or it is a conflict that you decide.

## 1.10.0

- **The secret filter reads names with Markdown format**, such as `**password:** …`, with their value on the same line, in a list or in a block of code. It also reads a value below the anchors and tags of YAML. These are the rules of Kairos 0.10.0. «clave» and «contraseña» can also have Markdown format, with their value on the same line, in a list or in a block of code. After you update, what is already kept goes through the new filter. The rules and their limits are in [Privacy](docs/privacy.md#redaction).
- `kairos-mem call --expect-resource URL`, for other plugins: the call is only sent if the project is linked to that Kairos.
- Tested against the real Kairos 0.10.0, also with a text that an administrator erased for good there.

## 1.9.1

- The secret filter takes much less time with some long texts. It hides the same as in 1.9.0.
- Tested against the real Kairos 0.9.0.

## 1.9.0

- **Each session keeps its result.** kairos-mem keeps the first paragraph of the last answer of the agent, up to 300 characters and without the secrets that the filter knows, and gives it to the next session. Your prompts are often a "yes" or a "go on", so what was done was not in the memory. It asks no model and spends no tokens to keep it. It goes to Kairos with the entry if the project is linked. To turn it off: `"journal": { "result": false }`.
- After a `<private>` prompt, no answer of that session is kept.
- There is a new hook, `Stop` (`afterAgentResponse` in Cursor). With the plugin you do nothing in Claude Code; in **Codex**, approve it with `/hooks`. If you installed with `setup --client`, run it again.
- **The AI summary, off by default, is another one.** For sessions of Claude Code, a background process asks `claude` for what was done, decided and left. It now sends your prompts and the final answers of the agent to Anthropic, and keeps them on your disk until the summary is done. It works with the login of your `claude`, without an API key. You turn it on with `"haiku"` or `"sonnet"` in `~/.kairos/config.json`; a project can only turn it off. **`"ai_summary": true` no longer turns anything on**, and `doctor` says it.
- Fixed: when a text ended with a comment line under a name such as `Password:`, the filter could hide items of an earlier list, or the whole text.

## 1.8.0

- **Security.** When the secret filter changes, what is already kept goes through the new one, in the background process that the hooks start or in a sync. Until now a secret of a format that was not known then was hidden only on showing it and on sending it, and stayed in `entries.jsonl`. If the entry was in Kairos, its clean text goes up as a new version, unless someone changed it there or your session cannot replace it; Kairos keeps the previous ones in its history. `kairos-mem doctor` says which entries had one, and in which the current text of Kairos can still have it: change those secrets.
- An upload that was cut and then refused by Kairos no longer keeps its whole text next to the entry, and a deletion that waits redacts its `source`.
- `kairos-mem setup --client claude,codex` works in PowerShell, which turned the list into another one.
- The guide to upgrade from 0.4.x asks you to disconnect 0.4 from all your projects before you install the plugin: in the ones left, each session would go to Kairos twice.

## 1.7.0

- `kairos-mem doctor` says in which clients it does not see the MCP of your Kairos. The plugin captures without it, but the agent does not have the Kairos tools.
- The guide to upgrade from 0.4.x says how to empty the captures in `failed` before you disconnect it, that the new MCP is registered by hand also with the plugin, how to have the `kairos-mem` command, and where the old queue is. With Codex, take 0.4 out of all your projects before you register the new MCP: with both, Codex does not start.
- `kairos-mem login` reminds you to tick all your projects of that Kairos: the new session replaces the previous one, and a project that you do not tick stops syncing until you log in again.

## 1.6.0

- If Kairos is unavailable or busy when an entry goes up, the entry waits and goes up later. Until now it was marked as rejected and needed `--retry-rejected`; what is already marked needs it once.
- A deletion now ends when its answer was lost, when the entry was already deleted in the portal, and when its last upload was cut before you forgot it. Until now Kairos could refuse it for conflict in every sync, and in the last case the text could stay in Kairos.
- If you forget an entry whose upload was cut, and another person had uploaded the same `source`, theirs is not deleted. It needs a session that can read the project.
- kairos-mem reads the stable code that Kairos gives since 0.8.0 when it refuses a tool. With Kairos 0.7.0 it still reads the text.

## 1.5.1

- **Security, Windows.** kairos-mem started `git`, and `kairos-mem login` started `explorer.exe`, by their names. Windows looks first in the current folder, so a repository that brought its own `git.exe` or `explorer.exe` in its root could run it with your user. This affects every version up to 1.5.0. Now only the programs of Windows and of the whole folders of your `PATH` run.
- **Security.** If a server, or a gateway in front of it, repeats your credential in an error or in a field of its answer, kairos-mem neither shows nor keeps it. Until now, the `server_code` of an error could carry it to the output.
- A `kairos-mem login` that cannot store the new session closes it in Kairos, or says that you have to revoke it in the portal. Until now it stayed open and nobody knew. On Windows it also waits for whoever is reading the file.
- Two logins at the same time leave one open session, and a `logout` never removes the session that a login has just stored.
- The page of the browser says how the login ended. Until now it said that kairos-mem had access before knowing it.
- A strange request to the port of the login no longer ends it, and a connection that the browser leaves open no longer keeps the command running.
- `login` and `doctor` warn when the address of Kairos is `http://` and is not of your computer.
- The programs that kairos-mem starts, such as git or the enrichers of other plugins, no longer receive `KAIROS_MEM_TOKEN` or `KAIROS_MEM_RESOURCE`.

## 1.5.0

- `kairos-mem login`, `sync` and `logout` work with a released Kairos: the minimum version is 0.7.0. The documentation no longer says that you have to wait.
- kairos-mem works in Cursor: `kairos-mem setup --client cursor --yes` registers its hooks and, in a linked project, the Kairos MCP. It follows the documentation of Cursor and has not run in a real one yet. [How to install it](docs/getting-started.md#cursor).
- `setup --client all` now includes Cursor, and creates `~/.cursor` if you do not have it. If a file of Cursor needs you, it says so and goes on with the other clients.
- A new `kairos-mem login` revokes in Kairos the session that it replaces. Until now it stayed open until it expired.
- With a session that cannot write in the project, or does not reach it, the entries stay pending and go up after a login that can. Until now they were marked as rejected and needed `--retry-rejected`; what is already marked needs it once.
- When two computers save an entry with the same `source`, the second one is a conflict that you can resolve, or the same entry if the text is the same. Until now it was rejected with no way out.
- If the first upload of an entry is cut and another computer had already uploaded the same `source`, the entry of the other one is not taken as yours. Until now, forgetting yours could delete it in Kairos.
- An error of a search in Kairos never shows your credential.
- `memory search --scope server` says that the session cannot read, instead of finding nothing.
- `kairos-mem login --device` says that the server does not offer it when the server answers so. A cut of the network or a busy server no longer ends it: it goes on until the code expires.
- `kairos-mem login` says whose account it is.
- A private key without its end is also refused when a token is glued in front of it. Until now the token could hide the start of the key, and its text stayed.
- `setup --client codex` registers `SessionEnd` with 3 seconds, the most that Codex gives, so Codex no longer warns. Repeat it to correct a previous one.

## 1.4.3

- A token of `kairos-mem login` (`mpo_…`) that appears in a conversation or in a text is redacted. Until now, only the older keys (`mp_…`) were, unless something next to the token showed what it was. No released Kairos issues these tokens yet.
- `kairos-mem login` uses the addresses that the server publishes, and only if they are of the same server. If Kairos knows itself by another address, it says which one at once instead of waiting 10 minutes.
- `setup` and the documentation register the Kairos MCP as `<url>/mcp/`, with the final slash. Without it, a client could not connect to a Kairos up to 0.6.0 behind HTTPS. [How to correct a client already registered](docs/sync.md#correct-an-address-without-the-final-slash). The sync was not affected.
- The guide to upgrade from 0.4.x says when its queue is empty, what to keep and which old file to delete.

## 1.4.2

- `kairos-mem login` says at once that a Kairos server does not have this login yet, as with Kairos 0.6.0. Until now it opened a page that does not exist and waited 10 minutes. The documentation says it too, and the guide to upgrade from 0.4.x keeps the old key and the old client until the login works.

## 1.4.1

- Each lesson candidate is decided on its own. Until now, two that differed only in letters of another alphabet or in signs such as `µ` could share their identifier, and deciding one decided the other. What you decided with 1.4.0 stays decided.
- When you join or import memory, an earlier decision stays with its candidate, also if older texts arrive.
- A long search in a memory in Chinese or Japanese is about 5 times faster, measured with 2,000 synthetic entries in Chinese. A search of a word in Latin letters there is about 4 times faster.

## 1.4.0

- Two more secrets are redacted: the token of a Kairos invitation link (`kinv_…`) and the client secret of a Google OAuth client (`GOCSPX-…`).
- A secret that an earlier version saved because it did not know its format no longer goes out in a sync, a search, an export or `memory view`. It is still in the files of the memory, and an upload that was cut before updating is sent again as it was: forget the entry and change the secret.
- The search works in any alphabet. Until now, a search in Russian, Greek, Chinese or Japanese gave all the entries.
- A search of only common or short words, such as `C`, gives the entries that have them, not all.
- The search is 2 to 4 times faster in a big memory, measured with 20,000 synthetic entries.
- The store of a project without Kairos no longer grows without limit: it drops the old versions of the entries as the others do.

## 1.3.0

- The messages, the context for the agent and the text of the new entries are in English or in Spanish, as your system is. Until now they were always in Spanish. You can choose with `KAIROS_MEM_LANG` or with `language` in `~/.kairos/config.json`. The JSON keys and the codes do not change.
- `memory view` opens the memory of the project in the browser, only to read. It listens only on this computer, the link works once, and it closes by itself.

## 1.2.0

- The summary of a session names its commits. A session that committed all its work looked empty until now, and could be discarded. Its files now include those of the commits.
- `memory search --file` also finds the entries that name the file in their text, with the decisions first. It accepts absolute paths.
- The excerpt of a session in a search shows its decisions, not a heading that all sessions share.
- `setup --join` brings into a linked project the memory from before the binding, also when the project already has some.
- `memory export` and `memory import` copy the memory of a project to a file and back, without a Kairos account.
- Files with accents in their name are kept with their real name.
- A session with a changed file whose path is over 500 characters is no longer lost. Before, about 60 Cyrillic or 40 Chinese characters were enough.

## 1.1.0

- The context at the start chooses better with uncommitted files. Until now every session had touched files, even an empty one, and only the newest session of each day was quoted. After the newest one, it now prefers those of the last 7 days with decisions, pending items, tasks or a written summary, also of the same day.
- The context of an initiative skips the sessions that say nothing.
- Searches and the start of a session are faster with a lot of memory: the index is read once, and the context reads only the entries it may quote. With 3,000 synthetic entries on Windows, a session started in 0.13 s instead of 41 s, which is over the 30 s limit of the hook.
- The start and the end of a session are faster on Windows: the hooks no longer run `whoami` and `icacls` to decide whether to start the sync. The sync checks the token before using it.
- The local search gives more weight to the words that few entries have.
- `setup --client` asks Kairos for a short list of tools for the agent, if the server offers it. No released version of Kairos does yet.
- A sync opens one connection for the whole pass instead of one for each entry.
- The store no longer grows without limit: at the end of a sync, it drops the old versions of the entries when they are half of the file or more, from 1 MiB.
- A manual sync waits for the one in the background instead of running at the same time. If a sync was cut, its lock is taken over after 5 minutes at most, and `doctor` warns about a damaged one.
- `kairos-mem doctor --online` says when the project has capture off in Kairos, which is the default of a new project. Those entries always stay pending and go up when it is turned on.
- A `capture` value that is not valid, or a settings file that cannot be read, now turns capture off and says so. Until now it was ignored and capture stayed on.
- `setup --client` does not add the hooks where the plugin is on, and removes the ones it had added: each prompt counted twice.
- `kairos-mem doctor` lists the ids of the sync conflicts, and says if there is memory from before the project was linked. `kairos-mem help` lists all the commands.
- A session that ends in the folder of another repository no longer stores the names of the files changed there. With sync on, they went up to the Kairos project of the session. The same applies when the folder is a link into another repository, or the client runs with `GIT_DIR` or similar variables.
- The documentation is in English and Spanish, with new pages about configuration, commands, privacy, sync and troubleshooting.

## 1.0.0

- Memory works locally first, without an account. From your messages it only keeps the sentences with a decision or a pending item, not the whole text. It lets you search and curate memories.
- The CLI contract and the memory contract v1 let other plugins read and save memory.
- Logging in with OAuth lets you sync the memory with Kairos. The curation changes of the portal come back to the local store (S3).
- There are only three hooks: `SessionStart`, `UserPromptSubmit` and `SessionEnd`. A process is no longer started for each tool the agent uses.
- The initial context says each thing once and takes 4,000 characters at most.
- `memory journal status` shows the discarded sessions and why. `status --session-id` tells another plugin whether kairos-mem captured a session.
- With several profiles of a client, `~/.kairos/install.json` remembers all the installations and offers the newest one that exists.
- The plugin integrates the capture and the recovery of context in Claude Code, Codex and OpenCode 2. The module also carries the OpenCode 1 adapter, not tested in that version: if you use it, add the installation folder to `plugin` yourself.
- Without a Kairos account, `kairos-mem setup --client` registers only the local capture.

This version replaces `@daycry/kairos` 0.4.x. The per-project runtime, reading keys from a file (`--key-file`), the stdio MCP bridge and the `code_*` tools are removed. In CI, service credentials with `KAIROS_MEM_TOKEN` and `KAIROS_MEM_RESOURCE` are still valid. See the [upgrade guide from 0.4](https://github.com/daycry/kairos-mem/blob/HEAD/docs/upgrade-from-0.4.md).
