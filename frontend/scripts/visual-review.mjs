// Each engine gets a clean Playwright process, one worker and its own
// artifact folder. Keep the failing results while checking other engines.
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
const target=resolve('test-results','visual-'+Date.now());
for (const engine of ['chromium','firefox','webkit']) {
  const cmd=spawnSync(process.execPath,['node_modules/@playwright/test/cli.js','test',
    '--project=visual','--reporter=list','--workers=1','--output='+resolve(target,engine)],{
    stdio:'inherit',env:{...process.env,COVEX_VISUAL_ENGINE:engine,COVEX_VISUAL_ROUTES:'1'},
  });
  if(cmd.signal || cmd.error)throw cmd.error || Error('Interrupted '+engine+' '+cmd.signal);
  if(cmd.status!==0)process.exitCode=1;
}
