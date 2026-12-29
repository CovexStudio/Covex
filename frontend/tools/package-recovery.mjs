// Only offline data files go into the ZIP. A newer wallet library must never
// replace the hosted recovery page or invalidate an earlier SHA-256 reference.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { currentKit, recoveryArchive as name } from '../src/lib/recoveryReleases.js';
import { writeZip } from '../src/pages/studio-ide/ideZip.js';
import { buildPage } from './partial-recovery/build.mjs';

const frontend = resolve(import.meta.dirname, '..');
const dir = resolve(process.argv[2] || 'dist/tools');
const scratch = await mkdtemp(resolve(tmpdir(), 'covex-public-recovery-'));
const digest = data => createHash('sha256').update(data).digest('hex');
try {
  const historical = await readFile(resolve(frontend, 'public/tools/project-recovery.html'));
  const historicalSum = await readFile(resolve(frontend, 'public/tools/project-recovery.sha256'), 'utf8');
  if (digest(historical) !== 'f8bfec5513195e011c1138e96f1eb3b8be388ed79aa032896cf30129d4344bf8' ||
      historicalSum !== digest(historical)+'  project-recovery.html\n') throw Error('Historical recovery differs.');
  execFileSync(process.execPath, ['tools/project-recovery/build.mjs', scratch], { cwd:frontend });
  const files = {
    'README.txt':(await readFile(resolve(import.meta.dirname, 'offline-guide.txt'),'utf8')).replace(/\r\n/g, '\n'),
    'project-recovery.html':await readFile(resolve(scratch, 'project-recovery.html')),
    'partial-recovery.html':await buildPage(),
  };
  if (Object.values(files).some(data => data.length === 0)) throw Error('Incomplete recovery kit.');
  const checks = Object.entries(files).map(([file,data])=>digest(data)+'  '+file+'\n').join('');
  // writeZip encodes local DOS calendar fields. Fixed, local midnight makes
  // the exact bytes independent of wall clock and the builder's UTC offset.
  const date = new Date(Number(currentKit.slice(0, 4)), Number(currentKit.slice(4, 6))-1, Number(currentKit.slice(6, 8)));
  const bytes = writeZip({...files, 'SHA256SUMS':checks}, date);
  const manifest = digest(bytes)+'  '+name+'\n'+checks;
  const pinned = await readFile(resolve(import.meta.dirname,'checksums/'+currentKit+'.sha256'),'utf8');
  if (pinned !== manifest) throw Error('Recovery build differs from the release references. Preserve the old kit. Inspect the new candidate separately.\n'+manifest);
  await mkdir(dir,{recursive:true});
  await writeFile(resolve(dir,name),bytes);
  await writeFile(resolve(dir,name+'.sha256'),manifest.split('\n')[0]+'\n');
  console.log(manifest.trim());
} finally {
  await rm(scratch,{recursive:true,force:true});
}
