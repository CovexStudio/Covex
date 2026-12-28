import {test, expect, site} from './isolated.js';
import {registerEventInspection} from './visualEvents.js';

// The sandboxed creator frame cannot expose the serviceWorker getter. The
// block init script reads that getter before navigation. Refuse the actual
// worker files instead, within the same intercepted, network-free fixture.
test.use({serviceWorkers:'allow'});
const eventId = '7'.repeat(64);
const eventUrl = '/studio/c/'+eventId;
const selector = '[data-covex-details-control]:visible';

async function fixture(page) {
  await page.addInitScript(() => {
    if (self === top && "serviceWorker" in navigator) {
      navigator.serviceWorker.register = async () => { throw new DOMException("Offline fixture", "SecurityError"); };
    }
  });
  const reads = new Map([
    ['/api/platform/projects/'+eventId,{project:{id:eventId,record:{name:'North Ridge',roots:[],contracts:[],steps:[]},
      ui:{review:'passed',version:1,entry:'index.html'}}}],
    ['/api/platform/projects/'+eventId+'/instances',{instances:[],children:[],total:0}],
    ['/api/paid-status',{status:'free',highest_tier:null,validity_secs:1468800}],
    ['/api/tiers',{currency:'KAS',on_sale:true,tiers:[
      {name:'EXPLORER',currency:'KAS',price_kas:0},
      ...['BUILDER','PRO','MAX'].map((name,i)=>({name,currency:'KAS',
        price_kas_exact:String(100*(i+1))+'.00000001',price_sompi_exact:String(10000000000n*BigInt(i+1)+1n)})),
    ]}],
  ]);
  await page.route(site+'/**',route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(req.method()!=='GET')return route.fallback();
    if(req.resourceType()==='serviceworker'||/^\/(sw|service-worker)\.js$/.test(path))return route.abort();
    if(reads.has(path))return route.fulfill({json:reads.get(path)});
    if(path==='/api/site-bundle/'+eventId+'/1/index.html')return route.fulfill({
      contentType:'text/html', body:'<!doctype html><style>html{overflow-y:scroll;color-scheme:dark}body{margin:0;padding:24px;min-height:1800px;font:18px system-ui}button{float:right;min-height:44px}</style><button>Event rules</button>North Ridge',
    });
    return route.fallback();
  });
}

async function settle(page,path) {
  await page.goto(site+path);
  if(path===eventUrl)await page.frameLocator('.ps-frame').getByRole('button',{name:'Event rules'}).waitFor();
  if(path==='/pricing')await page.locator('[data-cx-tier="MAX"] [data-plan-amount]').waitFor();
  await page.locator(selector).first().waitFor();
  await page.evaluate(async()=>{ await document.fonts.ready; await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))); });
}

async function controlIssues(page,{scrolled=false}={}) {
  const targets=page.locator(selector);
  if(await targets.count()!==1)return ['count'];
  return targets.evaluate((el,scrolled)=>{
    const problems=[];
    const b=el.getBoundingClientRect();
    const root=document.documentElement;
    if(el.getAttribute('aria-label')!=='Details'||!el.querySelector('svg[aria-hidden="true"]'))problems.push('identity');
    if(b.width<44||b.height<44)problems.push('target');
    if(b.top<12 || b.right>root.clientLeft+root.clientWidth-12 || b.left<root.clientLeft ||
       b.bottom>root.clientHeight)problems.push('edge');
    if(root.scrollWidth>root.clientWidth+1)problems.push('document overflow');
    let fixed=false;
    for(let n=el.parentElement; n && n!==root; n=n.parentElement) {
      const css=getComputedStyle(n), r=n.getBoundingClientRect();
      // A viewport-fixed editor escapes its old document scroller. Resume
      // ancestor clipping at the first fixed-position containing block.
      if(fixed) {
        const contains=css.transform!=='none'||css.filter!=='none'||css.perspective!=='none'||
          /layout|paint|strict|content/.test(css.contain)||/transform|filter|perspective/.test(css.willChange);
        if(!contains)continue;
      }
      fixed=css.position==='fixed';
      const l=r.left+n.clientLeft, t=r.top+n.clientTop;
      if(css.overflowX!=='visible'&&(b.left-4<l||b.right+4>l+n.clientWidth)) problems.push('clip-x');
      if(css.overflowY!=='visible'&&(b.top-4<t||b.bottom+4>t+n.clientHeight)) problems.push('clip-y');
    }
    const frame=document.querySelector('iframe.ps-frame')?.getBoundingClientRect();
    if(frame && b.bottom>frame.top && b.top<frame.bottom && b.right>frame.left && b.left<frame.right) {
      // Only a scrolled document can run underneath the opaque host row.
      // Keep all edge hit tests below, including in this scroll state.
      const nav=el.closest('nav.site-header');
      const fill=nav && getComputedStyle(nav,'::before');
      if(!scrolled || !window.scrollY || !nav || getComputedStyle(nav).position!=='fixed' ||
         root.dataset.headerScrolled!=='1' || fill.backgroundColor!=='rgb(0, 0, 0)' ||
         fill.opacity!=='1' || parseFloat(fill.height)<b.bottom)problems.push('creator overlap');
    }
    for(const [x,y] of [[.5,.5],[.09,.5],[.91,.5],[.5,.09],[.5,.91]]) {
      const hit=document.elementFromPoint(b.left+b.width*x,b.top+b.height*y);
      if(!el.contains(hit))problems.push('obscured');
    }
    return problems;
  },scrolled);
}

async function priceIssues(page) {
  return page.locator('.pricing-tier-card').evaluateAll(cards=>{
    const problems=[], expected=[['Free','eye'],['Builder','terminal'],['PRO','star'],['MAX','crown']];
    if(cards.length!==expected.length)return ['count'];
    const strokes=new Set();
    cards.forEach((card,i)=>{
      const [name,icon]=expected[i], heads=card.querySelectorAll('h3');
      const h=heads[0], icons=h?.querySelectorAll('svg')||[];
      const first=card.innerText.split('\n').map(s=>s.trim().toLowerCase());
      if(heads.length!==1||h.textContent.trim()!==name||first.filter(s=>s===name.toLowerCase()).length!==1)problems.push('name');
      if(icons.length!==1||!icons[0].classList.contains('lucide-'+icon)) {problems.push('glyph');return;}
      const svg=icons[0], rect=svg.getBoundingClientRect(), css=getComputedStyle(svg);
      if(svg.getAttribute('aria-hidden')!=='true'||rect.width<22||rect.width>26||rect.height!==rect.width||
        css.visibility!=='visible'||Number(css.opacity)===0)problems.push('glyph');
      for(const path of svg.children) {
        const paint=getComputedStyle(path);
        if(paint.stroke!==css.color||paint.stroke==='none'||paint.display==='none'||
          Number(paint.strokeOpacity)===0||paint.visibility!=='visible')problems.push('paint');
        strokes.add(paint.stroke);
      }
      for(const item of [card,h])for(const side of ['::before','::after']){
        if(getComputedStyle(item,side).content.toLowerCase().includes(name.toLowerCase()))problems.push('name');
      }
    });
    if(strokes.size!==4)problems.push('palette');
    return problems;
  });
}

async function exercise(page, touch=false) {
  const button=page.locator(selector);
  await expect(button).toHaveAccessibleName('Details');
  await expect(button).toHaveAttribute('aria-expanded','false');
  const dialog=page.getByRole('dialog',{name:'Details',exact:true});
  for(const key of [touch?'tap':'click','Enter','Space']){
    const scroll=await page.evaluate(()=>window.scrollY);
    if(key==='tap')await button.tap();
    else if(key==='click')await button.click();
    else await button.press(key);
    await expect(dialog).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded','true');
    expect(await button.evaluate(b=>document.getElementById(b.getAttribute('aria-controls'))?.getAttribute('role'))).toBe('dialog');
    await expect(page.locator('#root')).toHaveAttribute('inert','');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(el=>document.activeElement===el && !!el.shadowRoot.activeElement)).toBe(true);
    if(key==='Space')await dialog.getByRole('button',{name:'Close details'}).click();
    else await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await page.evaluate(()=>window.scrollY)).toBe(scroll);
    await expect(page.locator('[data-covex-details-host]')).toHaveCount(1);
    await expect(page.locator('html.cxd-lock, #root[inert]')).toHaveCount(0);
  }
}

for(const width of [390,768,1440,1920])test('VI Details and plan headers '+width,async ({page},info)=>{
  test.setTimeout(60000);
  await fixture(page);
  await page.setViewportSize({width,height:width<600?844:900});
  for(const path of [eventUrl,'/pricing']) {
    await settle(page,path);
    await page.screenshot({path:info.outputPath(path===eventUrl?'event.png':'plans.png')});
    expect(await controlIssues(page)).toEqual([]);
    if(path==='/pricing')expect(await priceIssues(page)).toEqual([]);
    await exercise(page);
  }
  await page.locator(selector).click();
  await page.getByRole('dialog',{name:'Details'}).getByRole('link',{name:'Read the guide'}).click();
  await expect(page).toHaveURL(site+'/readme');
  await page.locator(selector).click();
  await expect(page.getByRole('dialog',{name:'Details'})).toContainText('Product guide');
});

test('VI the visual checks reject four independent regressions',async({page})=>{
  await fixture(page);
  await settle(page,'/pricing');
  const button=page.locator(selector);
  expect(await controlIssues(page)).toEqual([]);
  expect(await priceIssues(page)).toEqual([]);
  // A real transform transition may still be at the original position on
  // the first frame. Prove the mutation actually moved and then reset it.
  const right=()=>button.evaluate(el=>el.getBoundingClientRect().right);
  const original=await right();
  await button.evaluate(el=>{el.style.transform='translateX(40px)';});
  await expect.poll(right).toBeCloseTo(original+40,1);
  expect(await controlIssues(page)).toContain('edge');
  await button.evaluate(el=>el.style.removeProperty('transform'));
  await expect.poll(right).toBeCloseTo(original,1);
  expect(await controlIssues(page)).toEqual([]);
  await button.evaluate(el=>{
    const b=el.getBoundingClientRect(),block=document.createElement('div');
    block.id='fixture-edge';
    Object.assign(block.style,{position:'fixed',top:b.top+'px',left:(b.right-8)+'px',width:'8px',height:b.height+'px',zIndex:'9999'});
    document.body.append(block);
  });
  expect(await controlIssues(page)).toContain('obscured');
  await page.locator('#fixture-edge').evaluate(el=>el.remove());
  await page.locator('.plan-name svg').first().evaluate(el=>el.remove());
  expect(await priceIssues(page)).toContain('glyph');
  await page.locator('.plan-name').last().evaluate(el=>{el.after(el.cloneNode(true));});
  expect(await priceIssues(page)).toContain('name');
  await page.reload();
  await page.locator('[data-cx-tier="MAX"] [data-plan-amount]').waitFor();
  expect(await controlIssues(page)).toEqual([]);
  expect(await priceIssues(page)).toEqual([]);
});

test('VI delayed event keeps the requested dialog and its keyboard owner',async({page})=>{
  test.setTimeout(45000);
  await fixture(page);
  for(const suffix of ['?details','#details','?tab=terminal']){
    let release;
    const pending=new Promise(resolve=>{release=resolve;});
    await page.route(site+'/api/platform/projects/'+eventId,async r=>{await pending;await r.fallback();},{times:1});
    await page.goto(site+eventUrl+suffix,{waitUntil:'domcontentloaded'});
    await page.locator(selector).waitFor();
    release();
    await page.frameLocator('.ps-frame').getByRole('button',{name:'Event rules'}).waitFor();
    const host=page.locator('[data-covex-details-host]');
    await expect(host).toHaveAttribute('role','dialog');
    await expect(host).toHaveAttribute('aria-modal','true');
    await expect(page.locator('html.cxd-lock #root[inert]')).toHaveCount(1);
    const lateAction=page.locator('#late-workspace');
    await page.evaluate(()=>document.body.append(Object.assign(document.createElement('button'),{id:'late-workspace',textContent:'Editor'})));
    await expect(lateAction).toHaveAttribute('inert','');
    await lateAction.evaluate(el=>el.focus());
    expect(await host.evaluate(el=>document.activeElement===el && !!el.shadowRoot.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(lateAction).not.toHaveAttribute('inert','');
    await lateAction.evaluate(el=>el.remove());
    await expect(page.locator(selector)).toBeFocused();
  }
});

test('VI event prompts stay visible above the sheet and restore its focus',async({page})=>{
  await fixture(page);
  await settle(page,eventUrl);
  await page.locator(selector).click();
  const host=page.locator('[data-covex-details-host]');
  await expect(host).toHaveAttribute('role','dialog');
  await host.getByRole('button',{name:'Close details'}).focus();
  await page.frameLocator('.ps-frame').locator('body').evaluate(()=>{
    parent.postMessage({cvx:1,id:'fixture-47',method:'ui.modal',params:{title:'Test prompt',text:'Local fixture',ok:'Continue',cancel:'Cancel'}},'*');
  });
  const prompt=page.getByRole('dialog',{name:'Test prompt'});
  await expect(prompt).toBeVisible();
  expect(await prompt.evaluate(el=>el.contains(document.elementFromPoint(innerWidth/2,innerHeight/2)))).toBe(true);
  await expect(host).toHaveAttribute('inert','');
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(host.getByRole('button',{name:'Close details'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator(selector)).toBeFocused();
});

test('VI the smallest header retains the Covex mark and full targets',async({page},info)=>{
  await fixture(page);
  await page.setViewportSize({width:320,height:568});
  await settle(page,'/pricing');
  const home=page.getByRole('link',{name:'Covex home',exact:true}).first();
  const stats=await home.evaluate(node=>[node.parentNode,node,...node.querySelectorAll('span,img,svg'),...node.parentNode.querySelectorAll('.site-header-tools,.cx-details-slot')].map(e=>{
    const {x,y,width,height}=e.getBoundingClientRect();
    const s=getComputedStyle(e);
    return {tag:e.tagName,cls:e.className,x,y,width,height,display:s.display,flex:s.flex,min:s.minWidth,ratio:s.aspectRatio,loaded:e.naturalWidth};
  }));
  await page.screenshot({path:info.outputPath('small.png')});
  expect(stats[1].width,JSON.stringify(stats)).toBeGreaterThanOrEqual(44);
  const mark=stats.find(e=>e.tag==='IMG'&&e.width>=24&&e.height>=24);
  expect(mark,JSON.stringify(stats)).toBeTruthy();
  expect(mark.loaded).toBeGreaterThan(0);
  expect(stats.at(-2).x).toBeGreaterThanOrEqual(stats[1].x+stats[1].width);
  expect(await controlIssues(page)).toEqual([]);
});

test('VI section navigation uses the available sheet and follows the keyboard',async({page})=>{
  await fixture(page);
  await page.setViewportSize({width:320,height:568});
  await settle(page,eventUrl);
  await page.locator(selector).click();
  const toc=page.locator('.ed-toc');
  await toc.waitFor();
  expect(await toc.evaluate(el=>el.closest('.cxd-body').clientWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  const links=toc.locator('.ed-toc-link');
  expect(await links.count()).toBeGreaterThan(3);
  await links.first().focus();
  for(let i=1;i<await links.count();i++){
    await page.keyboard.press('Tab');
    await expect(links.nth(i)).toBeFocused();
    await expect.poll(()=>links.nth(i).evaluate(el=>{
      const a=el.getBoundingClientRect(), b=el.closest('.ed-toc').getBoundingClientRect();
      return a.left>=b.left+4 && a.right<=b.right-4;
    })).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator(selector)).toBeFocused();
});

for(const width of [320,390,1280])for(const app of ['Build','Studio']){
  test.describe(app+' focus view '+width,()=>{
    test.use({hasTouch:width<600});
    test('VI editing retains one reachable inspector',async({page},info)=>{
      await fixture(page);
      await page.setViewportSize({width,height:width<600?844:900});
      const build=app==='Build';
      await page.goto(site+(build?'/build':'/studio?new=1'));
      if(!build)await page.getByRole('button',{name:'Create project',exact:true}).click();
      const workspace=page.locator(build?'#build-desk':'[data-testid="ide-canvas"]');
      await workspace.waitFor();
      const tools=workspace.locator(build?'.bd-bar':'.cvs-bar');
      if(!build && width<600)await tools.getByRole('button',{name:'View',exact:true}).click();
      await tools.getByRole('button',{name:'Full screen',exact:true}).click();
      const expanded=build?'data-expanded':'data-focus';
      await expect(workspace).toHaveAttribute(expanded,'true');
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:info.outputPath('expanded.png')});
      const geometry=await page.locator(selector).evaluate(el=>{
        const boxes=[];
        for (let n=el;n;n=n.parentElement) {
          const {x,y,width,height}=n.getBoundingClientRect(),css=getComputedStyle(n);
          boxes.push([n.className,x,y,width,height,n.clientWidth,n.clientHeight,css.position,css.overflow,css.padding]);
        }
        return [innerWidth,innerHeight,...boxes];
      });
      await info.attach('expanded-geometry',{body:JSON.stringify(geometry),contentType:'application/json'});
      expect(await controlIssues(page)).toEqual([]);
      if(!build && width===1280){
        const groups=await tools.locator('.cvs-view-options').evaluate(row=>[...row.children].map(node=>{
          const {top,height}=node.getBoundingClientRect();
          return top+height/2;
        }));
        expect(groups.length).toBeGreaterThan(3);
        expect(Math.max(...groups)-Math.min(...groups),'Pan, zoom and properties share a row').toBeLessThan(2);
        const area=await page.locator(selector).boundingBox();
        expect(area.y,'Details stays on the first row').toBeLessThan(44);
      }
      if(!build && width<600){
        const bounds=await tools.locator(':scope > .cvs-seg button, :scope > .cvs-tool, :scope > .cvs-view, :scope > .cx-workspace-slot button').evaluateAll(nodes=>
          nodes.map(node=>{const {x,right}=node.getBoundingClientRect();return [x,right];}));
        expect(bounds.length).toBe(6);
        for(const [left,right] of bounds)expect(right-left).toBeGreaterThanOrEqual(44);
        for(let i=1;i<bounds.length;i++)expect(bounds[i][0],JSON.stringify(bounds)).toBeGreaterThanOrEqual(bounds[i-1][1]);
      }
      await exercise(page,width<600);
      await expect(workspace).toHaveAttribute(expanded,'true');
      await page.locator(selector).click();
      const sheet=page.getByRole('dialog',{name:'Details',exact:true});
      await expect(sheet).toContainText(build?'Compile':'Design');
      await page.screenshot({path:info.outputPath('inspect.png')});
      await page.keyboard.press('Escape');
      await tools.getByRole('button',{name:'Exit full screen'}).click();
      await expect(workspace).toHaveAttribute(expanded,'false');
      expect(await controlIssues(page)).toEqual([]);
      await page.locator(selector).click();
      await expect(sheet).toContainText(build?'Compile':'Saved in this browser');
    });
  });
}

registerEventInspection({test,expect,site,fixture,eventId,eventUrl,selector,controlIssues});

if(process.env.COVEX_VISUAL_ROUTES==='1'){
  const {registerVisualRoutes}=await import('./visualRoutes.js');
  registerVisualRoutes({test,expect,site,fixture,controlIssues,selector});
}

test('VI retry remains readable when the contract theme has not loaded',async({page},info)=>{
  await fixture(page);
  let queries=0;
  await page.route(site+'/api/events/templates',route=>{
    queries++;
    return route.fulfill({status:503,json:{success:false}});
  });
  await page.goto(site+'/studio/c/connect4');
  await page.locator(selector).click();
  const panel=page.getByRole('dialog',{name:'Details',exact:true});
  const again=panel.getByRole('button',{name:'Check again'});
  await expect(again).toBeVisible();
  await page.screenshot({path:info.outputPath('failed.png')});
  const contrast=await again.evaluate(button=>{
    const css=getComputedStyle(button);
    const luminance=color=>{
      const channels=color.match(/[\d.]+/g).map(Number);
      if(channels.length!==3)return null;
      const [r,g,b]=channels.map(value=>{
        const c=value/255;
        return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
      });
      return .2126*r+.7152*g+.0722*b;
    };
    const a=luminance(css.color), b=luminance(css.backgroundColor);
    if(a===null || b===null || Number(css.opacity)!==1)return 0;
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  });
  expect(contrast,'opaque retry action with readable text').toBeGreaterThanOrEqual(4.5);
  const before=queries;
  await again.click();
  await expect.poll(()=>queries).toBeGreaterThan(before);
  await page.keyboard.press('Escape');
  await expect(page.locator(selector)).toBeFocused();
});

// Use actual foreground and ancestor backgrounds for solid-color preview
// panels. Gradients or image backgrounds require their own pixel inspection.
function previewContrast(root){
  const rgb=color=>color.match(/[\d.]+/g).map(Number);
  const over=(ink,base)=>{
    const a=ink[3]??1;
    return base.map((v,i)=>ink[i]*a+v*(1-a));
  };
  const Y=channels=>channels.map(n=>n/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
    .reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
  const unreadable=[];
  for(const node of root.querySelectorAll('*')){
    const text=[...node.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim();
    if(!text || !node.getClientRects().length)continue;
    const parents=[];
    for(let n=node;n;n=n.parentElement)parents.unshift(getComputedStyle(n));
    const bg=parents.reduce((c,style)=>over(rgb(style.backgroundColor),c),[255,255,255]);
    const ink=rgb(getComputedStyle(node).color);
    ink[3]=(ink[3]??1)*parents.reduce((a,p)=>a*Number(p.opacity),1);
    const a=Y(over(ink,bg)),b=Y(bg);
    const ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    if(!(ratio>=4.5))unreadable.push([text.slice(0,40),ratio]);
  }
  return unreadable;
}

for(const framed of [false,true])test('VI light covenant preview '+(framed?'embedded':'standalone'),async({page},info)=>{
  await fixture(page);
  await page.setViewportSize({width:320,height:680});
  const path='/embed/covenant/'+eventId+'?theme=light';
  const address='kaspa:'+'q'.repeat(61);
  await page.route(site+'/api/covenants/'+eventId+'**',route=>route.fulfill({json:{covenant:{
    tx_id:eventId,name:'North Ridge',address,current_balance_kas:1e-8,balance_checked_at:1900000000,
    funding_state:'funded',enforcement_reality:'on-chain',
  }}}));
  await page.route(site+'/api/terminal-config/'+eventId,route=>route.fulfill({json:{config:{}}}));
  await page.route(site+'/preview-container',route=>route.fulfill({
    contentType:'text/html',body:'<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe src="'+path+'"></iframe>',
  }));
  await page.goto(site+(framed?'/preview-container':path));
  const owner=framed?page.frameLocator('iframe'):page;
  const preview=owner.locator('[data-covenant-preview="ok"]');
  await expect(preview).toBeVisible();
  await preview.evaluate(async()=>document.fonts.ready);
  await expect(preview.locator('[data-preview-kas]')).toHaveText('0.00000001');
  await expect(owner.locator(selector)).toHaveCount(framed?0:1);
  await page.screenshot({path:info.outputPath('preview.png')});
  expect(await preview.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await preview.evaluate(previewContrast)).toEqual([]);
});

if(process.env.COVEX_VISUAL_ROUTES==='1'){
  const {registerVisualChat}=await import('./visualChat.js');
  registerVisualChat({test,expect,site,fixture,eventId,eventUrl,selector});
}
