[Español](how-it-works.es.md)

# How it works

```mermaid
flowchart LR
  P[Prompt] -->|UserPromptSubmit| L[Session log]
  A[Answer] -->|Stop| L
  E[Session end] -->|SessionEnd| Q[Queue]
  L --> M[Next session start]
  Q --> M
  M -->|SessionStart| S[(Local store)]
  S --> C[Context for the agent]
  S <-->|optional sync| K[Kairos]
```

1. Each prompt leaves its decisions and pending items in a session log, and each answer, its first paragraph.
2. The end of the session leaves a note in a queue.
3. The next session start turns that note into an entry of the local store.
4. It then gives the agent the most useful memory as context.
5. If the project is linked to Kairos, a separate process syncs the store.

## Hooks

| Hook | What it does | Limit in Claude Code | Limit in Codex |
|---|---|---|---|
| `SessionStart` | Processes pending closes, recovers cut sessions, gives the context and starts the sync | 30 s | 30 s |
| `UserPromptSubmit` | Extracts the decisions and pending items of the prompt | 15 s, in the background | 15 s |
| `Stop` | Keeps the start of the answer of the agent | 15 s, in the background | 15 s |
| `SessionEnd` | Puts the close in the queue and starts the sync | 5 s | 3 s |

- The client applies the limit. In normal use the hooks take much less.
- A hook never stops your session: it always ends with exit code 0.
- No hook uses the network. The sync runs in its own process, which the session does not wait for.
- No process runs for each tool the agent uses.
- Subagents are not captured.

**In Claude Code the hooks of the prompt and of the answer are asynchronous**, so as not to delay you. A session that ends within a fraction of a second of its prompt can lose that turn, and one that ends right after the last answer, as `claude -p` does, can lose its result.

### OpenCode 2

There are no separate processes: the plugin runs inside OpenCode.

| OpenCode 2 | Equivalent |
|---|---|
| `prompt` hook | `UserPromptSubmit` |
| `context` hook | `SessionStart`. The context is computed once per session and goes in each request |
| `session.execution.succeeded` event | `Stop` and `SessionEnd`, each time the agent finishes answering |

### Cursor

| Cursor | Equivalent | Limit |
|---|---|---|
| `sessionStart` | `SessionStart`. Cursor does not wait for it, so the context could arrive after the first prompt | 30 s |
| `beforeSubmitPrompt` | `UserPromptSubmit`. Cursor waits for it | 15 s |
| `afterAgentResponse` | `Stop`, for each message of the agent. The last one counts | 15 s |
| `sessionEnd` | `SessionEnd`. Cursor does not wait for it | 30 s |

- The project is the one Cursor names in the event. With several folders open, it is the first one that is a project, also if you are working in another. If it names none, nothing is captured.
- Cursor sends your email address and the path of the transcript. kairos-mem stores neither, and does not read the transcript.
- To count an event once when two hooks bring it, it leaves an empty file for a day in the folder `cursor` of its state folder. The name of the file is a hash.

## What is taken from a prompt

kairos-mem splits the prompt into sentences and keeps those with a decision or pending marker. The text goes through redaction before this.

| Type | Some markers in English | Some markers in Spanish |
|---|---|---|
| Decision | `we decided`, `decided to`, `decision:`, `let's use`, `we'll go with`, `going with`, `we chose` | `decidimos`, `decisión`, `acordamos`, `optamos por`, `vamos a usar`, `elegimos`, `descartamos` |
| Pending | `pending`, `next session`, `don't forget`, `remind me`, `todo:`, `to-do:` | `pendiente`, `queda por`, `falta por`, `más tarde`, `en otra sesión`, `recuérdame`, `no olvides` |

It reads the first 4,000 characters of each prompt. It keeps up to 8 decisions and 8 pending items for each session, of 200 characters each. A decision in other words is not detected: save it with [`memory save`](cli.md#memory-save).

## The result of a session

What was done is said in the answers of the agent, not in your prompts. kairos-mem keeps the first paragraph of the last one as the result of the session, without asking any model:

- It leaves out code, tables, headings and the marks of Markdown. An introduction that ends in a colon goes with what follows it.
- It keeps 300 characters at most, cut at a sentence or at a word.
- An answer that says nothing, such as `Done.`, is skipped, and the previous result stays.
- It does not keep any answer after a `<private>` prompt in that session, nor those of subagents.

It is a quote of what the agent said, not a check that it is true. To turn it off, write `"journal": { "result": false }` in your [settings](configuration.md#keys-for-both-files). For a summary of the whole session there is the [AI summary](configuration.md#ai-summary), off by default.

## Queue

`SessionEnd` has little time, so it only writes a small file. It works the same without network.

| Situation | What happens |
|---|---|
| Normal close | The file waits in the queue until the next session start |
| The hook runs out of time | A copy stays in `pending/`, and the next start puts it in the queue |
| Processing fails because of the disk or permissions | It is tried up to 3 times, with a wait of 60 s and then 120 s |
| It fails 3 times, or the data is not valid | It goes to `dead-letter/`. It is never deleted by itself |
| It is processed | It stays in `done/` for 30 days |

At a session start, kairos-mem processes up to 3 closes and does not begin another one after 300 ms, or after 1 second in OpenCode. The rest waits for the next start. On a slow machine, raise [`journal.replay.budget_ms`](configuration.md#keys-for-both-files).

## Session entry

Each session has one entry. If you resume a session, its entry grows. It contains:

- the date, the client, the session id and the reason of the close;
- the number of prompts;
- the decisions and pending items;
- the [result](#the-result-of-a-session);
- the subject and the short id of up to 10 commits, from the reflog of the working folder. They are those made there between the first prompt and the close, also if another session made them. What a `git pull` brings does not count. None are kept if that folder is gone or belongs to another repository. If it was another worktree or clone of the project and is gone, no changed files are kept either. A commit undone later with `git reset` stays in the list;
- up to 10 paths of files: first those of the commits, and then those with uncommitted changes, from `git status`. The latter are those of the working tree when the close is processed, also if another session changed them;
- data that another plugin adds with an [enricher](../contracts/memory/v1/README.md#extension-enrichers-enricher-1), such as the tasks that changed.

### Which sessions leave no entry

A session is discarded if **all** of this is true: one prompt at most, no changed files, no commits, no decisions, no pending items and no data from an enricher. An answer of the agent does not save it. It is kept if git did not answer, because then it is not known whether there were changes.

`kairos-mem memory journal status` shows the last discarded ones and why.

## Context at the start

The limit is **4,000 characters**. It is given on starting and on resuming a session, and again after `/clear` and after a compaction, because the agent no longer has it then.

It is an index. The line of each session and of each validated memory says its state, its date, its id and about how many tokens it takes to open it:

```text
- [decision · rule · 2026-12-20] Dates are always in UTC (km_01MARQCF18EMXMA728PTN1JSEK · ~180 tok)
```

`kairos-mem memory show <id>` opens any of them. The tokens are an estimate: one for every 2 characters that `memory show` prints. The last line asks the agent to name the id of the memory that its answer uses, which lets kairos-mem [count its use](privacy.md#the-counts-of-use).

After your validated memories come up to 3 that are [only in Kairos](sync.md#what-comes-back-from-the-portal), or more if you have fewer than 8. They say `team`, their id is the one in Kairos, and they never take the place of one of yours.

| Client | After `/clear` or a new conversation | After a compaction |
|---|---|---|
| Claude Code | Yes | Yes |
| Codex | Yes | Yes, except a compaction in the 3 seconds after it was given |
| OpenCode | Yes | It never loses it: the context goes in each request |
| Cursor | Yes, as in any new conversation | No: Cursor gives no moment to add it |

The row of Cursor comes from its documentation: it is not tested in a real Cursor.

| Order | Block | What it has | Limit |
|---:|---|---|---|
| 1 | Sessions | The newest one that says something, and another one. For the second one, a session with a result, decisions, pending items, tasks, commits or a written summary is preferred, also of the same day, if it is at most 7 days older than the first. If there is none, the newest one of another date. Its result, and up to 3 decisions, 3 tasks and 3 files of each, of 120 characters | 2 |
| 2 | Validated memory | Entries you promoted to rule or workflow first, then the validated ones | 8 |
| 3 | Pending items | Those of the sessions above, then those of the latest 3. If its session is not above, the line ends with its date and id | 6 |

If not everything fits, the pending items take half at most, the sessions take what they need of the rest, and the validated memory takes what is left. It cuts by whole lines.

Everything is presented to the agent as quotes, not as instructions. Forgotten, replaced and deleted-in-Kairos entries do not appear.

To see that context at any time:

```sh
echo '{"max_chars":4000}' | kairos-mem memory context --json
```

## Recovery of cut sessions

A session can end without its close: the terminal is killed, the computer turns off, or the hook does not finish in time. Its prompts are still in the session log. At the next session start, kairos-mem recovers it if it has been idle for long enough:

| Case | Idle time |
|---|---|
| kairos-mem knows the transcript of the client, and it is idle too (Claude Code and Codex) | 30 minutes |
| It does not know it | 24 hours |

**Codex gives `SessionEnd` 3 seconds at most.** A cut close is recovered after 30 idle minutes, at the next session start.

These entries say `cierre: recuperado_sin_cierre`. To recover one now, without waiting:

```sh
kairos-mem memory journal recover --session-id <id>
```

## Local store

Each project has its folder in the state folder. The entries are in `entries.jsonl`, a file where each change adds a line. Only the last version of each entry counts.

**Compaction.** At the end of a sync, or on saving a session in a project without Kairos, if the file is 1 MiB or more and the old versions take half of it or more, it is rewritten without them. It is not done if the file has a damaged line, which could still be repaired. `memory forget` also rewrites it.

**Several processes.** A lock lets only one write at a time. A lock whose process has died is recovered automatically. That of the sync is also recovered if it was not renewed for 5 minutes.

| Data | How long it is kept |
|---|---|
| Entries | Until you forget them |
| Session logs | Until they become an entry, or 30 days |
| Processed closes, `done/` | 30 days |
| Failed closes, `dead-letter/` | Until you retry or delete them |
| Marks of which sessions ran the hooks | 45 days |

## Sync

With a linked project and a login, the hooks start `kairos-mem sync --background` at the start and at the end of a session. It does nothing if another one is running, if the last one was less than 60 seconds ago, or if the server asked it to wait.

Each pass sends the deletions, up to 50 entries, and then brings back what was curated in the Kairos portal. A repeated send does not create copies: the identifiers are always the same for the same entry.

If you edit an entry here and it also changed in the portal, there is a **conflict**: nothing is sent or replaced until you choose. See [Sync with Kairos](sync.md#conflicts).
