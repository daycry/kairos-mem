#!/usr/bin/env node
// Hooks load their own small module: SessionEnd has well under a second, cold start included.
const args = process.argv.slice(2);
if (args[0] === 'hook') {
  const { runHook } = await import('../lib/hook.mjs');
  process.exitCode = await runHook(args.slice(1), { env: process.env, stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
} else {
  const { run } = await import('../lib/cli.mjs');
  const { stdout, text, exit } = await run(args);
  const output = text ?? (stdout === undefined ? '' : JSON.stringify(stdout) + '\n');
  // No process.exit(): on Windows it can abort while fetch closes its sockets (libuv assertion).
  process.exitCode = exit;
  if (output) process.stdout.write(output);
}
