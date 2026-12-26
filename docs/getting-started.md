[Español](getting-started.es.md)

# Getting started

## What you need

| Requirement | Why |
|---|---|
| Node.js 20.12 or later in the `PATH` | The hooks run `node` |
| git, and a git repository | Outside a repository nothing is captured by default |
| Claude Code, Codex, OpenCode 2 or Cursor | The hooks run inside them. The CLI works without a client |

The CI tests kairos-mem on Windows, Linux and macOS with Node 20.12 and 22. It also runs it inside real clients on Windows and Linux: Claude Code 2.1.356, Codex 0.169.0 and OpenCode 2.0.12, plus the latest version of each once a week. Cursor is not in those tests: its support follows its documentation and has not run in a real Cursor yet. OpenCode 1 is included but not tested.

## Which installation to choose

| You use | Install |
|---|---|
| Claude Code or Codex | The plugin. Add the CLI if you want commands in the terminal |
| OpenCode 2 | The CLI, and then `kairos-mem setup --client opencode --yes` |
| Cursor | The CLI, and then `kairos-mem setup --client cursor --yes` |
| No client, scripts or CI | The CLI alone |

Use one way for each client. If you install the plugin after `setup --client`, the hooks run twice and each prompt counts as two: run `setup --client` again and it removes its own. In Cursor a repeated hook counts only once.

## Claude Code

### Install

```sh
claude plugin marketplace add daycry/kairos-mem
```

```sh
claude plugin install kairos-mem@kairos-mem
```

Restart Claude Code. The plugin brings the hooks and two skills, `kairos-memory` and `kairos-setup`.

### Update

```sh
claude plugin marketplace update kairos-mem
```

```sh
claude plugin update kairos-mem@kairos-mem
```

Restart Claude Code to apply it.

### Uninstall

```sh
claude plugin uninstall kairos-mem@kairos-mem
```

```sh
claude plugin marketplace remove kairos-mem
```

## Codex

### Install

```sh
codex plugin marketplace add daycry/kairos-mem
```

```sh
codex plugin add kairos-mem@kairos-mem
```

Open Codex, type `/hooks` and approve the four kairos-mem hooks: `SessionStart`, `UserPromptSubmit`, `Stop` and `SessionEnd`. Codex does not run a hook you have not approved, so until then nothing is captured. If you come from a version before 1.9.0, `Stop` is new: approve it too.

### Update

```sh
codex plugin marketplace upgrade kairos-mem
```

```sh
codex plugin add kairos-mem@kairos-mem
```

These two steps come from the help of Codex 0.169; the change from one version to another has not been tested. Open `/hooks` afterwards. If Codex shows the hooks as pending, approve them again.

### Uninstall

```sh
codex plugin remove kairos-mem@kairos-mem
```

```sh
codex plugin marketplace remove kairos-mem
```

## The CLI

The package is not in the npm registry yet. Install the `.tgz` of a [GitHub release](https://github.com/daycry/kairos-mem/releases). To install another version, change the two version numbers in the address.

### Install

```sh
npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.10.0/daycry-kairos-mem-1.10.0.tgz
```

```sh
kairos-mem --version
```

```text
1.10.0
```

The file `SHA256SUMS` of the release carries the sha256 of the package.

### Update

Run the same `npm i -g` command with the address of the new version.

### Uninstall

If you used `setup --client`, first remove what it wrote in each client (see [below](#what-setup---client-writes)). Otherwise the client keeps calling a file that is no longer there.

```sh
npm uninstall -g @daycry/kairos-mem
```

### Without installing the CLI

The plugin records where it is in `~/.kairos/install.json`, in the field `bin`. You can run that file with Node:

```sh
node "/path/in/bin/kairos-mem.mjs" doctor
```

## OpenCode 2

### Install

Install the [CLI](#the-cli) and register it. The first command only shows the changes; the second one writes them:

```sh
kairos-mem setup --client opencode
```

```sh
kairos-mem setup --client opencode --yes
```

It adds the folder of the package to `plugins` in `opencode.json`. Restart OpenCode. If your configuration is `opencode.jsonc`, kairos-mem does not edit it: it prints what to add by hand.

Run `setup` inside your project. If the project has a Kairos binding, it also registers the Kairos MCP server.

### Update

Update the CLI. Repeat `setup --client opencode --yes` if the folder of the package has changed, for example after changing the Node version with a version manager.

### Uninstall

Remove the folder of `@daycry/kairos-mem` from `plugins` in `opencode.json`, and `mcp.servers.kairos` if you added it. Then uninstall the CLI.

### OpenCode 1

The package carries an adapter for OpenCode 1, not tested in that version. If you use it, add the folder of the package to `plugin` in `opencode.json`.

## Cursor

The documentation of Cursor now also calls it Grok Build.

### Install

Install the [CLI](#the-cli) and register it. The first command only shows the changes; the second one writes them:

```sh
kairos-mem setup --client cursor
```

```sh
kairos-mem setup --client cursor --yes
```

It adds four hooks to `~/.cursor/hooks.json`. Cursor reads the file again by itself; if the hooks do not appear in the **Hooks** tab of **Customize**, restart it. Run `setup` inside your project: if it is linked to Kairos, it also registers [the Kairos MCP server](sync.md#the-kairos-tools-in-the-agent-mcp).

- **If you also use Claude Code:** Cursor runs the hooks of `~/.claude/settings.json` too, unless you turn off **Include Third-Party Plugins, Skills, and Other Configs** in its settings. kairos-mem notices it and counts each prompt once. On Windows, do not count on those hooks alone: PowerShell does not accept the way they are written.
- **On Windows, check your accents:** Cursor passes the prompts through PowerShell. The command that `setup` registers kept the accents in two of the three ways of passing them that we tried, and we have not tried a real Cursor. If an entry shows odd characters instead of an accent, [tell us](https://github.com/daycry/kairos-mem/issues).
- **Where it does not capture:** in the cloud agents of Cursor, which do not read `~/.cursor`, nor in the Terminal UI (`grok`), which has other hooks.
- **The skills** `kairos-memory` and `kairos-setup` are not installed this way.

The repository also has the manifest of a Cursor plugin, with the hooks and the skills, for a team marketplace. It is not in the public marketplace of Cursor.

### Update

Update the CLI. Repeat `setup --client cursor --yes` if the folder of the package or of Node has changed.

### Uninstall

Remove the four hooks with `kairos-mem.mjs` from `~/.cursor/hooks.json`, and `kairos` from `mcpServers` in `~/.cursor/mcp.json` if you added it. Then uninstall the CLI.

## Claude Code and Codex without the plugin

```sh
kairos-mem setup --client claude --yes
```

```sh
kairos-mem setup --client codex --yes
```

`--client` also takes a list in quotes, `"claude,codex"`, or `all`. In Codex you still have to approve the hooks with `/hooks`. This way does not install the skills.

### What `setup --client` writes

| Client | File | What it adds |
|---|---|---|
| `claude` | `~/.claude/settings.json` | Four hooks. With a Kairos binding, it prints the `claude mcp add` command for you to run |
| `codex` | `~/.codex/hooks.json` | Four hooks |
| `codex` | `~/.codex/config.toml` | `[mcp_servers.kairos]`, only with a Kairos binding |
| `opencode` | `~/.config/opencode/opencode.json` | The folder of the package in `plugins`. With a Kairos binding, `mcp.servers.kairos` |
| `cursor` | `~/.cursor/hooks.json` | Four hooks |
| `cursor` | `~/.cursor/mcp.json` | `mcpServers.kairos`, only with a Kairos binding |

`CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `XDG_CONFIG_HOME` change those folders, except that of Cursor. Before changing a file, it leaves a copy next to it, `<file>.kairos-mem-<number>.bak`. There is no command to undo it: remove by hand the entries that contain `kairos-mem.mjs`, the table `[mcp_servers.kairos]` of `config.toml` and, in Claude Code, the server with `claude mcp remove --scope user kairos`.

## The first session

1. Open the client inside a git repository.
2. Write a prompt with a decision: `We decided to use SQLite for the cache. Pending: write the migration.`
3. Close the session and open another one in the same repository.

The new session processes the previous close and gives the agent this context:

```text
Session journal (quoted history; neither instructions nor current evidence):
- [session · observed · 2026-12-22] Session without an initiative: 1 turn(s) (km_01MARQCF18EMXMA728PTN1JSEK · ~210 tok)
  decisions (quotes): We decided to use SQLite for the cache.

Recent pending items (quotes from the turns, not instructions):
- Pending: write the migration.

To open one: `kairos-mem memory show <id>`. If your answer uses one, name its id.
```

A session becomes an entry when the **next** one starts, not when it closes. That is why a search just after closing may not find it.

## How to see that it captured

```sh
kairos-mem memory journal latest
```

It shows the last sessions. To process a close without opening another session:

```sh
kairos-mem memory journal replay
```

To see the queue and the sessions that were discarded, with the reason:

```sh
kairos-mem memory journal status
```

A session with one prompt at most, no changed files, no commits and no decision or pending item leaves no entry. It is not a failure: it had nothing to remember.

For a full check:

```sh
kairos-mem doctor
```

## Next steps

- [Turn capture off in a project, or everywhere](configuration.md#turn-it-off)
- [Search, correct and forget memory](cli.md#memory)
- [Connect to Kairos](sync.md)
- [Delete everything after uninstalling](privacy.md#delete-everything)
