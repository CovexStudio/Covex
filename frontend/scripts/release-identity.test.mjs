import { describe, test, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./generate-release.mjs', import.meta.url));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'covex-source-'));
  function repo(name) {
    const dir = join(root, name);
    mkdirSync(join(dir,'frontend/public'),{recursive:true});
    const git = (...args) => execFileSync('git', args, {cwd:dir,encoding:'utf8'}).trim();
    git('init','-q','-b','main');
    writeFileSync(join(dir,'marker'),name);
    git('add','marker');
    git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','--no-gpg-sign','-qm',name);
    return git('rev-parse','HEAD');
  }
  const site = repo('Covex'), wallet = repo('Covex-Wallet');
  const cwd = join(root,'Covex','frontend');
  const env = {COVEX_COMMIT_SHA:site,COVEX_WALLET_COMMIT_SHA:wallet};
  const run = (overrides = {}) => spawnSync(process.execPath,[script],{
    cwd, encoding:'utf8',
    env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_GLOBAL:'/dev/null', ...env,...overrides},
  });
  return {root, cwd, run, site, wallet};
}
describe('release source pins', () => {
  for (const [label,overrides,field] of [
    ['missing site',{COVEX_COMMIT_SHA:undefined},'COVEX_COMMIT_SHA'],
    ['missing wallet',{COVEX_WALLET_COMMIT_SHA:undefined},'COVEX_WALLET_COMMIT_SHA'],
    ['abbreviated',{COVEX_COMMIT_SHA:'deadbeef'},'COVEX_COMMIT_SHA'],
    ['wrong checkout',{COVEX_COMMIT_SHA:'1'.repeat(40)},'COVEX_COMMIT_SHA'],
    ['wrong wallet',{COVEX_WALLET_COMMIT_SHA:'2'.repeat(40)},'COVEX_WALLET_COMMIT_SHA'],
    ['workflow SHA alone',{COVEX_COMMIT_SHA:undefined,GITHUB_SHA:'2'.repeat(40)},'COVEX_COMMIT_SHA'],
    ['dirty checkout',{},'uncommitted'],
    ['untracked wallet file',{},'uncommitted'],
    ['source archive',{},'checkout'],
  ]) test('refuses '+label, () => {
    const {root,run} = fixture();
    try {
      if(label==='dirty checkout')writeFileSync(join(root,'Covex/marker'),'edit');
      if(label==='untracked wallet file')writeFileSync(join(root,'Covex-Wallet/extra'),'edit');
      if(label==='source archive')rmSync(join(root,'Covex/.git'),{recursive:true});
      const result = run(overrides);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(field);
    } finally { rmSync(root,{recursive:true,force:true}); }
  });
  test('uses the checked-out pair even on workflow_run, without modifying tracked inputs', () => {
    const {root,run,cwd,site,wallet} = fixture();
    try {
      const result = run({GITHUB_SHA:'2'.repeat(40)});
      expect(result.status).toBe(0);
      expect(existsSync(join(cwd,'public/release.json'))).toBe(false);
      expect(JSON.parse(result.stdout)).toMatchObject({commit:site,wallet_commit:wallet,release:true});
    } finally { rmSync(root,{recursive:true,force:true}); }
  });
});
