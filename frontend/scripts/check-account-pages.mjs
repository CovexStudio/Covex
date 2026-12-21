// Run against the local production build in an isolated browser. No real account data.
import {chromium, firefox, webkit} from 'playwright';
import fs from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const out=process.env.REPORT_DIR;
const before=process.env.BASELINE==='1';
const dir=resolve(process.env.FRONTEND_DIST || 'dist');
const address=encodeKaspaAddress(Buffer.alloc(32,42));
const id=i=>i.toString(16).padStart(64,'0');
const contracts=['Family savings','Two-party escrow','Shared custody','Time lock','Community agreement'].map((name,i)=>({
  name,creator_addr:address,network:'mainnet',category:i%2?'Payments':'Savings',tx_id:id(i+1),description:['Two approvals to release the deposit.','Long title '.repeat(15),'','Unlocks after the required score.',''][i],
  funding_state:['funded','empty','unverified'][i%3],current_balance_kas:i%3===0?1.005:i%3===1?0:null,verified_tier:'FREE'
}));
for(const engine of (process.env.BROWSERS||'chromium').split(' ')){
 const browser=await ({chromium,firefox,webkit}[engine]).launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
 try{
 for(const width of (process.env.WIDTHS||'320 390 1440').split(' ').map(Number)){
  const context=await browser.newContext({viewport:{width,height:width<600?850:950},hasTouch:width<600,serviceWorkers:'block',reducedMotion:'reduce'});
  await context.routeWebSocket('**/*',ws=>ws.close());
  const errors=[];
  let scenario='empty';
  await context.route('**/*',async r=>{
    const url=new URL(r.request().url()), path=url.pathname;
    if(r.request().method()!=='GET'){errors.push(r.request().method());return r.abort();}
    if(path.startsWith('/api/')){
      if(path.includes('/address/'))return r.fulfill({json:scenario==='error'?{error:'unavailable'}:{address,network:'mainnet',offset:0,total_covenants:scenario==='full'?contracts.length:0,covenants:scenario==='full'?contracts:[]}});
      if(path.includes('/events'))return r.fulfill({json:{address,network:'mainnet',events:scenario==='full'?[{id:1,network:'mainnet',event_type:'deployed',covenant_id:id(1),detail:'Funding recorded'}]:[]}});
      return r.fulfill({json:{}});
    }
    if(url.hostname!=='localhost')return r.abort();
    const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
    if(!file.startsWith(dir+'/'))return r.abort();
    return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
  });
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(value){window.copiedAddress=value;}
  }}));
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  const open=async(route,locator,name)=>{
    await page.goto('http://localhost'+route);
    await page.locator(locator).first().waitFor({timeout:10000});
    await page.evaluate(()=>document.fonts.ready);
    // Let lazy styles finish before the next navigation cancels them in WebKit.
    await page.waitForLoadState('networkidle',{timeout:10000});
    const diff=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    console.log(engine,width,name,'overflow',diff);
    if(out && [320,390,1440].includes(width)){
      await fs.mkdir(out,{recursive:true});
      await page.screenshot({path:out+'/'+engine+'-'+width+'-'+name+'.png'});
    }
    if(!before)assert.ok(diff<=1);
  };
  await open('/address/'+address,'[data-testid=address-empty]','address-empty');
  await open('/studio/my-covenants','[data-testid=my-covenants]','my-empty');
  await open('/activity','.activity-center','activity-empty');
  scenario='full';
  await page.evaluate(m=>localStorage.setItem('covex:my-covenants',JSON.stringify(m)),contracts.map((c,i)=>({contract:c.name,txid:c.tx_id,covenant_id:id(i+60),address,sompi:String(100000000+i)})));
  await open('/studio/my-covenants','[data-testid=my-covenants] li','my-full');
  await open('/address/'+address,'[data-testid=address-history-row]','address-full');
  if(!before){
    const identity=page.locator('.cv-address summary');
    assert.equal(await identity.innerText(),address.slice(0,11)+'\u2002'+address.slice(-8));
    const link=page.getByRole('link',{name:'View on explorer',exact:true});
    const box=await link.boundingBox();
    assert.ok(box.width>=43.9 && box.height>=43.9);
    assert.equal(await link.getAttribute('href'),'https://explorer.kaspa.org/addresses/'+encodeURIComponent(address));
    const label=await identity.boundingBox();
    assert.ok(Math.abs((box.y+box.height/2)-(label.y+label.height/2))<2,'Explorer link aligned with address');
    await identity.press('Enter');
    const exact=page.locator('.cv-address code');
    await exact.waitFor();
    assert.equal(await exact.innerText(),address);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.locator('.cv-address button').click();
    assert.equal(await page.evaluate(()=>window.copiedAddress),address);
    await identity.press('Enter');
    await exact.waitFor({state:'hidden'});
    await page.getByRole('searchbox').last().fill('escrow');
    assert.equal(await page.locator('[data-testid=portfolio-list] a').count(),1);
    await page.getByRole('searchbox').last().fill('missing');
    await page.getByText('No matches').first().waitFor();
    scenario='error';
    await open('/address/'+address,'[data-testid=address-load-failed]','address-error');
    scenario='empty';
    await page.getByRole('button',{name:'Retry'}).first().click();
    await page.locator('[data-testid=address-empty]').waitFor();
    assert.deepEqual(errors,[]);
  }
  await context.close();
 }
 }finally{await browser.close();}
}
