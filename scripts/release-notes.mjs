// The notes of a GitHub release: the section of that version in CHANGELOG.md and how to install it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function releaseNotes(version, changelog) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(line => line.trim() === `## ${version}`);
  if (start < 0) throw new Error(`CHANGELOG.md has no section «## ${version}»`);
  const next = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  const body = lines.slice(start + 1, next < 0 ? undefined : next).join('\n').trim();
  if (!body) throw new Error(`the section ${version} of CHANGELOG.md is empty`);
  const tag = `kairos-mem--v${version}`;
  return `${body}

## Install

- **Claude Code:** \`claude plugin marketplace add daycry/kairos-mem\` and \`claude plugin install kairos-mem@kairos-mem\`.
- **Codex:** \`codex plugin marketplace add daycry/kairos-mem\` and \`codex plugin add kairos-mem@kairos-mem\`. Approve its hooks when Codex asks you: until then it captures nothing.
- **OpenCode 2, Cursor, or the CLI without a plugin:** \`npm i -g https://github.com/daycry/kairos-mem/releases/download/${tag}/daycry-kairos-mem-${version}.tgz\`.

\`SHA256SUMS\` has the sha256 of the package.
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(releaseNotes(process.argv[2], readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')));
}
