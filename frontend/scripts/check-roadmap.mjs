import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import { fixture, inspect, keep, origin, settle } from './inspect-browser.mjs';

const rows = ['activity', 'studio', 'treasury', 'bigger-picture', 'proofs', 'independence'];
const aliases = ['tracks', 'mainnet', 'opcodes', 'review', 'history', 'open-future'];
async function measure(page) {
  return page.evaluate(()=>{
    const rect = el=>el?.getBoundingClientRect().toJSON();
    const root=document.documentElement;
    const controls=[...document.querySelectorAll('.rm-toggle')].map(btn=>{
      const r=rect(btn), cs=getComputedStyle(btn);
      const points=[[.5,.5],[.04,.5],[.96,.5],[.5,.06],[.5,.94]];
      const hit=points.map(([x,y])=>{const X=r.x+r.width*x,Y=r.y+r.height*y;return Y<=document.querySelector('nav.site-header').getBoundingClientRect().bottom||Y>=innerHeight ? null : btn.contains(document.elementFromPoint(X,Y));});
      return {id:btn.id,box:r,title:rect(btn.querySelector('.rm-title')),state:rect(btn.querySelector('.rm-status')),summary:rect(btn.querySelector('.rm-summary')),hit,ring:cs.outlineWidth};
    });
    return {heading:rect(document.querySelector('h1')),intro:rect(document.querySelector('.rm-intro')),column:rect(document.querySelector('.rm-page')),header:rect(document.querySelector('.site-header')),controls,overflow:root.scrollWidth-root.clientWidth,client:root.clientWidth,theme:root.dataset.readingTheme,provider:window.walletProbes,scrollY};
  });
}
async function check(browser,width,engine) {
  const {ctx,page,events,prefix,capture}=await fixture(browser,width,engine);
  try{
    await page.goto(origin+'/roadmap',{waitUntil:'domcontentloaded'});
    if(width===390)await capture('pending');
    await page.locator('.rm-page').waitFor();
    await settle(page);
    await page.waitForTimeout(540);
    events.initial=await measure(page);
    await capture('closed'); await capture('whole',true);
    await expect(page.getByRole('heading',{level:1})).toHaveText('The future of Covex');
    assert.equal(events.initial.overflow,0);
    assert.deepEqual(events.initial.provider,[],'Reading the roadmap attempted wallet discovery');
    assert(events.initial.column.x >= 15.9 && events.initial.column.width <=800.1);
    assert.deepEqual(events.initial.controls.map(x=>x.id),rows);
    assert(events.initial.controls[0].box.y<700);
    await expect(page.locator('.rm-page [aria-expanded="false"]')).toHaveCount(6);
    await expect(page.locator('.rm-detail:visible')).toHaveCount(0);
    await expect(page.locator('iframe,.lx-progress,[data-covex-details-control],a[href*="test.covex.studio"]')).toHaveCount(0);
    await expect(page.getByRole('link',{name:'Technical notes'})).toHaveAttribute('href',/\/docs\/evolving-with-kaspa\.md$/);
    events.title=await page.title();assert.equal(events.title,'Covex');
    const before=events.initial.controls;
    for(const [index,id] of rows.entries()){
      const btn=page.locator('#'+id);
      await btn.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await settle(page);
      const m=(await measure(page)).controls[index];
      assert(m.box.width>=44 && m.box.height>=44 && m.hit.every(h=>h===true),id+' hit '+JSON.stringify(m));
      await expect(btn).toHaveAccessibleName((await btn.locator('.rm-title').innerText()).trim());
      if (width<640) await btn.tap(); else await btn.click();
      await expect(btn).toHaveAttribute('aria-expanded','true');
      await expect(page.locator('#detail-0'+(index+1))).toBeVisible();
      await expect(page.locator('.rm-detail:visible')).toHaveCount(1);
      if(id==='proofs')await capture('expanded');
      await btn.press('Space');await expect(btn).toHaveAttribute('aria-expanded','false');
      await expect(btn).toBeFocused();
      assert(parseFloat(await btn.evaluate(el=>getComputedStyle(el).outlineWidth))>=2);
      await btn.press('Enter');await expect(btn).toHaveAttribute('aria-expanded','true');
      const boxes=await btn.evaluate(b=>[b.getBoundingClientRect().bottom,document.getElementById(b.getAttribute('aria-controls')).getBoundingClientRect().top]);
      assert(boxes[1]-boxes[0]>=6,'Focus ring must clear expanded text on #'+id);
      await btn.press('Enter');await expect(btn).toHaveAttribute('aria-expanded','false');
      await settle(page);
      const current=(await measure(page)).controls[index];
      assert(Math.abs(before[index].box.height-current.box.height)<1, id+' expected '+before[index].box.height+' now '+ current.box.height);
    }
    await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await page.locator('#activity').press('Enter');
    await page.locator('#studio').press('Space');
    await expect(page.locator('.rm-detail:visible')).toHaveCount(2);
    await page.goBack();await expect(page.locator('.rm-detail:visible')).toHaveCount(1);
    await page.goForward();await expect(page.locator('.rm-detail:visible')).toHaveCount(2);
    await capture('opened',true);
    await page.getByRole('button',{name:'Light mode',exact:true}).click();
    await expect(page.locator('html')).toHaveAttribute('data-reading-theme','light');
    events.light=await measure(page); await capture('light',true);
    events.reader = await page.evaluate(()=>{
      const main=document.querySelector('#main-content');
      return {opacity:getComputedStyle(main,'::before').content, surface:getComputedStyle(main).backgroundColor,
        samples:['.rm-intro h1','.rm-intro .lede','.rm-detail:not([hidden])','.rm-review > span','.rm-review a','.rm-end h2','.rm-status'].map(selector=>{
          const st=getComputedStyle(document.querySelector(selector));return [selector,st.color,st.textShadow];
        })};
    });
    const luminance = value => {
      const match = value.match(/^rgb\((\d+), (\d+), (\d+)\)$/);assert(match,value);
      const [r,g,b] = match.slice(1).map(n=>Number(n)/255).map(v=>v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
      return 0.2126*r+0.7152*g+0.0722*b;
    };
    assert(['none','normal'].includes(events.reader.opacity),'Unexpected dark veil in reading mode');
    const light=luminance(events.reader.surface); assert(light>0.85);
    for(const [selector,ink,shadow] of events.reader.samples) {
      assert.equal(shadow,'none',selector+' is blurred by the dark backdrop shadow');
      assert((light+.05)/(luminance(ink)+.05)>=4.5,selector+' contrast too low');
    }
    await page.getByRole('button',{name:'Dark mode',exact:true}).click();
    if(width===390||width===1440){
      for(const id of [...rows,...aliases]){
        await page.goto(origin+'/roadmap?area=execution&opcode=OpFieldSub&token=discard-me#'+id);
        await settle(page);
        const b=page.locator('#'+id);
        await expect(b).toBeInViewport();
        if(rows.includes(id)) {
          await expect(b).toBeFocused(); await expect(b).toHaveAttribute('aria-expanded','true');
          assert((await b.boundingBox()).y>=(await measure(page)).header.bottom-1);
        }
        await expect(page.getByRole('link',{name:'Technical notes'})).toHaveAttribute('href',/\.md#opfieldsub$/);
        await expect(page.locator('a[href*="discard-me"]')).toHaveCount(0);
      }
    }
    events.offline=true;await ctx.setOffline(true);
    await page.locator('#proofs').click();await expect(page.locator('#detail-05')).toBeVisible();
    await capture('offline'); events.final=await measure(page);
    assert.equal(events.final.overflow,0);
    assert.deepEqual(events.offlineRequests||[],[]);
    assert.deepEqual(events.final.provider,[]);
    const noService=events.urls.filter(p=>/^\/(api\/|dag|lab)|kaspa.wasm|\.wasm$|\/assets\/(test-app|lab|native)/i.test(p));
    assert.deepEqual(noService,[]);
    assert.deepEqual(events.ws,[]); assert.deepEqual(events.errors,[]);assert.deepEqual(events.writes,[]); assert.deepEqual(events.blocked,[]);assert.deepEqual(events.failed,[]);
    assert.equal(await page.evaluate(()=>localStorage.getItem('covex_connected_wallet')),'KasWare');
    events.ok=true;
  }finally{ keep(prefix,events);await ctx.close(); }
}

async function interop(browser,width,engine) {
  const {ctx,page,events,prefix,capture}=await fixture(browser,width,engine,{normal:true});
  try {
    await page.goto(origin+'/readme',{waitUntil:'domcontentloaded'});
    await page.locator('.cx-readme').waitFor();
    await settle(page);
    const footer = page.locator('footer.site-footer');
    await expect(footer.getByRole('link')).toHaveCount(3);
    await expect(footer.locator('a[href="/roadmap"]')).toHaveCount(0);
    await expect(footer.getByRole('link', {name:'Covex on GitHub'})).toHaveCount(1);
    await expect(footer.getByRole('link', {name:/Covex on X/})).toHaveCount(1);
    const roadmap = page.locator('.cx-readme a[href="/roadmap"]');
    await expect(roadmap).toHaveAccessibleName('What’s next for Covex');
    await roadmap.click();
    await page.locator('.rm-page').waitFor();
    await settle(page);
    const start=events.urls.length;
    await page.locator('#proofs').click();
    await expect(page.locator('#detail-05')).toBeVisible();
    await page.waitForTimeout(1250);
    events.during=events.urls.slice(start);
    events.roadmapDiscovery=await page.evaluate(()=>window.readingProbes);
    assert.deepEqual(events.roadmapDiscovery,[],'Wallet access after arriving from another page');
    assert.deepEqual(events.during.filter(path=>/^\/(?:api\/|dag|lab)|\.wasm$/.test(path)),[]);
    events.reflow=[];
    // CSS viewport equivalents of 125%, 150% and 200% zoom followed by short landscape.
    for(const [w,h] of [[1024,576],[853,480],[640,360],[568,320],[320,568]]){
      await page.setViewportSize({width:w,height:h}); await settle(page);
      await page.locator('#proofs').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await settle(page);
      const m=await measure(page);
      events.reflow.push([w,h,m.overflow]);
      assert.equal(m.overflow,0,'horizontal overflow at '+w);
      await expect(page.locator('#proofs')).toBeInViewport();
      await capture('reflow-'+w);
    }
    await page.goBack();await page.goBack();
    await expect(page).toHaveURL(origin+'/readme');
    await expect(page.locator('html')).not.toHaveAttribute('data-reading-theme',/dark|light/);
    await expect(page.locator('.site-header-tools')).toBeVisible();
    assert.deepEqual(events.writes,[]);assert.deepEqual(events.errors,[]);
    events.ok=true;
  } finally { keep(prefix+'-interop',events);await ctx.close(); }
}
await inspect('Roadmap',async (browser,width,engine)=>{
  await check(browser,width,engine);
  if(width===390)await interop(browser,width,engine);
});
