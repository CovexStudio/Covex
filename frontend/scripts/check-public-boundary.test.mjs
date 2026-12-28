import { test } from 'vitest';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectSite, publicModules } from './check-public-boundary.mjs';

test('rejects a lazy offline adapter even when its output chunk is anonymous',()=>{
  const bundle=id=>({a:{type:'chunk',fileName:'a.js',modules:{[id]:{}}}});
  const check=id=>publicModules().generateBundle.call({error(message){throw Error(message);}},null,bundle(id));
  check('/src/pages/Treasury.jsx');
  for(const path of ['/src/lib/vprogVerification.js','/pages/TreasuryRehearsal.jsx','C:\\src\\lib\\treasuryExit.py?raw','/research/main.jsx','/src/pages/studio-ide/vprog.css']) {
    assert.throws(()=>check(path),/Offline-only module/);
  }
});

test('rejects public metadata, old worker entries and copied tools while preserving the read-only exception',t=>{
  const dir=mkdtempSync(join(tmpdir(),'covex-boundary-'));
  t.onTestFinished(()=>rmSync(dir,{recursive:true}));
  mkdirSync(join(dir,'assets'));
  assert.throws(()=>inspectSite(dir),/missing Roadmap/);
  const put=(name,body)=>writeFileSync(join(dir,name),body);
  const article='bigger-picture How verifiable programs could help A verifiable program, or vProg, could keep a shared record of requests and reservations. A proof alone cannot settle a payment on mainnet. Each would need support in the network, compiler, simulator and wallet.';
  put('assets/Roadmap-abc.js',article);
  put('assets/StudioLanding-123.js','q.has("vprog");q.delete("vprog")');
  put('index.html','csvProgress Placement payments /treasury');
  assert.equal(inspectSite(dir).checked,3);
  for(const [name,body] of [['index.html','<meta content="vProgs">'],['sw.js','/studio?vprog=blank'],
    ['sw.js','/assets/VprogWorkspace-CZgvqlg2.js'],['assets/VprogWorkspace-CNqP-GU4-tv.css','.vp-work{background:#eee}'],
    ['assets/Roadmap-abc.js',article+' Launch vProgs today'],['assets/Roadmap-abc.js',article+' /studio?tab=editor&vprog=treasury'],
    ['assets/Roadmap-abc.js',article+' vProg'],['assets/Roadmap-abc.js',article+' '+article],
    ['assets/Roadmap-abc.js',article+' How verifiable programs could help'],
    ['assets/Roadmap-abc.js',article.replace('A proof alone cannot settle a payment on mainnet.', '')],
    ['assets/Roadmap-abc.js',article.replace('bigger-picture','home')],
    ['assets/Roadmap-abc.js',article.replace('compiler, simulator and wallet','wallet')],
    ['assets/Roadmap-abc.js',article.replace('How verifiable programs could help', 'Verifiable programs are ready')],
    ['assets/z.js','covex.vprog.project.v1'],['sitemap.xml','/recover?rehearsal=treasury'],
    ['assets/Roadmap-abc.js','Try the vProg example'],['assets/StudioLanding-123.js','Start a local vProg']]) {
    const file=join(dir,name);
    const original=existsSync(file)?readFileSync(file):"";
    put(name,body);
    assert.throws(()=>inspectSite(dir),e=>e.message.includes(name));
    if(original==='') rmSync(file); else put(name,original);
  }
});
