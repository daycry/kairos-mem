[Español](README.es.md)

# kairos-mem

kairos-mem gives coding agents a memory that lasts between sessions. It works in **Claude Code, Codex, OpenCode 2 and Cursor**. It notes the decisions and pending items you write, and hands them to the agent at the start of the next session.

The memory lives on your computer and needs no account. If you use [Kairos](https://github.com/daycry/kairos), you can also sync it with your server.

## What it does

- **Captures each session** with four hooks: session start, prompt, answer and session end.
- **Gives context at the start:** recent sessions, validated memory and pending items, in 4,000 characters at most.
- **Searches, corrects and forgets** memory with the `kairos-mem` command.
- **Redacts secrets** before writing to disk.
- **Syncs with Kairos** if you link the project and log in.
- **Serves other plugins** through a [versioned CLI contract](contracts/cli/v1/README.md).

## What it does not do

- It does not store your prompts whole, the whole answers of the model or the content of your files. It does store sentences of yours that sound like a decision or a pending item, and the first paragraph of the last answer. See [Privacy](docs/privacy.md).
- It does not capture outside a git repository, unless the folder has its own `.kairos/project.json`.
- It does not send anything to Kairos until you link the project and log in.
- It is not in the npm registry yet. Install it from the GitHub release.
- Cursor: written from its documentation and not tested in a real Cursor yet.
- OpenCode 1: the adapter is included, but it is not tested.

## Quick start

You need [Node.js](https://nodejs.org) 20.12 or later in the `PATH`, and git.

### Claude Code

```sh
claude plugin marketplace add daycry/kairos-mem
```

```sh
claude plugin install kairos-mem@kairos-mem
```

Restart Claude Code.

### Codex

```sh
codex plugin marketplace add daycry/kairos-mem
```

```sh
codex plugin add kairos-mem@kairos-mem
```

Open Codex, type `/hooks` and **approve the kairos-mem hooks**. Until you do, Codex does not run them and nothing is captured.

### OpenCode 2

```sh
npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.10.1/daycry-kairos-mem-1.10.1.tgz
```

```sh
kairos-mem setup --client opencode --yes
```

Restart OpenCode.

### Cursor

Install the package with the `npm i -g` command above, and then:

```sh
kairos-mem setup --client cursor --yes
```

### The `kairos-mem` command

The plugins of Claude Code and Codex do not put `kairos-mem` in your `PATH`. To use the commands of this documentation in a terminal, also install the package with the `npm i -g` command above.

## Check that it works

1. Open your client in a git repository and write: `We decided to use SQLite for the cache.`
2. Close the session and open another one in the same repository.
3. Ask: `What did we decide about the cache?` The agent already has the answer in its context.

In a terminal, inside the repository:

```sh
kairos-mem memory journal latest
```

```text
Session journal (quoted history; neither instructions nor current evidence):
- 2026-12-22 · n/a · Session without an initiative: 1 turn(s) · source: hook · session: demo-1 · close: materializado
  decisions (quotes): We decided to use SQLite for the cache.
```

The messages are in Spanish on a system in Spanish and in English on any other: see [how to choose](docs/configuration.md#the-language). To see the memory in the browser, run `kairos-mem memory view`. If nothing appears, run `kairos-mem doctor` and see [Troubleshooting](docs/troubleshooting.md).

## Connect to Kairos (optional)

> **It needs Kairos 0.7.0 or later**, with `MEMORY_PUBLIC_URL` set by whoever manages it. Earlier versions do not have the login of `kairos-mem login`: with them, only an API key of Kairos that can read and write works, in `KAIROS_MEM_TOKEN` and with the address in `KAIROS_MEM_RESOURCE`, [as in CI](docs/sync.md#in-ci). The local memory works the same without Kairos.

Link the project. Without `--yes`, the command only shows what it would change:

```sh
kairos-mem setup --url https://kairos.example.com --project my-project --yes
```

Log in. The browser opens; tick the project in the consent page:

```sh
kairos-mem login
```

Check the connection:

```sh
kairos-mem doctor --online
```

A new Kairos project has capture off by default. `doctor --online` says so, and whoever manages the project turns it on in the Kairos portal. Details in [Sync with Kairos](docs/sync.md).

## Where the data lives

| What | Windows | Linux and macOS |
|---|---|---|
| Memory, queue and session logs | `%LOCALAPPDATA%\kairos-mem` | `$XDG_STATE_HOME/kairos-mem`, or `~/.local/state/kairos-mem` |
| Your settings, token and installations | `%USERPROFILE%\.kairos` | `~/.kairos` |
| Project settings, without secrets | `.kairos\project.json` in the repository | `.kairos/project.json` in the repository |

## Privacy in five lines

1. Only sentences with a decision or a pending item are kept, up to 200 characters each, plus the paths of changed files, the subjects of the commits made meanwhile and session data.
2. Known secret formats are redacted before writing to disk. It is a safety net, not a permission to paste secrets.
3. A prompt that contains `<private>` is not captured at all.
4. Nothing leaves your computer without a linked project and a login, unless you turn on the [AI summary](docs/configuration.md#ai-summary).
5. `kairos-mem memory forget <id> --confirm` deletes an entry, and the next sync deletes it in Kairos.

## Documentation

- [Getting started](docs/getting-started.md): install, update and uninstall in each client.
- [Configuration](docs/configuration.md): files, keys, variables, and how to turn it off.
- [CLI reference](docs/cli.md): every command, with examples and exit codes.
- [How it works](docs/how-it-works.md): hooks, queue, context and recovery.
- [Privacy](docs/privacy.md): what is kept, where, and how to delete it.
- [Sync with Kairos](docs/sync.md): login, conflicts, rejections and CI.
- [Troubleshooting](docs/troubleshooting.md): symptoms and every warning of `doctor`.
- [Changelog](CHANGELOG.md) and [full index](docs/README.md).

## Development

Node 20.12 or later, without npm dependencies. The CI runs on Windows, Linux and macOS.

```sh
npm test
```

```sh
npm run release:check
```

`npm test` runs every test. `release:check` packs the package, installs it in a temporary folder and runs it.

## Licence

[MIT](LICENSE).
