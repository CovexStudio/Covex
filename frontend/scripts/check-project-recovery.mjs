import {currentKit,recoveryReleases} from '../src/lib/recoveryReleases.js';
import {createServer} from 'vite';
import {chromium,firefox,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {enforcedCsp,reportOnlyCsp,variantForPath} from '../../deploy/security-headers.mjs';

const dir=process.env.COVEX_PROJECT_TOOL||'dist/tools';
const filename=resolve(dir,'project-recovery.html');
// ZIP contents are never served inline. Check hosted instructions and the
// legacy CSP against the historical web page, then run the selected kit offline.
const hostedPath=resolve('public/tools/project-recovery.html');
assert.equal(createHash('sha256').update(await fs.readFile(hostedPath)).digest('hex'),
  'f8bfec5513195e011c1138e96f1eb3b8be388ed79aa032896cf30129d4344bf8');
const digest=createHash('sha256').update(await fs.readFile(filename)).digest('hex');
const release=process.env.COVEX_KIT_VERSION || currentKit;
assert.ok(recoveryReleases.includes(release), 'Choose a published release');
const archived=await fs.readFile(resolve('tools/checksums/'+release+'.sha256'),'utf8');
if (digest === 'f8bfec5513195e011c1138e96f1eb3b8be388ed79aa032896cf30129d4344bf8') {
  assert.equal((await fs.readFile(resolve(dir,'project-recovery.sha256'),'utf8')).trim(),digest+'  project-recovery.html');
  assert.deepEqual(await fs.readFile(filename),await fs.readFile(hostedPath));
} else {
  assert.ok(archived.split('\n').includes(digest+'  project-recovery.html'));
}
console.log('Offline recovery digest',digest);
const report=process.env.COVEX_REPORTS;
if(report)await fs.mkdir(report,{recursive:true});
const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},optimizeDeps:{noDiscovery:true}});
try{
  const {example,simulationKeys,exportProject}=await server.ssrLoadModule('/src/lib/logicProject.js');
  const {buildProjectSpend,projectContext,assembleSpend}=await server.ssrLoadModule('/src/lib/logicSpend.js');
  const keys=simulationKeys(),project=example('vault','mainnet');
  project.actors.forEach(a=>{a.publicKey=keys.pub[a.id];});
  const {program}=projectContext(project,project.network);
  const coin={txid:'ab'.repeat(32),index:1,scriptHex:program.lock,amountSompi:'100000000'};
  const plan=buildProjectSpend({project,network:project.network,branch:0,coin,recipient:keys.pub.d});
  for(const name of (process.env.ENGINES||'chromium').split(' ')){
    const browser=await ({chromium,firefox,webkit}[name]).launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    try{
      // Reproduce the response policy locally. A valid file digest cannot tell
      // us whether the server lets the hosted download instructions run.
      const hosted=await browser.newPage({serviceWorkers:'block'});
      const url='https://covex.invalid/tools/project-recovery.html';
      const variant=variantForPath(new URL(url).pathname);
      assert.equal(variant,'tools');
      await hosted.route('**/*',route=>route.request().url()===url
        ?route.fulfill({path:hostedPath,contentType:'text/html',headers:{
          'Content-Security-Policy':enforcedCsp(variant),
          'Content-Security-Policy-Report-Only':reportOnlyCsp(variant),
        }}):route.abort());
      await hosted.addInitScript(()=>{
        window.policyEvents=[];
        document.addEventListener('securitypolicyviolation',e=>window.policyEvents.push([e.effectiveDirective,e.disposition,e.blockedURI]));
      });
      await hosted.goto(url);
      assert.match(await hosted.textContent('#status'),/Save this HTML file and verify its checksum/);
      assert.ok(await hosted.locator('#file').isHidden());
      // Firefox can ask for its own default icon. The offline document's
      // default-src 'none' must continue to prevent that network request.
      for (const event of await hosted.evaluate(()=>window.policyEvents)) {
        assert.deepEqual(event,['img-src','enforce',new URL('/favicon.ico',url).href]);
      }
      await hosted.close();
      console.log(name,'hosted instructions visible, local file input unavailable');
      const page=await browser.newPage({viewport:{width:375,height:815},offline:name!=='webkit',serviceWorkers:'block'});
      page.setDefaultTimeout(6000);
      await page.route(/^(https?|wss?):/,r=>r.abort());
      const failures=[];
      page.on('pageerror',e=>failures.push(e.message));
      page.on('console',m=>{if(m.type()==='error')failures.push(m.text().slice(0,200));});
      page.on('request',req=>{if(!req.url().startsWith('file:')&&!req.url().startsWith('blob:'))failures.push('unexpected network request');});
      await page.goto(pathToFileURL(filename).href);
      assert.deepEqual(failures,[]);
      const load=async(text)=>page.setInputFiles('#file',{name:'project.json',mimeType:'application/json',buffer:Buffer.from(text)});
      await load(exportProject(project).replace('Alice','Eve'));
      await page.getByText('The project or its script has changed.',{exact:false}).waitFor();
      await load(exportProject(project));
      await page.fill('#txid',coin.txid);
      await page.fill('#index',String(coin.index));
      await page.fill('#amount',coin.amountSompi);
      await page.fill('#recipient',plan.recipient);
      // Retained readers predate the observed-input requirement. Do not
      // let a missing evidence field silently downgrade a new reader.
      const guarded = digest !== 'f8bfec5513195e011c1138e96f1eb3b8be388ed79aa032896cf30129d4344bf8' && release >= '20261227';
      const evidence = async amountSompi => {
        if (!guarded) return;
        const proof = {network:'mainnet',coins:[{...coin,amountSompi,unspent:true,blockDaaScore:'100',
          version:0,covenantId:null,isCoinbase:false}],observation:{schema:'covex.unspent.v1',
          tipHash:'ab'.repeat(32),tipDaaScore:'110',synced:true,observedAtMs:Date.now()}};
        await page.setInputFiles('#evidence',{name:'coins.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(proof))});
      };
      await evidence(coin.amountSompi);
      await page.fill('#lock','00');
      await page.click('#prepare');
      await page.waitForFunction(()=>document.getElementById('status').textContent.includes('previous output'));
      assert.match(await page.textContent('#status'),/previous output/);
      await page.fill('#lock',coin.scriptHex);
      await page.click('#prepare');
      await page.locator('#review').waitFor();
      assert.ok((await page.textContent('#details')).includes(plan.digest));
      const download=async selector=>{
        const pending=page.waitForEvent('download');await page.click(selector);
        return JSON.parse(await fs.readFile(await (await pending).path(),'utf8'));
      };
      assert.deepEqual(await download('#unsigned'),plan.tx);
      const signatures={a:keys.sign('a',plan.digest),c:keys.sign('c',plan.digest)};
      const fill=(id,value)=>page.fill('#signers input[data-key='+id+']',value);
      await fill('a',signatures.c);await page.click('#finish');
      assert.match(await page.textContent('#status'),/Invalid signature/);
      await fill('a',signatures.a);await page.click('#finish');
      assert.match(await page.textContent('#status'),/approvals/);
      await fill('c',signatures.c);
      assert.deepEqual(await download('#finish'),assembleSpend(plan,signatures).transaction);
      await page.fill('#amount','90000000');
      assert.ok(await page.locator('#review').isHidden());
      if (guarded) {
        await page.click('#prepare');
        await page.waitForFunction(()=>document.getElementById('status').textContent.includes('differs'));
        assert.ok(await page.locator('#review').isHidden());
        await evidence('90000000');
      }
      await page.click('#prepare');
      assert.equal(await page.locator('#signers input').first().inputValue(),'');
      await page.click('#reset');
      assert.ok(await page.locator('#context').isHidden());
      assert.equal(await page.inputValue('#txid'),'');
      for(const width of [320,375,390,430,768,1024,1440,1920]){
        await page.setViewportSize({width,height:840});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        // WebKit's screenshot helper injects a temporary stylesheet blocked by this file's CSP. Keep the policy intact.
        if(report&&name!=='webkit'&&[375,1440].includes(width))await page.screenshot({caret:'initial',path:resolve(report,name+'-offline-'+width+'.png')});
      }
      assert.deepEqual(failures,[]);
      console.log(name,'offline review, tamper rejection, verified threshold export, reset and eight widths passed');
    }finally{await browser.close();}
  }
}finally{await server.close();}
