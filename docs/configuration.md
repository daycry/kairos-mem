[Español](configuration.es.md)

# Configuration

kairos-mem works without configuration. Two optional files change its behaviour, and neither holds secrets.

| File | Scope | Who writes it |
|---|---|---|
| `.kairos/project.json`, at the root of the repository | One project. You can commit it, and then it applies to the whole team | `kairos-mem setup`, or you |
| `~/.kairos/config.json` | Every project of your user | You. No command writes it |

`~` is your home folder; on Windows, `%USERPROFILE%`.

## Precedence

For each key: the project file wins over your user file, and your user file wins over the default. A value that is not in the tables below is ignored, and the next source decides, except for `capture`.

**In doubt, capture is off.** If the first file that has `capture` gives it a value that is not in the table, nothing is captured, the next session tells the agent and `doctor` says where to look. The same happens if a file that has to be read is not valid JSON or has more than 65,536 characters. `false` counts as `off`, and `Off` and `off` are the same. Check the result with `kairos-mem doctor`, whose second line shows the values in force.

## Keys for both files

| Key | Type | Values or range | Default | What it does |
|---|---|---|---|---|
| `capture` | text | `off`, `summary`, `full` | `summary` in a git repository or in a folder with `.kairos/project.json`; always `off` elsewhere | Captures the sessions. `full` does the same as `summary` today |
| `context` | text | `off`, `auto` | `auto` | Gives context to the agent at the start of a session |
| `journal.turns` | boolean | `true`, `false` | `true` | With `false`, the prompts are not read: a session keeps only its data and the changed files, and the filter of empty sessions does not apply |
| `journal.result` | boolean | `true`, `false` | `true` | Keeps the start of the last answer of the agent as the [result of the session](how-it-works.md#the-result-of-a-session). With `journal.turns: false` it is not kept either |
| `journal.ai_summary` | text | `false`, `"haiku"`, `"sonnet"` | `false` | Asks that model of Claude for a summary. Only your user file turns it on; a project can only turn it off, with `false` or any other value that is not a model. See [AI summary](#ai-summary) |
| `journal.orphan_window_min` | integer | 1 to 525600 minutes | `1440` | Idle time after which a session that never closed is recovered |
| `journal.inactivity_window_min` | integer | 1 to 525600 minutes | `30` | The same, when kairos-mem can see that the transcript of the client is idle too |
| `journal.replay.budget_ms` | integer | 0 to 5000 ms | `300`; in OpenCode, `1000` | Time to process pending closes at the start of a session |
| `journal.replay.max` | integer | 0 to 50 | `3` | Pending closes processed at the start of a session |

- An integer outside its range is moved to the nearest limit. Something that is not an integer is ignored.
- Each key of `journal` is taken separately from the project or from your user file, except `ai_summary`. `journal.replay` is taken as a whole: if the project has it, yours is not read.
- With `0` in `budget_ms` or in `max`, the start of a session processes nothing. You have to run `kairos-mem memory journal replay`.

## The language

The messages, the context for the agent and the text of each new entry are in English or in Spanish. The first of these that is set decides:

1. The variable `KAIROS_MEM_LANG`, with `en` or `es`.
2. `language` in `~/.kairos/config.json`, with `en` or `es`. For example, `{ "language": "en" }`.
3. The language of the system: Spanish if it is Spanish, and English if it is any other.

It is yours and not of the project: `language` in `.kairos/project.json` is ignored. The entries that already exist stay as they were written. What you and the agent write is never translated. The errors of the CLI and the keys of the JSON are always the same.

## Keys only for `.kairos/project.json`

| Key | Type | Value | What it does |
|---|---|---|---|
| `schema` | number | `1`, required | Version of the format |
| `url` | text | `http` or `https` address, without user or password | The Kairos server |
| `project_id` | text | 1 to 64 characters: lower-case letters, digits, `-` and `_`; the first one, a letter or a digit | The project in Kairos |

`url` and `project_id` go together. Without both, the project uses only local memory.

Example with everything:

```json
{
  "schema": 1,
  "url": "https://kairos.example.com",
  "project_id": "my-project",
  "capture": "summary",
  "context": "auto",
  "journal": {
    "inactivity_window_min": 60,
    "replay": { "budget_ms": 1000, "max": 5 }
  }
}
```

**Do not leave out `"schema": 1`.** Without it, or with invalid JSON, the file is broken: kairos-mem captures nothing in that project, so as not to mix memories. The next session tells the agent, and `kairos-mem doctor` gives the detail.

A broken `~/.kairos/config.json` turns capture off in every project that does not set `capture` in its own file.

## Which folder is the project

kairos-mem goes up from the current folder to the first one with `.git`. That is the project, and there it looks for `.kairos/project.json`. If there is no git repository, only the current folder counts: a `.kairos/project.json` in a parent folder is not used.

Without a binding, the memory belongs to the **path** of the repository. Each clone and each git worktree has its own. With a binding, all the copies of the project on that computer share the memory.

## Turn it off

### Capture, in one project

```sh
kairos-mem setup --capture off --yes
```

It writes `"capture": "off"` in `.kairos/project.json`. With capture off:

- nothing new is captured, and the session logs not yet processed are **deleted**;
- the agent gets no context at the start either;
- the memory you already had stays, and you can still search it and save by hand;
- the sync does not upload sessions. Other entries do go up.

### Capture, in every project

Write this in `~/.kairos/config.json`:

```json
{ "capture": "off" }
```

A project whose own file says `"capture": "summary"` or `"full"` keeps capturing.

### Only the context

```sh
kairos-mem setup --context off --yes
```

Or `{ "context": "off" }` in `~/.kairos/config.json`. It keeps capturing, but gives no memory to the agent. A short warning can still appear if the queue has a problem.

### One prompt

Write `<private>` in it. See [Privacy](privacy.md#the-private-tag).

### The automatic sync

Set `KAIROS_MEM_NO_AUTOSYNC=1` in the environment of the client. The hooks no longer start the sync; `kairos-mem sync` still works.

### The whole plugin

```sh
claude plugin disable kairos-mem@kairos-mem
```

In Codex, remove it with `codex plugin remove kairos-mem@kairos-mem`.

## Environment variables

### To configure kairos-mem

| Variable | What it does |
|---|---|
| `KAIROS_MEM_TOKEN` | Credential for CI. It is never stored. It goes together with the next one |
| `KAIROS_MEM_RESOURCE` | Address of the Kairos server that the credential belongs to |
| `KAIROS_MEM_NO_AUTOSYNC` | With the value `1`, the hooks do not start the sync |
| `KAIROS_MEM_LANG` | [The language](#the-language) of the messages: `en` or `es` |
| `KAIROS_MEM_BIN` | Path of the CLI that other plugins must use, before the `PATH` and `install.json` |
| `ANTHROPIC_API_KEY` | Not of kairos-mem: if it is set, `claude` uses it for the [AI summary](#ai-summary) and it is billed to that key |

### To move folders

| Variable | What it moves | Without it |
|---|---|---|
| `LOCALAPPDATA` | State folder on Windows | `%USERPROFILE%\AppData\Local` |
| `XDG_STATE_HOME` | State folder on Linux and macOS | `~/.local/state` |
| `XDG_CONFIG_HOME` | Configuration of OpenCode that `setup` edits | `~/.config` |
| `CODEX_HOME` | Folder of Codex: `setup` edits it, and it is where the transcripts are checked | `~/.codex` |
| `CLAUDE_CONFIG_DIR` | Folder of Claude Code: the same | `~/.claude` |

`~/.kairos` has no variable of its own. It follows the home folder of the system: `HOME` on Linux and macOS, `USERPROFILE` on Windows.

### Set by the client or the system

You do not need to touch these.

| Variable | What it is read for |
|---|---|
| `CURSOR_PROJECT_DIR` | Folder of the project in the hooks of Cursor |
| `CLAUDE_PROJECT_DIR` | Folder of the project in the hooks. Without it, the one the client sends in the event |
| `CLAUDE_PLUGIN_ROOT`, `PLUGIN_ROOT`, `CURSOR_PLUGIN_ROOT` | To record in `install.json` that it is installed as a plugin |
| `PATH`, `PATHEXT` | To find `kairos-mem`, `claude` and, from OpenCode, `node` |
| `SystemRoot` | To run `whoami` and `icacls` on Windows, which protect the token |
| `OneDrive…` | `doctor` warns if the private data is inside OneDrive |

### Internal

| Variable | Use |
|---|---|
| `KAIROS_MEM_JOURNAL_IA` | kairos-mem sets it to `0` in the `claude` process of the AI summary, so that its hooks do nothing there |
| `KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS`, `NODE_TEST_CONTEXT` | Only for the tests |

## AI summary

It is off by default, and only works for sessions of **Claude Code**. To turn it on in all your projects, write this in `~/.kairos/config.json`:

```json
{ "journal": { "ai_summary": "haiku" } }
```

`"sonnet"` uses the Sonnet model of your version of Claude Code, which costs more. To leave one project out, write `"ai_summary": false` in the `journal` of its `.kairos/project.json`. A project cannot turn it on: a repository that you clone must not spend your quota.

**What it does.** When a session has closed, the process that the hooks start in the background asks `claude` what was done, what was decided and what is left. The answer replaces the summary, the decisions and the pending items of its entry. If the session goes on later, the next summary starts from the previous one. The next session sees it marked as written by the AI and not checked.

**What it sends to Anthropic.** Your prompts and the final answers of the agent in that session, without the secrets that the filter knows, plus the decisions, pending items and commits of the entry. Of each text, 4,000 characters at most, and of a session, 40,000: the beginning and, mostly, the end. With a subscription, Claude Code adds the e-mail of your account; kairos-mem takes it, and your user name of the computer, out of the summary, unless the session itself says them. Until the summary is done, those texts [wait on your disk](privacy.md#the-texts-of-the-ai-summary).

**What it costs.** One call for each closed session, with the login of your `claude`: it counts towards the limits of your subscription, or it is billed if you use an API key. We estimate 0.002 USD for each session with Haiku and 0.04 USD with Sonnet at API prices; it is not a measurement. One short session that we made up cost 0.001 USD with Haiku and 0.014 USD with Sonnet. `kairos-mem memory journal status` shows what Claude Code says that yours have cost.

**How it is called.** `claude -p --safe-mode`, without tools, in an empty folder and without saving the session: it does not run your hooks, plugins or MCP servers, nor read your `CLAUDE.md`. It needs a Claude Code that knows `--safe-mode`; with an older one there is no summary.

**If it fails**, the entry keeps its normal summary, and `kairos-mem doctor` says why. Each session gets 3 attempts at most, also if the process is cut; then its texts are deleted. The usual causes:

| Cause | What to do |
|---|---|
| `claude` is not found | Install Claude Code in the `PATH`. On Windows it has to be `claude.exe`, or the one that npm installs. The texts wait for it 7 days, and this does not count as an attempt |
| `claude` exits with an error | Update it, and run `claude` in a terminal to check that you are logged in |
| `KAIROS_MEM_NO_AUTOSYNC=1` | The hooks do not start the background process. Do it by hand |

To do now the summaries that wait, up to 3 each time:

```sh
kairos-mem memory journal replay
```

Before 1.9.0, `"ai_summary": true` sent only the decisions and pending items. That value no longer turns anything on, and `doctor` tells you.
