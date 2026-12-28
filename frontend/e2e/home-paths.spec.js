import { test, expect, site } from './isolated.js';
import { blankDesign, exportDesign } from '../src/lib/platform/studioDraftProject.js';

const hero = page => page.getByRole('navigation',{name:'Project shortcuts'});
const destination = (page,href) => hero(page).locator('a[href="'+href+'"]');

test('Q5b · missing wordmark preserves the home link, its size and its keyboard destination',async({page})=>{
  const home=page.locator('nav.site-header').getByRole('link',{name:'Covex home',exact:true});
  const image=home.getByRole('img',{name:'Covex',exact:true});
  const widths=[320,390,768,1280];
  const frames=async()=>{
    const sizes=[];
    await expect(home).toBeVisible();
    await expect(image).toBeVisible();
    await page.evaluate(()=>document.fonts.ready);
    for(const width of widths){
      await page.setViewportSize({width,height:720});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      sizes.push(await image.boundingBox());
      const bounds=await home.boundingBox();
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x+bounds.width).toBeLessThan(width);
    }
    return sizes;
  };
  await page.goto(site+'/studio?pick=1');
  await expect.poll(()=>image.evaluate(el=>el.naturalWidth)).toBeGreaterThan(0);
  const normal=await frames();
  await page.route(site+'/covex-wordmark.svg*',route=>route.fulfill({status:404}));
  await page.reload();
  await expect(home.locator('svg[role=img]')).toBeVisible();
  await expect(home.locator('img')).toHaveCount(0);
  const missing=await frames();
  for(const [i,box] of missing.entries()){
    for(const edge of ['x','y','width','height']){
      expect(Math.abs(box[edge]-normal[i][edge]),edge+' at '+widths[i]).toBeLessThanOrEqual(1);
    }
  }
  await home.press('Enter');
  await expect(page).toHaveURL(site+'/');
});

for(const moveAway of [false,true]){
  test('Q5b · a failed covenant read explains retry and respects focus '+(moveAway?'after leaving':'on completion'),async({page})=>{
    await page.setViewportSize(moveAway?{width:1280,height:720}:{width:320,height:208});
    let recover=false,throttled=false,release,held=0;
    let lastThrottleAt=0,recoveredAt=0;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route(site+'/covex-wordmark.svg*',route=>route.fulfill({status:404}));
    if(!moveAway){
      // Other indexes may succeed. A missing covenant read still makes
      // both the total and the empty state uncertain.
      const removed={success:true,complete:true,removed:[]};
      const reads={
        '/api/explore/removed-pages':removed,
        '/api/explore/bundle':{ok:true,projects:[],instances:{},removed},
        '/api/explore/events':{events:[]},
        '/api/events/templates':{success:true,templates:[]},
        '/api/platform/projects':{projects:[]},
        '/api/status':{success:true,network:'mainnet',synced:true,virtual_daa_score:1400},
        '/api/address/balances':{balances:{}},
      };
      await page.route(site+'/api/**',route=>{
        const row=reads[new URL(route.request().url()).pathname];
        return row ? route.fulfill({json:row}) : route.fallback();
      });
    }
    await page.route(site+'/api/covenants?*',async route=>{
      if(!recover){
        if(throttled)lastThrottleAt=performance.now();
        return route.fulfill({status:throttled?429:503,json:{error:'Unavailable'}});
      }
      recoveredAt=performance.now();
      held++;
      await gate;
      return route.fulfill({json:{network:'mainnet',covenants:[],offset:0,total:0}});
    });
    const retry=page.getByRole('button',{name:'Try again',exact:true});
    const status=page.locator('#covenant-read-status');
    const search=page.getByRole('searchbox').first();
    try{
      await page.goto(site+'/explore');
      await expect(retry).toBeVisible({timeout:15000});
      await expect(page.getByRole('navigation').first().getByRole('link',{name:'Covex home'})).toBeVisible();
      await expect(retry).toHaveAccessibleDescription('Could not load covenants. Please try again.');
      await expect(status).toHaveAttribute('role','status');
      await expect(status).toHaveText('Could not load covenants. Please try again.');
      await expect(page.locator('.ev-count')).toHaveText('Count unavailable');
      await expect(page.getByRole('heading',{name:'No listings yet'})).toHaveCount(0);
      throttled=!moveAway;
      await retry.press('Enter');
      await expect(retry).toBeFocused();
      const reason=throttled?'Too many requests. Wait a moment and try again.':'Could not load covenants. Please try again.';
      await expect(status).toHaveText(reason,{timeout:15000});
      await expect(retry).toBeEnabled();
      await expect(retry).toBeFocused();
      // Repeating the live text as a changed description while focused
      // speaks the same error twice. Return focus and hear the new reason.
      await expect(retry).not.toHaveAttribute('aria-describedby',/.+/);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(retry).toBeFocused();
      await expect(retry).toHaveAccessibleDescription(reason);
      recover=true;
      await retry.press('Enter');
      await expect(retry).toBeFocused();
      await expect(retry).toHaveAttribute('aria-disabled','true');
      await expect(status).toHaveText('Refreshing covenants…');
      await page.keyboard.press('Enter');
      // The third 429 starts a six-second cooldown. Manual retries must
      // respect the same backoff, even if the visitor presses Enter twice.
      await expect.poll(()=>held,{timeout:throttled?15000:5000}).toBe(1);
      if(throttled)expect(recoveredAt-lastThrottleAt).toBeGreaterThanOrEqual(5900);
      if(moveAway)await page.keyboard.press('Shift+Tab');
      const previous=await page.evaluateHandle(()=>document.activeElement);
      if(moveAway)await expect(retry).not.toBeFocused();
      release();
      await expect(status).toHaveText('Covenant list refreshed.');
      await expect(page.locator('.ev-count')).toHaveText(moveAway?'Count unavailable':'0 live events');
      await expect(retry).toHaveCount(0);
      expect(held).toBe(1);
      if(moveAway)expect(await previous.evaluate(el=>el===document.activeElement&&el!==document.body)).toBe(true);
      else{
        await expect(search).toBeFocused();
        await expect(search).toBeInViewport();
      }
    }finally{release();}
  });
}

for (const [width,height] of [[320,568],[390,844],[1440,900]]) {
  test('Q2a · distinct Home destinations, keyboard activation and return at '+width,async({page})=>{
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width,height});
    await page.goto(site);
    const jump=destination(page,'#explorer-results');
    await expect(jump).toBeVisible();
    await page.evaluate(()=>document.fonts.ready);
    for(const href of ['/sandbox','/studio?new=1','/studio?import=1','#explorer-results','/explore']) {
      const link=destination(page,href);
      await expect(link).toHaveCount(1);
      const box=await link.boundingBox();
      expect(box.height,href).toBeGreaterThanOrEqual(44);
      expect(box.y+box.height,href).toBeLessThanOrEqual(height);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x+box.width).toBeLessThanOrEqual(width+.5);
    }
    await jump.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#explorer-results')).toBeFocused();
    await expect(page.getByRole('searchbox').first()).toBeInViewport();
    for(const href of ['/studio?new=1','/studio?import=1']) {
      const link=destination(page,href);
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL(site+'/');
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
    }
    const directory=destination(page,'/explore');
    await directory.click();
    await expect(page).toHaveURL(site+'/explore');
    await expect(page.getByRole('searchbox').first()).toBeVisible();
    await page.goBack();
    await expect(directory).toBeFocused();
    await expect(directory).toBeInViewport();
    await destination(page,'/sandbox').click();
    await expect(page.getByTestId('build-editor-input')).toBeVisible();
  });
}

test('Q2b · cancel, corrupt import and a single valid import during slow reads',async({page})=>{
  let resume;
  const gate=new Promise(resolve=>{resume=resolve;});
  let waiting=0;
  await page.route(/\/(?:api|dag-api)\//,async route=>{waiting++;await gate;await route.fallback();});
  try {
    await page.setViewportSize({width:390,height:844});
    await page.goto(site);
    const link=destination(page,'/studio?import=1');
    await link.click();
    const modal=page.getByRole('dialog',{name:'Import project'});
    await modal.getByRole('button',{name:'Cancel'}).click();
    await expect(link).toBeFocused();
    await link.click();
    const send=async text=>{
      await modal.locator('input[type=file]').setInputFiles({name:'project.json',mimeType:'application/json',buffer:Buffer.from(text)});
      await modal.getByRole('button',{name:'Import copy'}).click();
    };
    await send('{');
    await expect(modal.getByRole('alert')).toBeVisible();
    await send(exportDesign(blankDesign('Blue hour')));
    await expect(page.getByLabel('Project name')).toHaveValue('Blue hour');
    expect(waiting).toBeGreaterThan(0);
    await page.goBack();
    await expect(link).toBeFocused();
    resume();
    await expect(link).toBeInViewport();
    await page.goto(site+'/studio?pick=1');
    await expect(page.getByRole('link',{name:/Blue hour/})).toHaveCount(1);
    await expect(page.getByRole('link',{name:/Untitled design/})).toHaveCount(0);
  } finally { resume(); }
});

test.describe('Native tab navigation',()=>{
  test.use({nativeTabs:true});
  test('Q2a · native new tab preserves the current search and opens the import deep link', async ({page,context,browserName,testOrigin})=>{
    await page.goto(testOrigin);
    const search=page.getByRole('searchbox').first();
    await search.fill('blue hour');
    const link=destination(page,'/studio?import=1');
    await link.scrollIntoViewIfNeeded();
    const opener=page.url();
    const [tab]=await Promise.all([
      context.waitForEvent('page',{timeout:6000}),
      link.click(browserName==='webkit'?{modifiers:['ControlOrMeta']}:{button:'middle'}),
    ]);
    try {
      await expect(tab).toHaveURL(testOrigin+'/studio?import=1');
      await expect(tab.getByRole('dialog')).toBeVisible();
      await tab.keyboard.press('Escape');
      await expect(tab.getByRole('dialog')).toHaveCount(0);
      await expect(tab).toHaveURL(testOrigin+'/studio?pick=1');
    } finally { await tab.close(); }
    await expect(page).toHaveURL(opener);
    await expect(search).toHaveValue('blue hour');
    await expect(link).toBeInViewport();
    await link.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(opener);
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    await expect(search).toHaveValue('blue hour');
  });
});
