// Run after the production build. Fulfill every request locally, including
// the event with a due step. No wallet, signer, API or internet required.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { detailsFixture, STATE } from '../src/lib/platform/__tests__/eventDetailsFixture.js';
import { redeemFor, p2shSpkHex } from '../src/lib/platform/codec.js';

const root = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;
const origin = 'http://localhost';
const project = detailsFixture();
const action = project.record.steps[0];
action.when = [{left:'state.deadline',op:'<=',right:'tip_daa'}];
action.outputs = [{to:'state.owner',value:'value-fee'}];
const coin = {
  ...project.record.roots[0],state_hex:STATE,unspent:true,value:'847500000',
};
coin.observation = {
  txid:coin.txid, index:coin.index, value_sompi:coin.value, block_daa_score:'699999900',
  script_public_key_hex:p2shSpkHex(redeemFor(project.compiled.Lock,STATE)),
};
const event = '/studio/c/' + project.id;
const removed = 'ce'.repeat(32);
const projectApi = '/api/platform/projects/' + project.id;
const replies = new Map([
  ['/api/explore/removed-pages',{removed:[{id:removed}],complete:true}],
  ['/api/chess/table/' + '01'.repeat(32) + '/games',{games:[]}],
  ['/api/status',{network:'mainnet',node_connected:true,node_sync:{mainnet:{connected:true,stalled:false,tip_daa:700000010,last_ok_age_secs:0}}}],
  [projectApi,{project}],
  [projectApi+'/instances',{project:project.id,node_read:true,instances:[coin]}],
  ['/api/paid-status',{validity_secs:30*86400}],
  ['/api/tiers',{currency:'KAS',on_sale:true,tiers:['EXPLORER','BUILDER','PRO','MAX'].map((name,i)=>({
    name,currency:'KAS',price_kas:i*100,price_sompi:i*10000000000,
  }))}],
]);
const trigger = '[data-covex-details-control]';
const selector = 'body > [data-covex-details-host]';
const widths = (process.env.WIDTHS || '390 639 1440').split(' ').map(Number);

async function isolate(context, writes) {
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== 'GET') writes.push([req.method(),url.pathname]);
    if (url.origin !== origin || req.method() !== 'GET') return route.abort();
    const path = url.pathname;
    if (path === '/sw.js') return route.abort();
    if (path.startsWith('/api/site-bundle/')) return route.fulfill({
      contentType:'text/html',body:'<!doctype html><title>Local event</title><p>Event preview</p>',
    });
    if (path.startsWith('/api/')) return route.fulfill({json:replies.get(path) || {}});
    if (path.startsWith('/dag')) return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
    const file = resolve(root,req.isNavigationRequest() ? 'index.html' : '.'+path);
    if (!file.startsWith(root+sep) || !existsSync(file)) return route.fulfill({status:404});
    return route.fulfill({path:file});
  });
}

async function probe(page, path, capture) {
  await page.goto(origin+path,{waitUntil:'domcontentloaded'});
  const button = page.locator(trigger);
  if (path === event) {
    await expect(page.locator('.ps-event-stage')).toBeVisible();
    await expect(page.locator('nav.site-header a[aria-current="page"]:visible')).toHaveCount(page.viewportSize().width >= 768 ? 1 : 0);
  } else if (path === '/studio') {
    const title = page.locator('#ide-picker-title');
    await expect(title).toBeVisible();
    await expect(title).toHaveText('Studio');
    await expect(title.locator('svg,img,i')).toHaveCount(0);
    await expect(page.locator('.studio-library .library-empty a[href="/build"]')).toBeVisible();
    await expect(page.locator('nav.site-header a[href="/studio"],.studio-library .studio-example')).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Open example',exact:true})).toHaveCount(0);
  } else if (path === '/pricing') {
    await expect(page.locator('[data-price-state]')).toHaveCount(4);
  } else if (path === '/roadmap') {
    await expect(page.getByRole('heading',{level:1})).toContainText('The future of Covex');
    await expect(page.locator('.rm-page')).toBeVisible();
    await expect(page.locator('.rm-page li,.rm-page form,.rm-page iframe')).toHaveCount(0);
    await expect(page.locator('.rm-story > .rm-milestone').first()).toHaveCSS('box-shadow','none');
  }
  await page.evaluate(async () => {await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  if (path !== event) {
    await expect(button).toHaveCount(0);
    await expect(page.locator('.cx-details-slot,.cx-workspace-slot,[data-covex-details-sheet],#root[inert]')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(overflow <= 0, path + ' overflows by ' + overflow);
    await capture('page');
    if (path === '/studio') {
      const open = page.getByRole('button',{name:'Open by ID',exact:true});
      if (page.viewportSize().width < 640) await open.tap();
      else await open.click();
      const modal = page.getByRole('dialog',{name:'Open a covenant'});
      const input = modal.getByLabel('Covenant ID',{exact:true});
      await expect(input).toBeFocused();
      await input.fill('not-an-id');
      await modal.getByRole('button',{name:'Open',exact:true}).click();
      await expect(input).toBeFocused();
      await expect(input).toHaveAccessibleDescription(/64-character/);
      await expect(button).toHaveCount(0);
      await capture('id-validation');
      await page.keyboard.press('Escape');
      await expect(open).toBeFocused();
    }
    if (path === '/roadmap') {
      const row = page.locator('#bigger-picture');
      await expect(row).toHaveAccessibleName('Next-generation programmability');
      await expect(page.locator('.rm-page [aria-expanded="false"]')).toHaveCount(6);
      await expect(page.locator('.rm-page a[href*="test.covex.studio"]')).toHaveCount(0);
      await row.press('Enter');
      await expect(row).toBeFocused();
      await expect(row).toHaveAttribute('aria-expanded','true');
      await expect(page.locator('#detail-04')).toBeVisible();
      await expect(page.locator('.rm-page iframe,.rm-page select,.rm-page [data-research-only]')).toHaveCount(0);
      await expect(button).toHaveCount(0);
      await capture('bigger-picture');
      await row.press('Space');
      await expect(row).toHaveAttribute('aria-expanded','false');
      await page.goto(origin+'/roadmap?area=execution&opcode=OpFieldSub&token=discard-me#proofs');
      await expect(page.locator('#proofs')).toBeFocused();
      await expect(page.locator('#detail-05')).toContainText('researching');
      await expect(page.getByRole('link',{name:'Technical notes'})).toHaveAttribute('href',
        'https://github.com/CovexStudio/Covex/blob/main/docs/evolving-with-kaspa.md#opfieldsub');
      await expect(page.locator('a[href*="discard-me"],a[href*="opcode="]')).toHaveCount(0);
      await page.goto(origin+'/roadmap#history');
      await expect(page.locator('#history')).toBeInViewport();
      await expect(page.locator('#history a')).toHaveAttribute('href',/\.md#history$/);
    }
    return {controls:0,overflow};
  }
  await expect(button).toHaveCount(1);
  await expect(button).toHaveAccessibleName('Details');
  await expect(button).toHaveAttribute('aria-expanded','false');
  await expect(button).toHaveAttribute('aria-controls','covex-details-sheet');
  await expect(button).toBeVisible();
  const geometry = await button.evaluate(el => {
    const b = el.getBoundingClientRect();
    const html = document.documentElement;
    const points = [[.5,.5],[.09,.5],[.91,.5],[.5,.09],[.5,.91]];
    return {
      width:b.width,height:b.height,top:b.top,end:html.clientLeft+html.clientWidth-b.right,
      hit:points.every(([x,y])=>el.contains(document.elementFromPoint(b.x+b.width*x,b.y+b.height*y))),
      overflow:html.scrollWidth-html.clientWidth,
    };
  });
  assert(geometry.hit && geometry.top>=12 && geometry.end>=12 && geometry.width>=44 && geometry.height>=44 && geometry.overflow<=0, JSON.stringify(geometry));
  await capture('page');
  if (page.viewportSize().width < 640) await button.tap();
  else await button.click();
  const sheet = page.locator(selector);
  await expect(sheet).toHaveAttribute('role','dialog');
  await expect(sheet).toHaveAttribute('aria-modal','true');
  await expect(button).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('#root')).toHaveAttribute('inert','');
  await expect(sheet.locator('[data-covex-details-sheet]')).toBeVisible();
  const close = sheet.getByRole('button',{name:'Close details'});
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  if (path === event) {
    await expect(sheet).toContainText(project.record.name);
    await capture('sheet');
    const review = sheet.getByRole('button',{name:'Review step',exact:true});
    await expect(review).toBeVisible();
    for (const dismiss of ['Decline','Escape']) {
      await review.click();
      const prompt = page.getByRole('dialog',{name:'Review a public step'});
      await expect(prompt).toBeVisible();
      await expect(sheet).toHaveAttribute('inert','');
      await expect(prompt).toContainText('Push it on');
      await expect(prompt).toContainText('8.475');
      await expect(prompt).toContainText('8.445');
      await expect(prompt).toContainText('0.03 KAS');
      await expect(prompt.getByRole('button',{name:'Decline',exact:true})).toBeEnabled();
      await capture('review-'+dismiss);
      if (dismiss==='Decline') await prompt.getByRole('button',{name:dismiss,exact:true}).click();
      else await page.keyboard.press('Escape');
      await expect(prompt).toHaveCount(0);
      await expect(sheet).not.toHaveAttribute('inert','');
      await expect(sheet).toContainText('Step cancelled. No transaction sent.');
      await expect(review).toBeEnabled();
      assert(await sheet.evaluate(el=>!!el.shadowRoot.activeElement));
    }
    // The final section must remain reachable after reflow and a nested review.
    // A spacer that resizes its own observer target causes WebKit page errors at 639px.
    await sheet.locator('[data-toc="inspect"]').click();
    const heading=sheet.locator('[data-details-section="inspect"] .ed-sec-title');
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ratio:1});
    const check=await heading.evaluate(async el=>{
      const body=el.closest('.cxd-body');
      const top=el.getBoundingClientRect().top;
      const nav=body.querySelector('.ed-toc');
      const edge=getComputedStyle(nav).position==='sticky' ? nav.getBoundingClientRect().bottom : body.getBoundingClientRect().top;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return {clear:top>=edge,stable:top===el.getBoundingClientRect().top};
    });
    assert.deepEqual(check,{clear:true,stable:true});
    const overview=sheet.locator('[data-psrc-view="overview"]');
    await expect(overview).toHaveCount(1);
    await expect(overview).not.toContainText('Remix opens');
    await expect(overview).not.toContainText('The ZIP preserves');
  }
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  for (const key of ['Enter','Space']) {
    await button.press(key);
    await expect(button).toHaveAttribute('aria-expanded','true');
    await close.click();
    await expect(button).toBeFocused();
    await expect(page.locator('#root[inert],html.cxd-lock')).toHaveCount(0);
  }
  await expect(sheet).toHaveCount(1);
  return geometry;
}

async function checkNonEvents(page) {
  const destinations = [
    ['/covenant/' + removed, '#nf-search'],
    ['/studio/c/' + removed, '#nf-search'],
    ['/studio/games/not-a-game', '[data-studio-games] [role="status"]'],
    ['/studio/games/chess/' + '01'.repeat(32) + '/' + '03'.repeat(32), '.chg-page [role="status"]'],
    ['/studio/c/raffle/' + '04'.repeat(32), '.rf-sub'],
    ['/studio/w/' + removed, '#workspace-main .restore-actions'],
    ['/build', '#workspace-main'],
    ['/readme', 'main h1'],
  ];
  for (const [path, ready] of destinations) {
    const workspaceRequests = [];
    const track = request => {
      const {pathname} = new URL(request.url());
      if (pathname.startsWith('/api/covenant-coin/') || pathname === '/site-sdk/v1.js' || pathname === '/api/compile') {
        workspaceRequests.push(pathname);
      }
    };
    if (path.startsWith('/studio/w/')) page.on('request', track);
    await page.goto(origin+path+'?details',{waitUntil:'domcontentloaded'});
    await expect(page.locator(ready).first()).toBeVisible();
    if (path.startsWith('/studio/games/chess/')) {
      await expect(page.locator(ready).first()).toHaveText('This game is not in the table index yet.');
    }
    if (path.startsWith('/studio/c/raffle/')) await expect(page.locator(ready).first()).not.toContainText('Reading');
    if (path.startsWith('/studio/w/')) {
      await expect(page.getByRole('heading', {name:'Open a funded covenant',exact:true})).toBeVisible();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      page.off('request', track);
      assert.deepEqual(workspaceRequests, [], 'An unopened editor must not start a balance read, compile or load preview scripts');
    }
    await expect(page.locator(trigger+',.cx-details-slot,.cx-workspace-slot,[data-covex-details-sheet],#root[inert]')).toHaveCount(0);
    console.log(path,'controls 0');
  }
}

for(const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')){
  const browser = await {chromium,firefox,webkit}[engine].launch({
    executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined,
    ignoreDefaultArgs:engine==='chromium'?['--hide-scrollbars']:undefined,
    args:engine==='chromium'?['--disable-features=OverlayScrollbar']:undefined,
  });
  try {
    for(const width of widths) {
      const context=await browser.newContext({hasTouch:width<640,viewport:{width,height:width<640?844:900},reducedMotion:'reduce'});
      try {
        const writes=[],errors=[],measurements=[];
        await isolate(context,writes);
        const page=await context.newPage();
        page.setDefaultTimeout(7500);
        page.on('pageerror',err=>errors.push(err.message));
        for(const path of [event,'/studio','/pricing','/roadmap']) {
          const prefix = engine+'-'+width+'-'+(path===event?'event':path.slice(1));
          const capture = async state => {
            if (!reports) return;
            mkdirSync(reports,{recursive:true});
            await page.screenshot({path:resolve(reports,prefix+'-'+state+'.png'),animations:'disabled'});
          };
          try {
            const rect=await probe(page,path,capture);
            measurements.push({path,...rect});
            console.log(prefix,rect);
          } catch(error) {
            await capture('failure');
            console.error(prefix,errors);
            throw error;
          }
        }
        assert.deepEqual(measurements.filter(r=>r.end !== undefined).map(r=>r.path),[event]);
        assert.deepEqual(measurements.filter(r=>r.controls===0).map(r=>r.path),['/studio','/pricing','/roadmap']);
        if ([390,1440].includes(width)) await checkNonEvents(page);
        assert.deepEqual(errors,[]);
        assert.deepEqual(writes,[]);
        if(reports)writeFileSync(resolve(reports,engine+'-'+width+'.json'),JSON.stringify({measurements,errors,writes},null,2));
      } finally { await context.unrouteAll({behavior:'wait'}); await context.close(); }
    }
  } finally { await browser.close(); }
}
