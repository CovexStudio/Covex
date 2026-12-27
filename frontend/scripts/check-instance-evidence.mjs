// Read-only software fixtures. Compile a public example with the pinned
// binary. Playwright supplies every index/API response, including failures.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import { p2shOf } from '../src/lib/covenantSpec/instanceProof.js';
import { extractSpec, summarize } from '../src/lib/covenantSpec/extract.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const pin = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';
const binary = process.env.COVEX_SILVERC || process.env.SILVERC_PATH;
if (!binary || sha(readFileSync(binary)) !== pin) throw Error('Set COVEX_SILVERC to the pinned silverc executable.');
const source = 'pragma silverscript ^0.1.0;\ncontract EventRule(int threshold) {\n    entry claim(int total) {\n        require(total >= threshold);\n    }\n}\n';
const args = [{kind:'int',data:10,value:10}];
const scratch = mkdtempSync(join(tmpdir(),'covex-source-'));
let server;
try {
  const local = (file) => join(scratch,file);
  writeFileSync(local('public.sil'),source);
  writeFileSync(local('ctor.json'),JSON.stringify(args));
  execFileSync(binary,[local('public.sil'),'--ctor',local('ctor.json'),'-o',local('out.json')], {timeout:8000});
  const abi=JSON.parse(readFileSync(local('out.json'),'utf8'));
  const script=Buffer.from(abi.contracts.EventRule.compiled.bytecode).toString('hex');
  const lock=p2shOf(script), id=sha('example transaction'), hash=sha(source);
  const fields=extractSpec(source);
  const registry={ schema:'covex-covenant-spec-kind/1', kind:'example', title:'Example event',
    silverc_sha256:pin, linked:[], versions:[{
      contract:'EventRule', file:'public.sil', source_url:'/covenant-src/v/'+hash+'.sil', source_sha256:hash,
      bytes:Buffer.byteLength(source), legacy:true, per_instance:true, verified:false, create_closed:true,
      spec:fields, summary:summarize(fields), checks:[], state_len:0, prefix_hex:'', suffix_hex:script,
    }] };
  const compiled={success:true,compiler:'silverscript',compiler_release:'pinned',compiler_sha256:pin,
    contract_name:'EventRule',abi,script_hex:script,p2sh_script_hex:lock};
  const row={kind:'example',template_hash:lock.slice(4,-2), genesis_tx_id:id,genesis_outpoint_index:2, covenant_id:sha('fixture'),
    redeem_hex:script, current_coin:{tx_id:id,index:2,unspent:null,value_sompi:'100000009'},ctor_values:{threshold:10}};
  const listingId=sha('fixture listing'),listingCid=sha('fixture listing covenant');
  const bootstrap = "import React from 'react';import{createRoot}from'react-dom/client';import Sheet from '/src/components/details/DetailsSheet.jsx';import Evidence from '/src/components/details/CovenantDetails.jsx';"
    + "createRoot(document.getElementById('root')).render(React.createElement(Sheet,{title:'Details'},React.createElement(Evidence,{row:{..."+JSON.stringify(row)+",...(new URLSearchParams(location.search).has('house')?{listing_id_hex:'"+listingId+"'}:{})},kind:'example'})));";
  const entry='/__covex_evidence.js';
  server=await createServer({cacheDir:local('vite'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',plugins:[
    {name:'evidence-fixture',resolveId(id){if(id===entry)return resolve('.'+entry);},
      load(id){if(id===resolve('.'+entry))return bootstrap;}},
  ]});
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  const report=process.env.REPORT_DIR;
  if(report)mkdirSync(report,{recursive:true});
  for(const name of (process.env.BROWSERS||'chromium,firefox,webkit').split(',')){
    const browser=await ({chromium,firefox,webkit})[name].launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    try{
      const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block',reducedMotion:'reduce'});
      const errors=[];let calls=0,compiles=0;let mode='match';
      page.on('pageerror',err=>errors.push(err.message));
      page.setDefaultTimeout(10500);
      await page.routeWebSocket('**/*',ws=>ws.close());
      await page.route('**/*',async r=>{
        const req=r.request(),url=new URL(req.url()),path=url.pathname;
        if(req.isNavigationRequest())return r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="'+entry+'"></script>'});
        if(mode.startsWith('house-')){
          if(path.endsWith('/events/listings'))return r.fulfill({json:{listings:[{
            kind:'example', house:true, legacy:mode==='house-legacy', fee_bps:100,
            owner_pk_hex:sha('fixture owner'), listing_id_hex:listingId, listing_cid_hex:listingCid,
          }]}});
          if(url.origin===origin&&['/covenant-spec/_listing.json','/covenant-spec/_listing_example.json'].includes(path)){
            const v9=path.endsWith('_example.json');
            const build={...registry.versions[0],file:v9?'house-v9.sil':'house-v8.sil',
              legacy:undefined,verified:true,compiled_template_hash:hash,pin_redeem_hex:script,
              checks:[{ok:true,want:hash,got:hash},
                {ok:true,check:'recompiled script equals the registry script byte for byte',got:script.length/2+' bytes'}]};
            if(v9&&mode==='house-bare')build.checks=[];
            if(v9&&mode==='house-contradiction')build.pin_template_hash=sha('different build');
            return r.fulfill({json:{...registry,kind:v9?'_listing_example':'_listing',versions:[build],
              silverc_sha256:v9&&mode==='house-compiler'?sha('wrong compiler'):pin,
              ...(v9?{enforced:mode==='house-flag'?'true':true,
                listing_id_hex:mode==='house-id'?sha('different house'):listingId,
                listing_cid_hex:mode==='house-cid'?sha('different covenant'):listingCid}:{})}});
          }
        }
        if(url.origin===origin&&path==='/covenant-spec/example.json'){
          if(mode==='missing')return r.fulfill({status:404,json:{}});
          const changes={
            bare:{verified:true},
            partial:{compiled_template_hash:hash},
            failed:{checks:[{ok:false}]},
            conflict:{verified:true,pin_template_hash:hash,compiled_template_hash:sha('different build')},
            'wrong-size':{bytes:Buffer.byteLength(source)+1},
          };
          return r.fulfill({json:{...registry,versions:[{...registry.versions[0],...changes[mode]}]}});
        }
        if(url.origin===origin&&path==='/covenant-src/v/'+hash+'.sil')return r.fulfill({body:mode==='tampered'?source+' ':source,contentType:'text/plain'});
        if(path==='/transactions/'+id){
          calls++;
          const output = (index,key)=>({index,amount:mode==='wrong-value'?100000010:100000009,script_public_key:key});
          return r.fulfill({json:{transaction_id:id,is_accepted:mode!=='unconfirmed',inputs:[],
            outputs:[output(0,lock),output(2,mode==='wrong'?'51':lock)]}});
        }
        if(path.endsWith('/compile')){
          compiles++;
          const data=req.postDataJSON();
          if(data.source!==source||data.constructor_args?.[0]?.value!==10)return r.fulfill({json:{success:false}});
          if(mode==='invalid-success')return r.fulfill({json:{...compiled,success:'true'}});
          return r.fulfill({json:mode==='compiler'?{...compiled,compiler_sha256:null}:compiled});
        }
        if(url.origin!==origin||path.startsWith('/api/'))return r.fulfill({status:404,json:{}});
        return r.continue();
      });
      const open=async()=>{
        await page.goto(origin+'/?details');
        await page.getByRole('tab',{name:'Verification',exact:true}).click();
        await page.locator('.cd-badges').filter({hasNotText:'Checking the chain'}).waitFor();
        assert.deepEqual(errors,[]);
      };
      await open();
      assert.equal(calls,1);
      const panel=page.getByRole('tabpanel');
      assert.match(await panel.innerText(),/Matched for this instance/);
      assert.match(await panel.innerText(),/Registry build\s+Not verified/);
      assert.match(await panel.innerText(),/Creator signature\s+Not recorded here/);
      assert.match(await panel.innerText(),/Spend simulation\s+Not run/);
      assert.match(await page.locator('.cd-proof').innerText(),/registry reference build is unverified/);
      assert.doesNotMatch(await page.locator('.cd-wrap').innerText(),/unspent on the node/);
      for(const width of [320,360,375,390,393,412,430,768,1024,1280,1440,1920]){
        await page.setViewportSize({width,height:width<600?812:920});
        const overflow=await page.locator('.cxd-body').evaluate(el=>el.scrollWidth-el.clientWidth);
        assert.ok(overflow<=1,name+' '+width+'px panel overflow '+overflow);
        if(report&&[320,390,1440].includes(width))await page.screenshot({path:join(report,name+'-'+width+'.png')});
      }
      await page.getByRole('tab',{name:'Covenant source'}).click();
      await panel.getByText('EventRule',{exact:false}).first().waitFor();
      for(mode of ['bare','partial','failed','conflict','wrong-size','invalid-success','wrong-value']){
        const before=compiles;
        await open();
        assert.doesNotMatch(await panel.innerText(),/Matched for this instance/);
        assert.match(await panel.innerText(),/Registry build\s+Not verified/);
        assert.match(await panel.innerText(),/Creator signature\s+Not recorded here/);
        assert.match(await page.locator('.cd-badges').innerText(),/Source not matched yet/);
        if(mode==='conflict')assert.match(await page.locator('.cd-wrap').innerText(),/Archived build mismatch/);
        if(!['invalid-success','wrong-value'].includes(mode))assert.equal(compiles,before,mode);
      }
      for(mode of ['wrong','compiler','unconfirmed']){
        await open();
        assert.doesNotMatch(await panel.innerText(),/Matched for this instance/);
        assert.match(await page.locator('.cd-badges').innerText(),/Source not matched yet/);
      }
      mode='match';
      await panel.getByRole('button',{name:'Retry verification'}).click();
      await panel.getByText('Matched for this instance').waitFor();
      mode='tampered';
      await open();
      assert.doesNotMatch(await panel.innerText(),/Matched for this instance/);
      await page.getByRole('tab',{name:'Covenant source'}).click();
      await panel.getByText('Published source differs',{exact:false}).waitFor();
      assert.equal(await panel.locator('[download]').count(),0);
      mode='match';
      await panel.getByRole('button',{name:'Retry'}).click();
      await panel.getByText('EventRule',{exact:false}).first().waitFor();
      mode='missing';
      await open();
      assert.doesNotMatch(await panel.innerText(),/Matched for this instance/);
      await page.getByRole('button',{name:'Retry source lookup'}).waitFor();
      mode='match';
      await page.getByRole('button',{name:'Retry source lookup'}).click();
      await page.locator('.cd-badges').getByText('Source matches output').waitFor();
      for(mode of ['house-exact','house-bare','house-contradiction','house-compiler','house-id','house-cid','house-flag','house-legacy']){
        await page.goto(origin+'/?details&house');
        const event=page.locator('#cd-event');
        await event.getByText(mode==='house-legacy'?'house-v8.sil':'house-v9.sil',{exact:true}).waitFor();
        const text=await event.innerText();
        const verified=['house-exact','house-flag','house-legacy'].includes(mode);
        assert.equal(text.includes('Verified source'),verified,mode+' verification');
        assert.equal(text.includes('Source not verified'),!verified,mode+' warning');
        assert.equal(text.includes('fee enforced by'),mode==='house-exact',mode+' fee enforcement');
      }
      assert.deepEqual(errors,[]);
      console.log(name,'passed exact output, separate registry and signature status, archive contradictions, malformed compiler verdict, wrong amount, compiler mismatch, missing acceptance, absent registry, modified bytes, retries, 12 widths and 8 house verification/fee cases');
    }finally{await browser.close();}
  }
}finally{
  await server?.close();
  rmSync(scratch,{recursive:true,force:true});
}
