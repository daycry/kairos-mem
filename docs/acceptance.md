[Español](acceptance.es.md)

# Distribution acceptance test (T-80, CA-75 and CA-78)

It is manual and **needs the OK of the user**: it installs in clean profiles of the clients and uses a real Kairos instance. It is done before publishing 1.0.0 (F4).

## 1. `kairos-mem` alone, in Claude Code, Codex and OpenCode

For each client, in a clean profile and in a test git repository:

1. Install `kairos-mem`: in Claude Code and Codex from the `daycry/kairos-mem` marketplace (in Codex, approve the plugin hooks when it asks); in OpenCode, with the `.tgz` of the release and `kairos-mem setup --client opencode --yes`.
2. **Without an account (CA-78, local mode):** open a session, write a turn with a decision («Decidimos …») and close it. Open another session: the initial context quotes that decision. `kairos-mem memory search "<word>"` finds it.
3. `kairos-mem setup --url <url> --project <id> --yes` and `kairos-mem login`.
4. Open and close another session. Check that `kairos-mem memory status --json` ends up with `sync.pending: 0`, and that the entry appears only once in Kairos.
5. **From a second machine** with the same login: `kairos-mem memory search "<word>" --scope all` finds the uploaded entry.
6. `kairos-mem doctor --online` ends without warnings.

## 2. Cursor

It has not run in a real Cursor yet, and it needs an account of Cursor. In a test git repository:

1. `kairos-mem setup --client cursor --yes`. The **Hooks** tab of **Customize** shows the three hooks.
2. Write a prompt with a decision, close the conversation and open another one: the agent knows the decision. If it does not, `kairos-mem memory journal latest` tells whether what failed is the capture or the context.
3. On Windows, check that a decision with accents is stored well.
4. On macOS or Linux, with the hooks of kairos-mem in `~/.claude/settings.json` too (on Windows those hooks do not run in Cursor, so it would prove nothing): `kairos-mem memory journal latest` counts each prompt once.
5. With a Kairos that has the login for clients: `kairos` connects in the MCP servers of **Customize**.

## 3. Claude Code with custom-agents 5.0.0

1. Install custom-agents 5.0.0 from the `daycry` marketplace. The `kairos-mem` dependency is resolved; if `kairos-mem` was already installed from its own marketplace, it is reused.
2. Only `kairos-mem` captures: there are no new `.claude/session-prompts-*` logs from custom-agents, and `kairos-mem memory status` does not show the double capture warning.
3. The `/doctor` of custom-agents recognizes the provider (`contracts.memory: "1"`) and the registered enricher.

Write down the result of each step, with date, version and client, in the Kairos ledger (T-80).
