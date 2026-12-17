#!/usr/bin/env node
import { run } from '../lib/cli.mjs';

const { stdout, text, exit } = await run(process.argv.slice(2));
const output = text ?? (stdout === undefined ? '' : JSON.stringify(stdout) + '\n');
// No process.exit(): on Windows it can abort while fetch closes its sockets (libuv assertion).
process.exitCode = exit;
if (output) process.stdout.write(output);
