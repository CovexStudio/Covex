// Isolated Explore lifecycle checks. All events, amounts and scores are fixtures.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { preview } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import { bytesToHex, encodeState } from '../src/lib/platform/codec.js';

const folder=process.env.COVEX_REPORTS;
if (folder) await mkdir(folder,{recursive:true});
const server=await preview({build:{outDir:resolve(process.env.FRONTEND_DIST || 'dist')},
  preview:{host:'127.0.0.1',port:0,open:false}});
const origin='http://127.0.0.1:'+server.httpServer.address().port;
const fields=['receipt_template','phase','total_h','total_b','n_h','n_b','claimed','prop_side','prop_ts']
  .map((name,i)=>({name,type:i?{kind:'int'}:{kind:'bytes',len:32}}));
const names=['January round','Spring round','North round','Summer round','Lake round','Sunrise round'];
const projects=names.map((name,i)=>{
  const id=String(i+1).repeat(64),ctor_args=Array(20).fill(null);
  const close=i===1||i===3?950:900;
  ctor_args[2]={kind:'int',value:close,data:close};
  return {id,created_at:1700000000+i,owner_address:'kaspa:owner-'+i,
    record:{name,summary:'Isolated test event',roots:[{contract:'PriceEvent',covenant_id:id}],
      contracts:[{name:'PriceEvent',ctor_args}]},
    compiled:{PriceEvent:{source_sha256:'95417563d93413f88903bd0720282be4161e4d3735e89847513d301fde346225',
      state_len:105,state_fields:fields}}};
});
function bundle(openOnly=false,uncertain=false) {
  const instances=Object.fromEntries(projects.map(({id},i)=>{
    const state_hex=bytesToHex(encodeState(fields,{phase:openOnly?0:[0,0,1,0,3,4][i],receipt_template:'00'.repeat(32)}));
    return [id,{ok:true,project:id,instances:[{project_id:id,contract:'PriceEvent',covenant_id:id,state_hex,
      txid:id,index:0,value:String((i+1)*1e8),unspent:true}],
      children:{complete:true,checked_at:Math.floor(Date.now()/1000),coins:[],count:0,sompi:'0'}}];
  }));
  if(uncertain)instances[projects[0].id].instances[0].state_hex='00';
  return {ok:true,projects,instances,removed:{success:true,removed:[]}};
}
try {
  for (const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')) {
    const browser=await {chromium,firefox,webkit}[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    try {
      for (const width of (process.env.WIDTHS||'320 390 768 844 1440').split(' ').map(Number)) {
        const page=await browser.newPage({viewport:{width,height:width===844?390:860},serviceWorkers:'block',reducedMotion:'reduce'});
        const errors=[];
        page.on('pageerror',e=>errors.push(e.name));
        await page.addInitScript(()=>{
          if (window===window.top && 'serviceWorker' in navigator) navigator.serviceWorker.register=async()=>({});
        });
        await page.routeWebSocket('**/*',ws=>ws.close());
        let tip=900, openOnly=false, uncertain=false, missingTotal=width===320;
        const listError=page.getByText('Could not load covenants. Please try again.',{exact:true});
        await page.route('**/*',r=>{
          const u=new URL(r.request().url());
          if (!['GET','HEAD','OPTIONS'].includes(r.request().method())) return r.abort();
          if (u.pathname==='/api/covenants') return r.fulfill({json:{
            network:'mainnet',covenants:[],offset:0,...(missingTotal?{}:{total:0}),
          }});
          if (u.pathname==='/api/explore/bundle') return r.fulfill({json:bundle(openOnly,uncertain)});
          if (u.pathname==='/api/status') return r.fulfill({json:{network:'mainnet',node_connected:true,
            node_sync:{mainnet:{connected:true,stalled:false,last_ok_age_secs:0,tip_daa:tip}}}});
          if (u.pathname==='/api/paid-status') {
            const paid=u.searchParams.get('address')===projects[0].owner_address;
            return r.fulfill({json:paid?{status:'active',highest_tier:'PRO',expires_at:Math.floor(Date.now()/1000)+3600}:{status:'free'}});
          }
          if (u.pathname.startsWith('/api/')) return r.fulfill({json:{ok:true,covenants:[],ids:[],events:[],projects:[]}});
          if (u.origin!==origin||u.pathname.startsWith('/dag/')) return r.abort();
          return r.continue();
        });
        const cards=page.locator('.ev-dir-card'), search=page.locator('#explorer-search');
        const status=name=>page.getByRole('group',{name:'Event status'}).getByRole('button',{name,exact:true});
        const list=()=>cards.locator('h3').allTextContents();
        const ready=async()=>{
          await page.locator('.ev-count[data-listed-count]').waitFor();
          await page.evaluate(()=>document.fonts.ready);
          await search.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
        };
        const capture=async name=>{
          await page.locator('.ev-directory').evaluate(el=>scrollTo({top:el.getBoundingClientRect().top+scrollY-70,behavior:'instant'}));
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          assert(await page.evaluate(()=>{
            const link=document.querySelector('[data-community-hook]');
            const results=document.querySelector('#explorer-results');
            return link.getBoundingClientRect().bottom<=results.getBoundingClientRect().top+1;
          }),engine+' '+width+' community link must clear the directory');
          // Save is in the card header. Check each card separately so a
          // duplicate control cannot conceal a missing action on a sibling.
          const targets=page.locator('.ev-state-options button, .ev-dir-card .cx-card-save button.ev-bookmark, .ev-dir-card .cx-pactions :is(a,button)');
          assert.equal(await page.locator('.ev-state-options button').count(),2);
          assert(await cards.evaluateAll(rows=>rows.every(card=>[
            '.cx-card-save button.ev-bookmark[aria-pressed][aria-label]',
            '.cx-pactions a.cx-pact-details[href]', '.cx-pactions a.cx-pact-main[href]',
          ].every(selector=>card.querySelectorAll(selector).length===1))),engine+' '+width+' '+name+' card actions');
          assert.equal(await targets.count(),2+3*await cards.count());
          const small=await targets.evaluateAll(items=>items.flatMap(el=>{
            const {width,height}=el.getBoundingClientRect();
            return width>=44 && height>=44 ? [] : [{className:el.className,width,height}];
          }));
          assert.deepEqual(small,[],engine+' '+width+' '+name+' action size');
          assert.equal(await listError.count(),0,engine+' '+width+' '+name+' unexpected listing failure');
          if(folder) await page.screenshot({path:resolve(folder,engine+'-'+width+'-'+name+'.png')});
        };
        await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
        await ready();
        if (missingTotal) {
          // A malformed list must offer a retry and leave the independently
          // loaded event directory intact. The normal empty list is valid.
          await listError.waitFor();
          assert.deepEqual(await list(),[names[3],names[1]]);
          missingTotal=false;
          const retry=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/covenants');
          await page.getByRole('button',{name:'Try again',exact:true}).click();
          await retry;
          await listError.waitFor({state:'detached'});
        }
        assert.equal(await status('Active').getAttribute('aria-pressed'),'true');
        assert.deepEqual(await list(),[names[3],names[1]]);
        await capture('active');
        await status('Ended').focus();
        await page.keyboard.press('Space');
        assert.deepEqual(await list(),[names[0],names[5],names[4],names[2]]);
        assert.deepEqual(await cards.locator('.ev-event-phase').allTextContents(),
          ['Sponsored · Awaiting closure. A close transaction is still required.','Refund phase','Payout phase','Awaiting result']);
        await capture('ended');
        await cards.first().locator('.ev-bookmark').click();
        await search.fill('January');
        await status('Active').click();
        assert.equal(await cards.count(),0);
        await page.locator('.ev-other-matches').click();
        assert.equal(await search.inputValue(),'January');
        assert.deepEqual(await list(),[names[0]]);
        await cards.first().locator('.cx-pact-details').click();
        await page.waitForURL('**/studio/c/*?details');
        await page.goBack();
        await ready();
        assert.equal(await status('Ended').getAttribute('aria-pressed'),'true');
        assert.equal(await search.inputValue(),'January');
        await page.getByLabel('Clear search').click();
        await search.focus();
        await page.locator('.ev-saved').click();
        assert.deepEqual(await list(),[names[0]]);
        tip=899;
        await page.goto(origin+'/explore#events?view=ended',{waitUntil:'domcontentloaded'});
        await ready();
        assert.deepEqual(await list(),[names[5],names[4],names[2]]);
        await status('Active').click();
        assert.deepEqual(await list(),[names[0],names[3],names[1]]);
        openOnly=true;
        const empty=page.locator('.ev-ended-empty');
        const browse=empty.getByRole('button',{name:'View active events'});
        const openEnded=async()=>{
          await page.goto('about:blank');
          await page.goto(origin+'/#events?view=ended',{waitUntil:'domcontentloaded'});
          await ready();
          await empty.waitFor();
          assert.equal(await cards.count(),0);
          assert.equal(await status('Ended').getAttribute('aria-pressed'),'true');
        };
        await openEnded();
        assert.equal(await empty.locator('h2').innerText(),'No ended events yet');
        await capture('empty');
        await browse.scrollIntoViewIfNeeded();
        assert(await browse.evaluate(el=>{
          const rect=el.getBoundingClientRect();
          return rect.width>=44&&rect.height>=48&&
            el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
        }));
        await search.fill('January');
        assert.equal(await empty.count(),0);
        assert.equal(await page.locator('.ev-dir-empty h2').innerText(),'No matching listings');
        await page.getByLabel('Clear search').click();
        await browse.focus();
        await page.keyboard.press('Enter');
        assert.equal(await empty.count(),0);
        assert.equal(await status('Active').getAttribute('aria-pressed'),'true');
        assert(await status('Active').evaluate(el=>document.activeElement===el));
        assert.equal(await cards.count(),projects.length);
        uncertain=true;
        await openEnded();
        assert.equal(await empty.locator('h2').innerText(),'No events marked as ended');
        assert.equal(await empty.locator('p').innerText(),'Some event statuses are unavailable.');
        await capture('unconfirmed');
        await browse.click();
        assert.equal(await cards.count(),projects.length);
        assert.deepEqual(errors,[]);
        console.log(engine,width,'Active, Ended, paid order, search, history, saved, score boundary and both empty states passed');
        await page.close();
      }
    } finally {await browser.close();}
  }
} finally {await server.close();}
