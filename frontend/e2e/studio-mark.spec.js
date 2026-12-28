import { test, expect, site } from './isolated.js';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const header = page => page.locator('nav.site-header');
const menu = page => header(page).locator('.site-header-menu');
const current = page => header(page).locator('a[aria-current="page"]:visible');

async function peerLinks(page, path) {
  const links = header(page).locator('a:not(.site-logo):is([href="/"],[href="/build"],[href="/studio"]):visible');
  await expect(links).toHaveText(['Explore', 'Build', 'Studio']);
  await expect(current(page)).toHaveCount(1);
  await expect(current(page)).toHaveAttribute('href', path);
  await expect(links.locator('svg,img')).toHaveCount(0);
  const metrics = await links.evaluateAll(nodes => nodes.map(node => {
    const s = getComputedStyle(node), box = node.getBoundingClientRect();
    return {
      font: [s.fontFamily, s.fontSize, s.fontWeight, s.lineHeight, s.letterSpacing],
      padding: [s.paddingInlineStart, s.paddingInlineEnd],
      height: box.height, width: box.width, top: box.top,
    };
  }));
  for (const link of metrics) {
    expect(link.font).toEqual(metrics[0].font);
    expect(link.padding).toEqual(metrics[0].padding);
    expect(link.height).toBeGreaterThanOrEqual(44);
    expect(link.width).toBeGreaterThanOrEqual(44);
    if (page.viewportSize().width >= 768) expect(link.top).toBe(metrics[0].top);
  }
  return links;
}

test('Q1a · the project library and global Studio link are text-only peers', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  await page.goto(site+'/studio?pick=1');
  const title = page.getByRole('heading', {name:'Studio', exact:true, level:1});
  await expect(title).toBeVisible();
  await expect(title.locator('svg, img, [role=img]')).toHaveCount(0);
  const library=page.getByTestId('ide-picker');
  await expect(library.locator('[role=status] a[href^="/roadmap"]')).toHaveCount(0);
  await expect(library.locator('a[href^="/roadmap"]')).toHaveCount(1);
  await expect(library.getByRole('link',{name:'Studio on the roadmap'})).toHaveAttribute('href','/roadmap#studio');
  const links = await peerLinks(page,'/studio');
  await links.nth(1).click();
  await expect(page).toHaveURL(site+'/build');
  await peerLinks(page,'/build');
  await header(page).getByRole('link',{name:'Studio',exact:true}).press('Enter');
  await expect(page).toHaveURL(site+'/studio');
  await expect(title).toBeVisible();
});

test('Q1a · the Studio heading stays centered beside Add covenant', async ({page}) => {
  await page.goto(site+'/studio?pick=1');
  const title=page.getByRole('heading',{name:'Studio',exact:true,level:1});
  const add=page.getByRole('button',{name:'Add covenant',exact:true});
  await expect(title).toBeVisible();
  await expect(add).toBeVisible();
  await page.evaluate(()=>document.fonts.ready);
  for(const [width,height] of [[390,844],[320,568],[768,1024],[1440,900]]){
    await page.setViewportSize({width,height});
    const [label,action]=await Promise.all([title.boundingBox(),add.boundingBox()]);
    expect(label.x+label.width).toBeLessThan(action.x);
    if(width<768) expect(action.height).toBeGreaterThanOrEqual(44);
    const offset=(label.y+label.height/2)-(action.y+action.height/2);
    expect(Math.abs(offset),'heading offset at '+width).toBeLessThanOrEqual(.5);
  }
});

test('Q1a · the logic workspace uses the Build section and a quiet Projects return', async ({page}) => {
  await page.setViewportSize({width:1280,height:800});
  await page.goto(site+'/design');
  const name=page.getByRole('textbox',{name:'Project name'});
  await expect(name).toBeVisible();
  await peerLinks(page,'/build');
  const projects=page.locator('.ls-title').getByRole('link',{name:'Projects',exact:true});
  await expect(projects).toHaveAttribute('href','/studio?pick=1');
  await expect(projects.locator('svg, img')).toHaveCount(0);
  expect((await projects.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await name.fill('Unsaved rules');
  const dialog=page.waitForEvent('dialog');
  const leaving=projects.press('Enter');
  const prompt=await dialog;
  await prompt.dismiss();
  await leaving;
  expect(prompt.type()).toBe('confirm');
  await expect(name).toHaveValue('Unsaved rules');
  await page.getByRole('button',{name:'Save draft',exact:true}).click();
  await expect(page.getByText('Public project saved in this tab.',{exact:false})).toBeVisible();
  await projects.press('Enter');
  await expect(page).toHaveURL(site+'/studio?pick=1');
  await expect(page.getByTestId('ide-picker')).toBeVisible();
  await page.goBack();
  await page.getByRole('button',{name:'Restore',exact:true}).click();
  await expect(name).toHaveValue('Unsaved rules');
});

test.describe('Native tab navigation',()=>{
  test.use({nativeTabs:true});
  test('Q1a · unsaved rules survive cancelled global links and Back without trapping navigation',async ({page,context,testOrigin})=>{
    await page.goto(testOrigin+'/about');
    await page.getByRole('link',{name:'practice project'}).click();
    await expect(page).toHaveURL(testOrigin+'/design');
    const name=page.getByRole('textbox',{name:'Project name'});
    await name.fill('Keep this logic draft');
    const prompts=[];
    let leave=false;
    page.on('dialog',async dialog=>{
      prompts.push(dialog.type());
      if(leave) await dialog.accept();
      else await dialog.dismiss();
    });
    const studio=header(page).getByRole('link',{name:'Studio',exact:true});
    const [tab]=await Promise.all([
      context.waitForEvent('page',{timeout:6000}),
      studio.click({modifiers:['ControlOrMeta']}),
    ]);
    try {
      await expect(tab).toHaveURL(testOrigin+'/studio');
      await expect(tab.getByTestId('ide-picker')).toBeVisible();
    } finally { await tab.close(); }
    expect(prompts).toEqual([]);
    await expect(name).toHaveValue('Keep this logic draft');
    for(const link of [studio,header(page).getByRole('link',{name:'Build covenants'}),page.locator('footer').getByRole('link',{name:'Roadmap'})]){
      const count=prompts.length;
      await link.press('Enter');
      expect(prompts.slice(count)).toEqual(['confirm']);
      await expect(page).toHaveURL(testOrigin+'/design');
      await expect(name).toHaveValue('Keep this logic draft');
    }
    await page.evaluate(()=>history.back());
    await expect.poll(()=>prompts.length).toBe(4);
    await expect(page).toHaveURL(testOrigin+'/design');
    await expect(name).toHaveValue('Keep this logic draft');
    leave=true;
    await page.evaluate(()=>history.back());
    await expect(page).toHaveURL(testOrigin+'/about');
    expect(prompts).toEqual(Array(5).fill('confirm'));
    await page.goForward();
    await expect(name).not.toHaveValue('Keep this logic draft');
    await studio.click();
    await expect(page).toHaveURL(testOrigin+'/studio');
    expect(prompts).toHaveLength(5);
  });
});

test('Q1a · a repeated selector cannot bypass the unsaved rules guard on Back',async ({page})=>{
  // Two same-document entries, each with a router index. The earlier URL
  // has an extra start parameter even though its first value is identical.
  await page.addInitScript(()=>{
    if(window!==top||location.pathname!=='/design')return;
    history.replaceState({idx:0},'', '/design?start=vault&start=savings');
    history.pushState({idx:1},'', '/design?start=vault');
  });
  await page.goto(site+'/design?start=vault');
  const name=page.getByRole('textbox',{name:'Project name'});
  await name.fill('Keep this edited vault');
  const prompts=[];
  page.on('dialog',async dialog=>{
    prompts.push(dialog.type());
    await dialog.dismiss();
  });
  await page.evaluate(()=>history.back());
  await expect.poll(()=>prompts.length).toBe(1);
  expect(prompts).toEqual(['confirm']);
  await expect(page).toHaveURL(site+'/design?start=vault');
  await expect(name).toHaveValue('Keep this edited vault');
});

test('Q1a · first Save keeps Undo and repeated project IDs cannot reuse a mounted editor',async ({page})=>{
  await page.goto(site+'/design');
  const name=page.getByRole('textbox',{name:'Project name'});
  const previous=await name.inputValue();
  await name.fill('First saved name');
  await page.getByRole('button',{name:'Save draft',exact:true}).click();
  await expect(page).toHaveURL(/project=[a-f0-9]{32}/);
  const url=page.url();
  await page.getByRole('button',{name:'Undo',exact:true}).first().click();
  await expect(name).toHaveValue(previous);
  await page.getByRole('button',{name:'Redo',exact:true}).first().click();
  await expect(name).toHaveValue('First saved name');
  await page.evaluate(()=>{
    const url=new URL(location.href);
    url.searchParams.append('project',url.searchParams.get('project'));
    history.pushState({idx:history.state.idx+1},'',url);
    window.dispatchEvent(new PopStateEvent('popstate',{state:history.state}));
  });
  await expect(page.getByRole('alert')).toHaveText('Choose a single project from Studio.');
  await expect(name).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(url);
  await expect(name).toHaveValue('First saved name');
});

test('Q1a · opening either legal notice from unsaved rules asks exactly once',async ({page})=>{
  await page.goto(site+'/design');
  const start=await page.evaluate(()=>performance.timeOrigin);
  const prompts=[];
  page.on('dialog',async dialog=>{
    prompts.push(dialog.type());
    await dialog.accept();
  });
  for(const [label,path] of [['Terms','/terms'],['Risk Disclosure','/risk']]){
    await page.getByRole('textbox',{name:'Project name'}).fill('Unsaved '+label);
    const notice=page.getByRole('region',{name:'Terms notice'});
    const link=notice.getByRole('link',{name:label,exact:true});
    await expect(link).toHaveAttribute('href',path);
    const count=prompts.length;
    await link.click();
    await expect(page).toHaveURL(site+path);
    await expect(page.getByRole('heading',{level:1}).first()).toBeVisible();
    expect(prompts.slice(count)).toEqual(['confirm']);
    expect(await page.evaluate(()=>performance.timeOrigin)).toBe(start);
    await page.goBack();
  }
});

test('Q1a · leaving a saved application uses its current tab copy and warns on a failed write',async ({page})=>{
  await page.goto(site+'/design');
  const name=page.getByRole('textbox',{name:'Project name'});
  const projects=page.getByRole('link',{name:'Projects',exact:true});
  const prompts=[];
  page.on('dialog',async dialog=>{
    prompts.push(dialog.type());
    await dialog.dismiss();
  });
  await name.fill('Manual snapshot');
  await page.getByRole('button',{name:'Save draft',exact:true}).click();
  await expect(page).toHaveURL(/project=[a-f0-9]{32}/);
  const url=page.url();
  await name.fill('Updated application');
  await projects.click();
  await expect(page).toHaveURL(site+'/studio?pick=1');
  expect(prompts).toEqual([]);
  await page.goBack();
  await expect(page).toHaveURL(url);
  await expect(name).toHaveValue('Updated application');
  await page.evaluate(()=>{
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(this===sessionStorage&&key.startsWith('covex.application.'))throw new DOMException('Full','QuotaExceededError');
      return write.call(this,key,value);
    };
  });
  await name.fill('Still in memory');
  await expect(page.getByText('This project could not be saved in the tab.',{exact:false})).toBeVisible();
  await projects.click();
  expect(prompts).toEqual(['confirm']);
  await expect(name).toHaveValue('Still in memory');
});

test('Q1a · a local design stays attached across the Build handoff and project switcher', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(site+'/studio?new=1');
  await page.getByRole('button',{name:'Create project',exact:true}).click();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  const url=page.url();
  const name=page.getByLabel('Project name',{exact:true});
  await name.fill('Local navigation fixture');
  await page.locator('.local-tabs').getByRole('button',{name:'Source',exact:true}).click();
  const source=page.getByLabel('Code of program.sil',{exact:true});
  await source.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('// Studio handoff');
  await expect(page.getByText('Saved in this browser',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Open copy in Build',exact:true}).click();
  const back=page.getByRole('link',{name:'Return to Studio to compare edits'});
  await expect(back).toBeVisible();
  expect(new URL(page.url()).searchParams.get('studio')).toBe(url.split('/').pop());
  await back.press('Enter');
  await expect(page).toHaveURL(url);
  await expect(name).toHaveValue('Local navigation fixture');
  await page.getByRole('link',{name:'All projects',exact:true}).click();
  await expect(page).toHaveURL(site+'/studio?pick=1');
  await page.getByText('Local navigation fixture',{exact:true}).first().click();
  await expect(page).toHaveURL(url);
  await expect(name).toHaveValue('Local navigation fixture');
  await page.locator('.local-tabs').getByRole('button',{name:'Source',exact:true}).click();
  await expect(source).toContainText('// Studio handoff');
});

test.describe('Q1b · responsive Studio navigation', () => {
  test.use({ hasTouch:true });

  test('the narrow workspace shows the full starting title and keeps long names editable',async ({page})=>{
    await page.setViewportSize({width:320,height:640});
    await page.goto(site+'/design');
    const name=page.getByRole('textbox',{name:'Project name'});
    await expect(name).toBeVisible();
    await page.evaluate(()=>document.fonts.ready);
    const overflow=await name.evaluate(el=>el.scrollWidth-el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const long='My project with an unusually long but entirely valid local name';
    await name.fill(long);
    await name.blur();
    await expect(name).toHaveCSS('text-overflow','ellipsis');
    await name.press('End');
    await name.press('1');
    await expect(name).toHaveValue(long+'1');
    await expect(page.getByRole('button',{name:'File',exact:true})).toBeInViewport();
    await expect(page.getByRole('link',{name:'Projects',exact:true})).toBeInViewport();
  });

  test('cancelling a phone menu link preserves the draft and keeps the menu usable',async ({page})=>{
    await page.setViewportSize({width:390,height:844});
    await page.goto(site+'/design');
    const name=page.getByRole('textbox',{name:'Project name'});
    await name.fill('Keep this mobile draft');
    const start=await page.evaluate(()=>performance.timeOrigin);
    await menu(page).tap();
    const studio=header(page).getByRole('link',{name:'Studio',exact:true});
    const prompts=[];
    page.on('dialog',async dialog=>{
      prompts.push(dialog.type());
      if(prompts.length===1)await dialog.dismiss();
      else await dialog.accept();
    });
    await studio.tap();
    expect(prompts).toEqual(['confirm']);
    await expect(menu(page)).toHaveAttribute('aria-expanded','true');
    await expect(name).toHaveValue('Keep this mobile draft');
    await studio.tap();
    expect(prompts).toEqual(['confirm','confirm']);
    await expect(page).toHaveURL(site+'/studio');
    await expect(menu(page)).toHaveAttribute('aria-expanded','false');
    expect(await page.evaluate(()=>performance.timeOrigin)).toBe(start);
  });

  test('short screens keep the focused Studio outline inside the scrollable phone menu',async ({page})=>{
    await page.setViewportSize({width:340,height:218});
    await page.goto(site+'/studio?pick=1');
    await menu(page).press('Enter');
    const routeOrder=['Explore','Build covenants','Studio','Pricing'];
    for (const [step,name] of [...routeOrder,'Studio','Build covenants','Explore'].entries()){
      await page.keyboard.press(step<routeOrder.length?'Tab':'Shift+Tab');
      const target=header(page).getByRole('link',{name,exact:true});
      await expect(target).toBeFocused();
      await expect.poll(()=>target.evaluate(node=>{
        const area=node.closest('#mobile-nav-drawer').getBoundingClientRect();
        const item=node.getBoundingClientRect();
        const border=getComputedStyle(node);
        const ring=parseFloat(border.outlineOffset)+parseFloat(border.outlineWidth);
        return border.outlineStyle!=='none' && ring>0 && item.top-ring>=area.top-.5 && item.bottom+ring<=area.bottom+.5;
      })).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeFocused();
  });
  test('long synthetic account, zoom-equivalent widths, Escape and rotation retain focus', async ({page}) => {
    // Public test vector only. No account enrollment, signing or relay adapter.
    const key='79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const address=encodeKaspaAddress(Buffer.from(key,'hex'));
    const blocked=[];
    await page.exposeFunction('unexpectedProviderCall',type=>blocked.push(type));
    await page.addInitScript({content:
      '(()=>{if(top!==window||location.origin!=='+JSON.stringify(site)+')return;'+
      'const PAGE_MESSAGES='+JSON.stringify(PAGE_MESSAGES)+',PROVIDER_EVENTS='+JSON.stringify(PROVIDER_EVENTS)+';'+
      'window.covex=('+createCovexProvider.toString()+')(async type=>{switch(type){'+
      'case PAGE_MESSAGES.GET_ACCOUNTS:return ['+JSON.stringify(address)+'];'+
      'case PAGE_MESSAGES.GET_NETWORK:return "mainnet";'+
      'case PAGE_MESSAGES.GET_PUBLIC_KEY:return '+JSON.stringify(key)+';'+
      'case PAGE_MESSAGES.GET_BALANCE:return {available:"0"};'+
      'default:await window.unexpectedProviderCall(type);throw Error("Read-only profile")}});'+
      'localStorage.setItem("covex_connected_wallet","Covex");localStorage.setItem("covex_connected_wallet_at",String(Date.now()));'+
      'localStorage.setItem("covex_terms_accepted","1");})();'});
    await page.setViewportSize({width:390,height:844});
    await page.goto(site+'/studio?pick=1');
    const account=header(page).locator('.wallet-account-trigger:visible');
    await expect(account).toBeVisible();
    await expect(page.getByRole('heading',{name:'Design before funding',exact:true})).toBeVisible();
    await page.evaluate(()=>document.fonts.ready);
    for(const [width,height] of [[320,568],[360,225],[390,844],[430,932],[720,450],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]]){
      await page.setViewportSize({width,height});
      await expect(account).toBeVisible();
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.screenshot({path:test.info().outputPath('account-'+width+'.png')});
      const bounds=await header(page).evaluate(node=>Array.from(node.querySelectorAll('a,button')).filter(el=>el.offsetWidth).map(el=>{const b=el.getBoundingClientRect();return [b.left,b.right,b.height,el.getAttribute('aria-label')||el.textContent.trim()]}).sort((a,b)=>a[0]-b[0]));
      for(const [i,[left,right,h,label]] of bounds.entries()){
        expect(left,JSON.stringify({width,bounds})).toBeGreaterThanOrEqual(i ? bounds[i-1][1]-0.5 : 0);
        if(label==='Details'){
          expect((await header(page).getByRole('button',{name:'Details',exact:true}).boundingBox()).y,'Top clearance at '+width).toBeGreaterThanOrEqual(12);
          expect(left-bounds[i-1][1],'Focus clearance at '+width).toBeGreaterThanOrEqual(4);
          expect(width-right,'Trailing clearance at '+width).toBeGreaterThanOrEqual(12);
        }
        expect(right).toBeLessThanOrEqual(width);
        expect(h,label+' at '+width).toBeGreaterThanOrEqual(44);
      }
      if(width<768){
        // The entire header moves during resize. Compare the controls in
        // the same layout snapshot both immediately and after a paint.
        const samples=await header(page).evaluate(async node=>{
          function measure(){
            const menu=node.querySelector('.site-header-menu').getBoundingClientRect();
            const account=node.querySelector('.site-header-tools .wallet-account-trigger').getBoundingClientRect();
            return {top:account.top-menu.top,height:account.height-menu.height,min:Math.min(account.height,menu.height)};
          }
          const first=measure();
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          return [first,measure()];
        });
        for(const sample of samples){
          expect(Math.abs(sample.top),'top edges at '+width).toBeLessThanOrEqual(.5);
          expect(Math.abs(sample.height),'heights at '+width).toBeLessThanOrEqual(.5);
          expect(sample.min,'touch sizes at '+width).toBeGreaterThanOrEqual(44);
        }
        await menu(page).tap();
      }
      const links=await peerLinks(page,'/studio');
      if(width<768){
        await links.last().focus();
        await expect(links.last()).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(menu(page)).toBeFocused();
        await expect(menu(page)).toHaveAttribute('aria-expanded','false');
      }
    }
    await page.setViewportSize({width:390,height:844});
    await menu(page).tap();
    await header(page).getByRole('link',{name:'Studio',exact:true}).focus();
    await page.setViewportSize({width:844,height:390});
    await expect(header(page).getByRole('link',{name:'Studio',exact:true})).toBeFocused();
    await page.setViewportSize({width:390,height:844});
    await expect(menu(page)).toHaveAttribute('aria-expanded','false');
    await menu(page).tap();
    await header(page).getByRole('link',{name:'Build covenants'}).tap();
    await expect(page).toHaveURL(site+'/build');
    await expect(menu(page)).toHaveAttribute('aria-expanded','false');
    expect(blocked).toEqual([]);
  });
});

test('Studio links directly to the design section and Back returns to the library', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(site+'/studio?pick=1');
  const link=page.getByRole('link',{name:'Studio on the roadmap'});
  await link.focus();
  await link.press('Enter');
  await expect(page).toHaveURL(site+'/roadmap#studio');
  const title=page.getByRole('heading',{name:'Design before funding',exact:true});
  await expect(title).toBeInViewport();
  await expect(title).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(site+'/studio?pick=1');
  await expect(link).toBeVisible();
});
