[Español](README.es.md)

# Reference capture events (v1)

These are the exact events that `kairos-mem` sends to Kairos with `remember {event}`, generated from fixed entries by `scripts/golden-events.mjs`. Kairos vendors them with their commit and their sha256 to test its ingestion against what the client really sends (extraction plan, §2.3). This is the only dependency in the reverse direction between the two repositories.

| File | What it is |
|---|---|
| `session-summary.remember.json` | A materialized session: `event_type: summary`, `category: agent-session`, `structured` with `session-summary.v1` |
| `session-full.remember.json` | A session with every field that can go up. What is kept only in the computer, such as the language or the commits, is not in it |
| `session-changed.remember.json` | The same session after a local change: the same `item_id`, `version: 2` and a new `event_id` |
| `milestone.remember.json` | A custom-agents milestone saved with `memory save`: `category`, initiative tag and a CA-70 `fact` that quotes `content` literally |
| `forget.remember.json` | The forgetting of the session already uploaded: `event_type: delete`, the same `item_id`, the next version and without the text |

The identifiers are deterministic (`uuid('kairos:event:'+key)` and `uuid('kairos:item:'+key)`, like the 0.4 client). `npm test` checks that these files are up to date with the code.
