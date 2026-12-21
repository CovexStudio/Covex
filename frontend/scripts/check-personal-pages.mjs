// Isolated account presentation checks. Every provider call is synthetic, all HTTP traffic intercepted.
import {chromium, firefox, webkit} from 'playwright';
import {resolve, sep} from 'node:path';
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {encodeKaspaAddress} from '../src/lib/multiparty/kaspaAddress.js';
import {createCovexProvider} from '../src/wallet/ext/providerShape.js';
import {PAGE_MESSAGES, PROVIDER_EVENTS} from '../src/wallet/ext/messages.js';
import {eventPath} from '../src/lib/platform/creatorEvents.js';

const root=resolve(process.env.FRONTEND_DIST || 'dist');
const report=process.env.COVEX_REPORTS;
if(report) await mkdir(report,{recursive:true});
const baseline=process.argv.includes('--baseline');
const origin='https://covex.studio';
const key='2a'.repeat(32), id='b3'.repeat(32), cid='7a'.repeat(32);
const address=encodeKaspaAddress(Buffer.from(key,'hex'));
const other=encodeKaspaAddress(Buffer.from('2d'.repeat(32),'hex'));
const project={id,record:{name:'SixRotate',roots:[]},owner_xonly:key,created_at:1760000000,revision:83,listed_now:true};
const contract={network:'mainnet',creator_addr:address,tx_id:cid,name:'SixRotate',category:'Treasury',funding_state:'funded',current_balance_kas:'0.2',balance_checked_at:1760000000};
const record={event_type:'created',id:1,covenant_id:cid,detail:'Creator · exact text',timestamp:1760000000,network:'mainnet'};
const routes={events:'/studio/manage',activity:'/activity',portfolio:'/address/'+address};
const homes={events:'.me-page',activity:'.activity-center',portfolio:'.cv-portfolio'};
const views={events:'.me-event-locked',activity:'.ac-amount',portfolio:'.cv-account-value'};
for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
 const browser=await {chromium, firefox, webkit}[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
 try {
  const ctx=await browser.newContext({hasTouch:true,locale:'en-US',reducedMotion:'reduce',serviceWorkers:'block',viewport:{width:390,height:844}});
  let mode='one';
  const errors=[];
  await ctx.routeWebSocket('**/*',ws=>ws.close());
  await ctx.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url()),path=decodeURIComponent(url.pathname);
    if(url.origin!==origin) return r.abort();
    if(req.method()!=='GET'){errors.push(req.method()+' '+path);return r.abort();}
    if(path.startsWith('/api/')){
      const api=path.slice(4);
      const addr=url.searchParams.get('address')||address;
      const event=mode==='many'?{...project,record:{...project.record,name:'LongProjectTitle'.repeat(7)}}:project;
      const list=mode==='empty'?[]:mode==='many'?[event,{...project,id:'a1'.repeat(32)}]:[event];
      if(mode==='error' && !api.startsWith('/platform/projects/'))return r.fulfill({status:400,json:{error:'Unavailable'}});
      if(mode==='loading'&&api!=='/status')await new Promise(done=>setTimeout(done,1500));
      let json={};
      if(api==='/platform/projects')json={projects:url.searchParams.get('owner')===other?[]:list};
      if(api.startsWith('/platform/projects/')){
        const match=list.find(p=>api.includes(p.id));
        if(api.endsWith('/instances'))json={instances:[{value:mode==='many'?'18446744073709551615':'20000000',unspent:true}]};
        else if(api.endsWith('/hide-check'))json={can_hide:false,reason:'Participant funds remain locked.'};
        else json={project:match};
      }
      if(api==='/events/templates')json={templates:[]};
      if(api==='/platform/pending')json={ok:true,spends:[],now_ms:Date.now()};
      if(api==='/events')json={address:addr,network:'mainnet',events:mode==='empty'||addr===other?[]:mode==='many'?[record,{...record,id:2,covenant_id:'8a'.repeat(32)}]:[record]};
      if(api.startsWith('/address/')&&api.endsWith('/balance'))json={address:api.split('/')[2],network:'mainnet',balance:api.includes(other)?'100000000':mode==='many'?'18446744073709551615':'20000000'};
      if(api==='/address/'+address){
        const covenants=mode==='empty'?[]:mode==='many'?[{...contract,name:event.record.name,current_balance_kas:'184467440737.09551615'},{...contract,tx_id:'8a'.repeat(32),name:'Example',funding_state:'unverified'}]:[contract];
        json={address,network:'mainnet',offset:0,covenants,total_covenants:covenants.length};
      }
      return r.fulfill({json});
    }
    if(path.startsWith('/dag'))return r.fulfill({body:'<!doctype html>'});
    const file=resolve(root,'.'+(req.isNavigationRequest()?'/index.html':path));
    if(!file.startsWith(root+sep))return r.abort();
    return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript({content:`(()=>{
    if (window!==window.top||location.origin!=='${origin}')return;
    if('serviceWorker' in navigator)navigator.serviceWorker.register=async()=>({});
    const guest=location.search.includes('guest');
    if(!guest) localStorage.setItem('covex_terms_accepted','1');
    localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    if(guest)localStorage.removeItem('covex_connected_wallet');else localStorage.setItem('covex_connected_wallet','Covex');
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    window.covex=(${createCovexProvider.toString()})(async(type)=>{
      switch(type){
        case PAGE_MESSAGES.REQUEST_ACCOUNTS:case PAGE_MESSAGES.GET_ACCOUNTS:return guest?[]:[window.next||'${address}'];
        case PAGE_MESSAGES.GET_NETWORK:return location.search.includes('wrong')?'testnet-10':'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY:return window.next?'2d'.repeat(32):'${key}';
        case PAGE_MESSAGES.DISCONNECT:return true;
        case PAGE_MESSAGES.GET_BALANCE:return {available:'20000000'};
        default:throw Error('Unsupported request');
      }
    });
  })();`});
  const size=width=>page.setViewportSize({width,height:width===568?320:width<600?844:920});
  for(const name of Object.keys(routes)){
    const home=page.locator(homes[name]);
    const go=async state=>{
      mode=state; await page.goto(origin+routes[name]+'?'+state);
      await home.waitFor();await page.evaluate(()=>document.fonts.ready);
    };
    const screen=async label=>{
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
      if(report)await page.screenshot({path:resolve(report,engine+'-'+name+'-'+label+'.png')});
    };
    for(const state of ['guest','one']){
      await size(390);await go(state);
      if(state==='one')await home.locator(views[name]).first().waitFor().catch(async e=>{console.error(await home.innerText(),errors);throw e});
      await page.waitForTimeout(300);
      for(const width of [390,1366]){
        await size(width);await screen(state+'-'+width);
        if(state==='one'&&name==='events')assert.equal(await home.locator('.me-event-open').getAttribute('href'),eventPath(project.id));
      }
      if(!baseline && state==='guest'){
        if(name==='events'){
          assert.equal(await home.locator('.me-list').count(),0);
          assert.equal(await home.getByRole('button',{name:/Connect/}).count(),1);
        }else if(name==='activity') assert.equal(await home.locator('.ac-wallet').count(),0);
        else assert.equal(await home.getByRole('link',{name:'My covenants'}).count(),0);
      }
      console.log(engine,name,state,(await home.innerText()).slice(0,125).replaceAll('\n',' '));
    }
    if(baseline)continue;
    const value=home.locator(views[name]).first();
    const idLink=home.locator(name==='events'?'.me-event-open':name==='activity'?'.ac-wallet a':'.cv-contracts a').first();
    assert.ok((await value.innerText()).includes('0.2'));
    assert.equal(await home.locator('input[type=search]').count(),0);
    if(name==='events'){
      const identity=home.locator('#me-wallet-title');
      assert.ok((await identity.textContent()).includes(address.slice(0,11)+'\u2002'+address.slice(-8)));
      await identity.press('Enter');
      await home.getByTestId('connected-account-switch').waitFor();
      assert.ok((await home.getByTestId('connected-account-key').textContent()).includes(key));
      await identity.press('Enter');
      await home.locator('.me-record summary').click();
      assert.ok((await home.getByTestId('manage-event-facts').innerText()).includes('Event id'));
      await home.locator('.me-record summary').click();
    }else{
      if(name==='activity'){
        const identity=home.locator('.ac-wallet summary');
        assert.equal(await identity.evaluate(el=>el.lastChild.textContent),address.slice(0,11)+'\u2002'+address.slice(-8));
        assert.equal((await identity.locator('.sr-only').textContent()).trim(),'Wallet address');
        await identity.press('Enter');
        const full=home.locator('.ac-wallet details[open] code');
        await full.waitFor();
        assert.equal(await full.textContent(),address);
        await identity.press('Enter');
        assert.equal(await full.count(),0);
        const record=home.locator('.ac-main ol li').first();
        await record.waitFor();
        const first=await record.boundingBox();
        const balance=await home.locator('.ac-wallet').boundingBox();
        assert.ok(first&&balance&&(first.y<balance.y||first.x<balance.x));
      }
      const settings=home.locator('.pd-settings summary');
      await settings.press('Enter');
      await home.locator('.pd-controls').waitFor();
      await settings.press('Enter');
      if(name==='portfolio'){
        assert.equal(await idLink.getAttribute('href'),'/covenant/'+cid);
        assert.ok((await home.innerText()).includes(record.detail));
      }
    }
    await size(390);await go('error');
    const error=home.locator({events:'.me-list [role=alert]',activity:'.ac-wallet [role=alert]',portfolio:'[data-testid=address-load-failed]'}[name]);
    await error.waitFor();await screen('error');
    mode='one';
    await home.getByRole('button',{name:name==='activity'?'Refresh':'Retry',exact:true}).click();
    await value.waitFor();await error.waitFor({state:'hidden'});
    if(name==='events'){
      await home.getByTestId('manage-hide-refused').waitFor();
      await value.getByText('0.2 KAS').waitFor();
    }
    await go('empty');
    await home.getByText({events:'No events listed',activity:'No indexed events found',portfolio:'No covenants yet.'}[name]).waitFor();
    await screen('empty');
    await go('loading');
    await home.locator({events:'.me-list [role=status]',activity:'.ac-wallet [role=status]',portfolio:'[role=status]'}[name]).first().waitFor();
    await screen('loading');
    assert.equal(await value.count(),0);
    if(name!=='portfolio'){
      mode='one';
      await page.evaluate(a=>{window.next=a;window.covex._emit('accountsChanged',[a])},other);
      await home.getByText(other.slice(-8),{exact:false}).first().waitFor();
      await page.waitForTimeout(1700);
      assert.ok(!(await home.innerText()).includes(address.slice(-8)));
      if(name==='events')assert.equal(await home.locator('.me-event').count(),0);
      else assert.match(await value.innerText(),/^1\s*KAS/);
      await screen('switched');
    }
    await go('many');
    if(name==='events')await home.getByTestId('manage-hide-refused').nth(1).waitFor();
    await value.getByText(/09551615/).first().waitFor().catch(async e=>{console.error(await home.innerText());throw e});
    for(const width of [320,360,390,430,568,768,1024,1366,1440,1920]){
      await size(width);
      await page.evaluate(()=>window.scrollTo(0,0));
      if([320,390,568,1366].includes(width))await screen('many-'+width);
      const overflow=await home.evaluate(el=>Math.max(el.scrollWidth-el.clientWidth,
        ...Array.from(el.querySelectorAll('h3'),h=>Math.max(h.scrollWidth-h.clientWidth,h.getBoundingClientRect().right-window.innerWidth)),
        document.documentElement.scrollWidth-window.innerWidth));
      assert.ok(overflow<=1,name+' '+width+' overflow '+overflow);
      const hit=await idLink.evaluate(el=>{
        el.scrollIntoView({block:'center',behavior:'instant'});
        const r=el.getBoundingClientRect();
        return r.height>=44 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      assert.ok(hit,name+' '+width+' link');
    }
    if(name!=='events'){
      const filter=home.locator('input[type=search]');
      await filter.fill('unknown');
      await home.getByText(/No match/).first().waitFor();
      if(name==='activity'){
        await home.getByRole('button',{name:'Refresh',exact:true}).click();
        await value.waitFor();
        assert.equal(await filter.inputValue(),'unknown');
      }
      await home.getByRole('button',{name:'Clear filters'}).click();
      assert.equal(await filter.inputValue(),'');
    }
    if(name==='portfolio'){
      await page.evaluate(a=>{window.next=a;window.covex._emit('accountsChanged',[a])},other);
      await home.getByRole('heading',{name:'Portfolio',exact:true}).waitFor();
      assert.equal(await home.getByRole('link',{name:'My covenants'}).count(),0);
      assert.ok((await home.innerText()).includes(record.detail));
    }
    console.log(engine,name,'retry, empty, loading, switching, exact amounts, layout OK');
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close()}
}
