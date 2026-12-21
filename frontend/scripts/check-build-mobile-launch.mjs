// Local Build geometry and keyboard regression. All traffic is intercepted.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const dist = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;
const origin = 'http://127.0.0.1:51363';
const sizes = [[320,568],[360,800],[375,812],[390,844],[393,852],[402,874],[412,915],[430,932],[440,956],
  [560,320],[568,320],[667,375],[844,390],[915,412],[768,950],[820,960],[1024,768],[1440,950],[1920,1080]];
const engines = { chromium, firefox, webkit };
assert(existsSync(resolve(dist, 'index.html')), 'Build the frontend first');
for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(engines)) {
  const browser = await engines[name].launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try {
    const page = await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce',hasTouch:true});
    const errors = [];
    page.setDefaultTimeout(7500);
    page.on('pageerror',e=>errors.push(e.name));
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.route('**/*',route=>{
      const req=route.request(), url=new URL(req.url()), file=resolve(dist,'.'+url.pathname);
      if (req.method()!=='GET') errors.push('unexpected write attempt');
      else if(url.origin===origin) {
        if(file.startsWith(dist+sep) && existsSync(file) && statSync(file).isFile())return route.fulfill({path:file});
        if(req.isNavigationRequest())return route.fulfill({path:resolve(dist,'index.html')});
      }
      return route.fulfill({status:503,json:{error:'isolated'}});
    });
    const input=page.getByTestId('build-editor-input');
    const capture=async label=>{if(reports)await page.screenshot({path:resolve(reports,name+'-'+label+'.png')});};
    for (const [width,height] of sizes) {
      const tag=name+' '+width+'×'+height;
      await page.setViewportSize({width,height});
      await page.goto(origin+'/build');
      await input.waitFor();
      await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      });
      const result=await page.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        const header=rect('.site-header'), language=rect('.bd-bar [role=group]'), actions=rect('.cxb-actions');
        const icon=rect('.bd-heading svg'), title=rect('.bd-heading strong');
        const editor=rect('.silver-scroll'), nav=rect('.bd-footer'), tools=rect('.bd-tools > summary');
        const bad=[];
        const buttons=document.querySelectorAll('.bd-bar [role=group] button,.bd-expand,.cxb-actions > :is(a,button),.bd-file summary,.bd-footer button');
        for (const b of buttons) {
          const r=b.getBoundingClientRect();
          const id=b.textContent||b.className;
          if (!r.width || r.left<0 || r.right>innerWidth+1 || b.scrollWidth>b.clientWidth+1 || b.scrollHeight>b.clientHeight+1)bad.push(id+' clipped');
          if (innerWidth<900 && (r.height<43.9 || r.width<43.9))bad.push(id+' small');
          if (r.bottom<=innerHeight && !b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))bad.push(id+' covered');
        }
        return {bad,count:buttons.length,gap:tools.top-nav.bottom,overflow:document.documentElement.scrollWidth>innerWidth+1,
          languageRows:new Set([...document.querySelectorAll('.bd-bar [role=group] button')].map(b=>b.offsetTop)).size,
          navRows:new Set([...document.querySelectorAll('.bd-footer button')].map(b=>b.offsetTop)).size,
          oneBar:actions.y<language.bottom,navBottom:nav.bottom,header:header.height,editorTop:editor.y,editorHeight:editor.height,
          stacked:icon.bottom<=title.top+1};
      });
      await capture(width+'-empty');
      assert.equal(await page.locator('.desk-edit-keys,[aria-label="Insert brackets"],[aria-label="Insert braces"],[aria-label="Insert parentheses"]').count(),0,tag);
      assert.deepEqual(result.bad,[],tag+' '+JSON.stringify(result));
      assert.equal(result.count,14,tag);
      assert(!result.overflow && result.header>0 && result.gap>=11.95,tag+' '+JSON.stringify(result));
      assert.equal(result.languageRows,1,tag);
      assert.equal(result.navRows,1,tag);
      assert.equal(result.stacked,height>520,tag);
      if(width>=560 && width<900)assert(result.oneBar,tag);
      if(height<=520)assert(result.editorTop+48<=height,tag+' '+JSON.stringify(result));
      else assert(result.navBottom<=height+1,tag+' '+JSON.stringify(result));
      if([320,390,568,844,1440].includes(width)) {
        const summary=page.locator('.bd-file summary');
        await summary.tap();
        await page.locator('.bd-menu').waitFor();
        await capture(width+'-files');
        await summary.press('Escape');
        await page.locator('.bd-menu').waitFor({state:'hidden'});
        assert(await summary.evaluate(b=>b===document.activeElement),tag);
        if(width<900){
          await page.locator('.bd-op-toggle').tap();
          const drawer=page.getByRole('dialog',{name:'Kaspa opcodes'});
          await drawer.waitFor();
          assert.equal(await drawer.locator('[data-opcode-entry]').count(),256);
          await capture(width+'-opcodes');
          const close=drawer.getByRole('button',{name:'Close',exact:true});
          assert((await close.boundingBox()).height>=43.9,tag);
          await close.tap();
          await drawer.waitFor({state:'hidden'});
        }
        await input.fill('owner');
        await input.selectText();
        await page.getByRole('button',{name:'Editor tools'}).tap();
        await page.getByRole('button',{name:'Indent selection'}).tap();
        assert.equal(await input.inputValue(),'  owner',tag);
        await page.getByRole('button',{name:'Editor tools'}).tap();
        await page.getByRole('button',{name:'Insert punctuation'}).tap();
        await page.getByRole('button',{name:'Insert parentheses'}).tap();
        assert.equal(await input.inputValue(),'  (owner)',tag);
        const example='// Offline preview\ncontract Vault() {\n    entrypoint open() {\n        require(true);\n    }\n}';
        await input.fill(example);
        await page.getByRole('button',{name:'Full screen',exact:true}).tap();
        await page.locator('.site-header').waitFor({state:'hidden'});
        await capture(width+'-focus');
        await page.keyboard.press('Escape');
        await page.locator('.site-header').waitFor();
        assert.equal(await input.inputValue(),example,tag);
        await input.fill('');
        await page.locator('.bd-tools > summary').tap();
        assert(await page.locator('.bd-tools').evaluate(el=>el.open),tag);
      }
      assert.deepEqual(errors,[],tag);
      console.log(tag,JSON.stringify(result));
    }
  } finally {await browser.close();}
}
