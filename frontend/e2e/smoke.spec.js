import { test, expect, site } from './isolated.js';

test('P1a · a visitor can start a local design or import a project without connecting', async ({page}) => {
  await page.setViewportSize({width:320,height:844});
  await page.goto(site);
  const links = page.getByRole('navigation', {name:'Project shortcuts'});
  for (const [label, url] of [['Start blank','/studio?new=1'],['import a project','/studio?import=1'],['Explore events','/explore']]) {
    const action = links.getByRole('link',{name:label});
    await expect(action).toHaveAttribute('href',url);
    await expect(action).toBeInViewport();
    await action.click();
    await expect(page).toHaveURL(site+url);
    if (url === '/explore') await expect(page.getByRole('searchbox').first()).toBeVisible();
    else await expect(page.getByRole('dialog',{name:url.includes('new=')?'New project':'Import project'})).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(site+'/');
  }
});

test('P1a · a 320 px visitor can edit and reopen a blank project from Home without a wallet',async({page})=>{
  const dialogs=[],popups=[];
  page.on('dialog',async dialog=>{dialogs.push(dialog.type());await dialog.dismiss();});
  page.on('popup',popup=>popups.push(popup.url()));
  const fits=async locator=>{
    await expect(locator).toBeVisible();
    await expect.poll(()=>locator.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth+0.5 && el.scrollWidth<=el.clientWidth+1 &&
        document.documentElement.scrollWidth<=innerWidth;
    })).toBe(true);
  };
  await page.setViewportSize({width:320,height:844});
  await page.goto(site);
  const start=page.getByRole('navigation',{name:'Project shortcuts'}).getByRole('link',{name:'Start blank'});
  await fits(start);
  await start.click();
  const dialog=page.getByRole('dialog',{name:'New project'});
  await fits(dialog);
  const create=dialog.getByRole('button',{name:'Create project'});
  await fits(create);
  await create.click();
  await expect(page).toHaveURL(/\/studio\/w\/local-[a-f0-9]{32}$/);
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  const code=page.locator('.local-tabs').getByRole('button',{name:'Code',exact:true});
  await fits(code);
  await code.click();
  const input=page.getByLabel('Code of index.html',{exact:true});
  await expect(input).toBeEditable();
  const scroller=page.locator('.local-studio .cm-scroller');
  await fits(scroller);
  await input.click();
  await page.keyboard.press('ControlOrMeta+a');
  const text='<h1>My first local project</h1><!--'+'a'.repeat(90)+'-->';
  await page.keyboard.insertText(text);
  await expect(input).toHaveText(text);
  await fits(scroller);
  await expect(page.getByText('Saved in this browser',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  await code.click();
  await expect(input).toHaveText(text);
  await fits(scroller);
  await input.focus();
  const comment=input.locator('.cm-activeLine span').filter({hasText:'<!--'});
  await expect(comment).toHaveCount(1);
  // Composite the active-line tint over the actual editor surface.
  const contrast=await comment.evaluate(el=>{
    const rgba=value=>value.match(/[0-9.]+/g).map(Number);
    const luminance=rgb=>rgb.slice(0,3).reduce((total,channel,index)=>{
      const x=channel/255;
      return total+[0.2126,0.7152,0.0722][index]*(x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
    },0);
    const layers=[];
    for (let parent=el;parent;parent=parent.parentElement) {
      const color=rgba(getComputedStyle(parent).backgroundColor);
      layers.unshift(color);
      if ((color[3]??1)===1) break;
    }
    const surface=layers.reduce((bg,color)=>{
      const alpha=color[3]??1;
      return bg.map((c,i)=>c*(1-alpha)+color[i]*alpha);
    },[255,255,255]);
    return (luminance(rgba(getComputedStyle(el).color))+0.05)/(luminance(surface)+0.05);
  });
  expect.soft(contrast).toBeGreaterThanOrEqual(4.5);
  await expect.soft(input).toHaveAccessibleDescription(/Escape, then Tab/i,{timeout:1000});
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button',{name:'Add asset'})).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([...dialogs,...popups]).toEqual([]);
});

test('P1b · reduced motion keeps Home usable during a held chain read and a missing balance',async({page})=>{
  const id='a'.repeat(64);
  const removed={success:true,removed:[]};
  const bundle={ok:true,projects:[{id,created_at:1780000000,record:{name:'Open challenge',kind:{title:'Game',action:'Open'}}}],
    removed,instances:{[id]:{ok:true,project:id,node_read:false,instances:[]}}};
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let waiting=0;
  await page.route(site+'/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=='GET')return route.fallback();
    if(path==='/api/explore/bundle')return route.fulfill({json:bundle});
    if(path==='/api/explore/removed-pages')return route.fulfill({json:removed});
    if(path==='/api/covenants'||path==='/api/status'){
      waiting++;
      try{await gate;}finally{waiting--;}
    }
    return route.fallback();
  });
  const quiet=async()=>{
    await expect(page.getByRole('button',{name:'Continue the live BlockDAG'})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.getAnimations().filter(a=>
      a.playState==='running'&&a.effect?.getTiming().iterations===Infinity).length)).toBe(0);
    await expect(page.locator('body')).not.toContainText(/(?:^|[^\d.])0(?:\.0+)?\s*(?:KAS|sompi)\b/i);
  };
  await page.setViewportSize({width:320,height:844});
  await page.emulateMedia({reducedMotion:'reduce'});
  try {
    await page.goto(site,{waitUntil:'domcontentloaded'});
    await expect.poll(()=>waiting).toBeGreaterThan(0);
    await expect(page.locator('.ev-count')).toHaveText('Loading listings');
    await quiet();
    await page.getByRole('button',{name:'Open menu'}).click();
    await expect(page.getByRole('link',{name:'Pricing',exact:true}).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button',{name:'Open menu'})).toBeVisible();
    expect(waiting).toBeGreaterThan(0);
  } finally {release();}
  const card=page.locator('.ev-dir-card').filter({hasText:'Open challenge'});
  await expect(card).toContainText('Balance unavailable');
  await expect(card).toContainText('Status unavailable');
  await quiet();
  await page.getByRole('navigation',{name:'Project shortcuts'}).getByRole('link',{name:'Explore events'}).click();
  await expect(page).toHaveURL(site+'/explore');
  await expect(page.getByRole('searchbox').first()).toBeVisible();
});

test('A6a · opening the editor from the legacy entry needs no wallet', async ({page}) => {
  await page.goto(site+'/sandbox');
  await expect(page.getByTestId('build-editor-input').first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/build');
  await expect(page.locator('nav.site-header a[href="/studio"]').first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('A5b · check an old receipt after reload without another dispatch', async ({page}) => {
  const id = 'b'.repeat(64), parent = 'a'.repeat(64);
  const key = 'covex.mainnet.outpoints.v2';
  const receipt = {id, spent:[parent+':0'], createdAt:Date.now()-86401000, until:null};
  const calls = [];
  await page.route('https://api.kaspa.org/transactions/**', async route => {
    const req = route.request();
    const headers=await req.allHeaders();
    calls.push([req.method(),req.url(),headers.referer,headers.cookie,headers.authorization]);
    if (calls.length === 1) return route.abort();
    const body=JSON.stringify({ transaction_id:id, is_accepted:true,
      inputs:[{previous_outpoint_hash:parent, previous_outpoint_index:calls.length === 2 ? 1 : 0}] });
    if (calls.length === 3) return route.fulfill({ contentType:'application/json',
      body:body.replace('{','{"is_accepted":false,') });
    if (calls.length === 4) return route.fulfill({ contentType:'application/json',
      body:body.replace('{','{"txId":"'+parent+'",') });
    return route.fulfill({ contentType:'application/json',status:calls.length === 5 ? 206 : 200,
      body:body.replace('"previous_outpoint_index":','"sequence":18446744073709551615,"previous_outpoint_index":') });
  });
  await page.goto(site+'/activity');
  await page.evaluate(({key,receipt})=>localStorage.setItem(key,JSON.stringify([receipt])),{key,receipt});
  await page.reload();
  await page.setViewportSize({width:320,height:780});
  const show = page.getByRole('button',{name:'Show device receipts'});
  await expect(show).toBeVisible();
  await expect(page.getByText(id,{exact:true})).toHaveCount(0);
  await show.click();
  await expect(page.getByText(id,{exact:true})).toBeVisible();
  await expect(page.getByText(/api.kaspa.org/)).toBeVisible();
  expect(calls).toHaveLength(0);
  const saved = page.getByRole('link',{name:'Save ID'});
  const data = await saved.getAttribute('href');
  expect(JSON.parse(decodeURIComponent(data.split(',')[1]))).toEqual({network:'mainnet',transactionId:id,recordedAt:receipt.createdAt});
  const check = page.getByRole('button',{name:'Check transaction',exact:true});
  for (let i=0; i<5; i++) {
    await check.click();
    await expect(page.getByText(/Still unresolved/)).toBeVisible();
    expect(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key)).toEqual([receipt]);
    expect(calls).toHaveLength(i+1);
    await page.reload();
    await show.click();
  }
  await check.click();
  await expect(page.getByText(/Indexed as accepted/)).toBeVisible();
  await expect(check).toHaveCount(0);
  expect(await page.evaluate(k=>JSON.parse(localStorage.getItem(k))[0].until,key)).toBeGreaterThan(Date.now());
  expect(calls).toEqual(Array(6).fill(['GET','https://api.kaspa.org/transactions/'+id+'?inputs=true&outputs=true',undefined,undefined,undefined]));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.reload();
  await show.click();
  await expect(page.getByText(/No unresolved receipts/)).toBeVisible();
});

test('D2 · corrupt local history is never presented as empty', async ({page}) => {
  await page.goto(site+'/activity');
  await page.evaluate(()=>localStorage.setItem('covex.mainnet.outpoints.v2','['));
  await page.getByRole('button',{name:'Show device receipts'}).click();
  await expect(page.getByText(/Cannot verify the payment journal/)).toBeVisible();
  await expect(page.getByText(/No unresolved receipts/)).toHaveCount(0);
});

test('P1a · a late browser scroll on Back keeps the home project shortcuts in reach',async({page})=>{
  await page.setViewportSize({width:320,height:844});
  await page.goto(site);
  const links=page.getByRole('navigation',{name:'Project shortcuts'});
  const start=links.getByRole('link',{name:'Start blank'});
  const next=links.getByRole('link',{name:'import a project'});
  await expect(start).toBeInViewport();
  await page.evaluate(()=>window.scrollTo({top:96,behavior:'instant'}));
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(96);
  await start.click();
  await expect(page.getByRole('dialog',{name:'New project'})).toBeVisible();
  // WebKit can apply an offset after the new history entry has painted.
  // Force the ordering that left the user looking at the results footer.
  await page.evaluate(()=>{
    window.addEventListener('popstate',()=>{
      const jump=()=>{
        if(!document.querySelector('.project-shortcuts'))return requestAnimationFrame(jump);
        scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'});
        window.lateOffset=scrollY;
      };
      requestAnimationFrame(jump);
    },{once:true});
  });
  await page.goBack();
  await expect(page).toHaveURL(site+'/');
  await expect.poll(()=>page.evaluate(()=>window.lateOffset)).toBeGreaterThan(650);
  await expect(next).toBeInViewport();
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(96);
  await next.click();
  await expect(page.getByRole('dialog',{name:'Import project'})).toBeVisible();
  await page.goBack();
  await expect(next).toBeInViewport();
  await page.keyboard.press('End');
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(650);
  await expect(next).not.toBeInViewport();
});
