// Preparation only: never calls npm publish or modifies native clients.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { PACKAGE_ROOT } from '../lib/install.mjs';
import { verifyArtifact } from './artifact-report.mjs';
import { packageManager } from './package-manager.mjs';
const parent=fs.realpathSync(os.tmpdir()),directory=fs.mkdtempSync(path.join(parent,'kairos-release-check-'));
function run(command,args,timeout=360000) {
  const result=spawnSync(command,args,{cwd:PACKAGE_ROOT,encoding:'utf8',timeout,env:{...process.env,npm_config_cache:path.join(directory,'cache'),npm_config_ignore_scripts:'true'}});
  if (result.error || result.status !== 0) {
    const reason = result.error?.code || result.signal || 'exit ' + result.status;
    const failed = result.stdout?.split(/\r?\n/).filter(line => /^not ok |^✖ /.test(line)).slice(0, 5);
    throw Error(['release_gate_failed', path.basename(command), args[0], reason, ...(failed || [])].join(': '));
  }
  return result.stdout;
}
try {
  // The in-process suite is serial. Give it the same order of time as the CI job.
  run(process.execPath,['tests/run.mjs'],900000);
  run(process.execPath,['tests/npx-smoke.mjs']);
  const npm=packageManager('npm',['pack','--ignore-scripts','--offline','--json','--pack-destination',directory]);
  const result=JSON.parse(run(npm.command,npm.args));
  const report=verifyArtifact(path.join(directory,result[0].filename));
  console.log(JSON.stringify({...report,tests:'passed',fresh_cache_offline_npx:'passed',publication:'not-attempted'},null,2));
} finally {
  const target=fs.realpathSync(directory);if(path.dirname(target)!==parent||!path.basename(target).startsWith('kairos-release-check-')) throw Error('unsafe_fixture_cleanup');
  fs.rmSync(target,{recursive:true});
}
