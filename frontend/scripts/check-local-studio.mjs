// Run against a production build. Only local GET fixtures are available.
import { strict as assert } from 'node:assert';
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, sep, extname } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const root = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;
// WebKit cannot decode some blob images under Playwright HTTP interception.
// Bind a GET-only server to loopback and observe actual browser requests.
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm',
  '.css':'text/css','.json':'application/json','.woff2':'font/woff2','.woff':'font/woff',
  '.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.ico':'image/x-icon'};
function serve(req,res) {
  const reply=(status,type,body)=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store'});res.end(body);};
  if(req.method!=='GET'||req.headers.host!==new URL(origin).host) return reply(403,'text/plain','Blocked');
  const {pathname:path}=new URL(req.url,origin);
  if(path==='/sw.js'||req.headers['service-worker']==='script')return reply(403,'text/plain','No worker');
  if(path==='/dag/')return reply(200,'text/html','<!doctype html><title>DAG</title>');
  if(path.startsWith('/api/'))return reply(200,'application/json',JSON.stringify(
    path==='/api/status'?{network:'mainnet',node_connected:false}:{}));
  const html=path==='/studio'||path.startsWith('/studio/w/');
  const asset=resolve(root,html?'index.html':'.'+path);
  if(!asset.startsWith(root+sep)||!existsSync(asset)||!Object.hasOwn(types,extname(asset)))return reply(404,'text/plain','Not found');
  res.setHeader('content-security-policy', "default-src 'self' blob: data:; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; form-action 'none'; object-src 'none'");
  reply(200,types[extname(asset)],readFileSync(asset));
}
const server=createServer(serve);
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const engines = { chromium, firefox, webkit };
const sizes = (process.env.WIDTHS || '320 390 768 1440').split(' ').map(Number);
const failures = [];
if (reports) mkdirSync(reports, {recursive:true});
try {
for (const name of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
  const browser = await engines[name].launch({
    executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
    ...(name === 'chromium' ? {ignoreDefaultArgs:['--hide-scrollbars'],args:['--disable-features=OverlayScrollbar']} : {}),
  });
  try {
    for (const width of sizes) {
      const context = await browser.newContext({ viewport:{width,height:width<600?780:900},
        hasTouch:width<600,reducedMotion:width===320?'reduce':'no-preference',acceptDownloads:true });
      const unexpected = [];
      const states = [];
      // Playwright's serviceWorkers:block init script reads the forbidden
      // getter inside opaque frames. Refuse registration on the host only,
      // refuse worker scripts at the network boundary and check both.
      await context.addInitScript(()=>{
        if (self===top && 'serviceWorker' in navigator) {
          navigator.serviceWorker.register=async()=>{throw new DOMException('Offline fixture','SecurityError');};
        }
      });
      context.on('serviceworker',()=>unexpected.push('service worker'));
      const page = await context.newPage();
      const prefix = name+'-'+width;
      page.setDefaultTimeout(7500);
      page.on('pageerror',err=>unexpected.push(err.message));
      await context.routeWebSocket('**/*',ws=>{unexpected.push('socket');ws.close();});
      context.on('request',req=>{
        const url=new URL(req.url()), path=url.pathname;
        if(['blob:','data:','about:'].includes(url.protocol)) return;
        if(url.origin!==origin||req.method()!=='GET')unexpected.push(req.method()+' '+path);
        if(path==='/sw.js'||req.headers()['service-worker']==='script')unexpected.push('worker script '+path);
        if(req.isNavigationRequest()&&req.frame()!==page.mainFrame()&&path!=='/dag/')unexpected.push('Unexpected frame navigation '+path);
        if(path.startsWith('/api/')&&/wallet|balance|compile|auth|workspace|publish|relay|broadcast|sign\b/.test(path))unexpected.push(path);
      });
      const press = async target=>width<600?target.tap():target.click();
      const button = label=>page.getByRole('button',{name:label,exact:true});
      const checkArt=async()=>{
        const art=page.locator('.cvs-board-box img');
        await expect(art).toHaveCount(1);
        await expect(art).toBeVisible();
        const result=await art.evaluate(async img=>{
          const error=await img.decode().then(()=>null,e=>e.message);
          const {width,height}=img.getBoundingClientRect();
          return {error, loaded:img.complete && img.naturalWidth>0 && img.naturalHeight>0,
            visible:width>0 && height>0,scheme:img.currentSrc.split(':')[0]};
        });
        states.push({state:'artwork',...result});
        assert.ok(!result.error&&result.loaded&&result.visible,JSON.stringify(result));
      };
      const shot = async state=>{
        await page.evaluate(async()=>{ await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); });
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        states.push({state,overflow});
        if (reports) await page.screenshot({path:resolve(reports,prefix+'-'+state+'.png')});
        assert.ok(overflow<=0,state+' overflow '+overflow);
        await expect(page.locator('[data-covex-details-control]')).toHaveCount(0);
      };
      try {
        await page.goto(origin+'/studio');
        await expect(page.locator('#ide-picker-title')).toBeVisible();
        await shot('studio');
        await expect(page.locator('.studio-ghost')).toHaveCount(0);
        await expect(button('Start blank')).toBeVisible();
        const expectNoExample = async () => {
          await expect(button('Open example')).toHaveCount(0);
          await expect(page.locator('.studio-example,iframe[title*="Nightwalk" i]')).toHaveCount(0);
        };
        await expectNoExample();
        await expect(page.locator('.local-item,.site-header a[href="/studio"]')).toHaveCount(0);
        const importShowcase = async key => {
          await expectNoExample();
          await button('Import project').focus();
          await page.keyboard.press(key);
          const modal=page.getByRole('dialog',{name:'Import project'});
          const file=modal.locator('input[type="file"]');
          await expect(file).toBeFocused();
          await file.setInputFiles({name:'design.json',mimeType:'application/json',
            buffer:readFileSync(new URL('../../docs/showcase/nightwalk.studio.json',import.meta.url))});
          await press(modal.getByRole('button',{name:'Import copy',exact:true}));
        };
        // A keyboard user can move on as soon as the dialog leaves the DOM.
        // Exercise that interval before the next animation frame. A delayed
        // second focus restoration must not steal their new destination.
        for (const [action, title] of [['Start blank','New project'],['Import project','Import project']]) {
          await button(action).focus();
          await page.keyboard.press('Enter');
          const modal = page.getByRole('dialog',{name:title});
          await expect(modal).toBeVisible();
          const nextAction=button(action==='Start blank'?'Import project':'Start blank');
          await nextAction.evaluate(next => {
            const modal = document.querySelector('dialog[open]');
            if (!modal) throw new Error('Expected an open Studio dialog');
            const observer = new MutationObserver(() => {
              if (modal.isConnected) return;
              observer.disconnect();
              next.focus();
            });
            observer.observe(document.body,{childList:true,subtree:true});
          });
          await page.keyboard.press('Escape');
          await expect(modal).toHaveCount(0);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
          await expect(nextAction).toBeFocused();
        }
        await importShowcase('Enter');
        const input=page.getByLabel('Project name',{exact:true});
        await expect(input).toHaveValue(/Nightwalk/);
        const first=page.url();
        await expect(page.locator('[data-testid="ide-canvas"]')).toBeVisible();
        await checkArt();
        await shot('canvas');
        await input.fill('My local design');
        await expect(page.getByText('Saved in this browser',{exact:true})).toBeVisible();
        await press(button('Code'));
        await expect(page.locator('.cm-content').first()).toBeVisible();
        await shot('code');
        await press(button('Preview'));
        const frame=page.locator('iframe.local-preview');
        await expect(frame).toHaveAttribute('sandbox','');
        await expect(frame.contentFrame().locator('body')).toContainText(/nightwalk/i);
        await shot('preview');
        const event=page.waitForEvent('download');
        await press(button('Export'));
        const file=await event;
        const payload=readFileSync(await file.path());
        const saved=JSON.parse(payload);
        assert.equal(saved.format,'covex.studio.v1');
        assert.equal(saved.source.name,'My local design');
        await page.reload();
        await expect(input).toHaveValue('My local design');
        await press(button('Design'));
        await checkArt();
        await page.goto(origin+'/studio?import=1');
        const dialog=page.getByRole('dialog',{name:'Import project'});
        await expect(dialog).toBeVisible();
        await dialog.locator('input[type=file]').setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('{}')});
        await press(button('Import copy'));
        await expect(dialog.getByRole('alert')).toBeVisible();
        await shot('invalid');
        await dialog.locator('input[type=file]').setInputFiles({name:'example.json',mimeType:'application/json',buffer:payload});
        await press(button('Import copy'));
        await expect(input).toHaveValue('My local design');
        assert.notEqual(page.url(),first);
        await checkArt();
        await page.goto(origin+'/studio?new=1');
        await expect(page.getByRole('dialog',{name:'New project'})).toBeVisible();
        await press(button('Create project'));
        await expect(page).toHaveURL(/\/studio\/w\/local-[a-f0-9]{32}$/);
        await expect(page.locator('.local-studio .local-name')).toBeVisible();
        await expect(input).toHaveValue('Untitled design');
        await page.goto(origin+'/studio');
        await expect(page.locator('.local-item')).toHaveCount(3);
        await shot('library');
        const remove=page.getByRole('button',{name:/^Remove My local design/});
        await expect(remove).toHaveCount(2);
        const names=await remove.evaluateAll(els=>els.map(el=>el.getAttribute('aria-label')));
        assert.equal(new Set(names).size,2,'Duplicate projects need distinct removal controls');
        await press(remove.first());
        const removal=page.getByRole('dialog',{name:'Remove local project'});
        await expect(removal).toContainText(names[0].slice(-8));
        await expect(button('Remove this copy')).toBeDisabled();
        await page.keyboard.press('Escape');
        await expect(remove.first()).toBeFocused();
        await button('Start blank').focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog',{name:'New project'})).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(button('Start blank')).toBeFocused();
        await importShowcase('Space');
        await expect(input).toHaveValue(/Nightwalk/);
        assert.notEqual(page.url(),first);
        await checkArt();
        await press(button('Code'));
        const filename=page.getByLabel('New filename',{exact:true});
        await filename.fill('STYLE.CSS');
        await press(button('Add file'));
        await expect(page.getByRole('alert').filter({hasText:'reserved'})).toBeVisible();
        const files=page.getByLabel('Project files',{exact:true});
        await expect(files.getByRole('option',{name:'STYLE.CSS',exact:true})).toHaveCount(0);
        await filename.fill('about.html');
        await press(button('Add file'));
        await expect(files).toHaveValue('about.html');
        page.once('dialog',d=>d.accept());
        await press(button('Remove file'));
        await expect(files.getByRole('option',{name:'about.html',exact:true})).toHaveCount(0);
        page.once('dialog',d=>d.accept());
        await press(button('Undo replacement'));
        await expect(files.getByRole('option',{name:'about.html',exact:true})).toHaveCount(1);
        await expect(page.getByText('Saved in this browser',{exact:true})).toBeVisible();
        const copyId=new URL(page.url()).pathname.split('/').pop();
        const kit='covex:brand-kit:v1:'+copyId;
        await page.evaluate(key=>{
          localStorage.setItem(key,'{"colors":["#55ccaa"]}');
          localStorage.setItem('covex:brand-kit:v1:independent','{"colors":["#778899"]}');
        },kit);
        await page.goto(origin+'/studio');
        const target=page.locator('.local-item').filter({has:page.locator('a[href$="'+copyId+'"]')});
        await press(target.getByRole('button',{name:/^Remove /}));
        await expect(removal).toContainText(copyId.slice(-8));
        await removal.getByRole('checkbox').check();
        await press(button('Remove this copy'));
        await expect(target).toHaveCount(0);
        await expect(page.locator('.local-item')).toHaveCount(3);
        assert.deepEqual(await page.evaluate(key=>[localStorage.getItem(key),localStorage.getItem('covex:brand-kit:v1:independent')],kit),
          [null,'{"colors":["#778899"]}']);
        await page.reload();
        await expect(page.locator('.local-item')).toHaveCount(3);
        await page.goto(first);
        await expect(input).toHaveValue('My local design');
        await checkArt();
        states.push({state:'isolated-copy-edits-and-removal',originalPreserved:true});
        // Add enough synthetic picker rows to put an existing copy well below
        // the fold. A deleted opener cannot receive focus again.
        if (width === 768) {
          await page.goto(origin+'/studio');
          const start = button('Start blank');
          await expect(page.locator('.local-item')).toHaveCount(3);
          await page.evaluate(()=>new Promise((resolve,reject)=>{
            const open=indexedDB.open('covex.studio.local',1);
            open.onerror=()=>reject(open.error);
            open.onsuccess=()=>{
              const db=open.result;
              const tx=db.transaction('index','readwrite');
              const store=tx.objectStore('index');
              const read=store.getAll();
              read.onsuccess=()=>{
                for(let i=1;i<=24;i++) {
                  const id='local-'+i.toString(16).padStart(32,'0');
                  store.add({...read.result[0],id,name:'Layout fixture '+i,modified:Date.now()+i},id);
                }
              };
              tx.onabort=()=>reject(tx.error);
              tx.oncomplete=()=>{db.close();resolve();};
            };
          }));
          await page.reload();
          await expect(page.locator('.local-item')).toHaveCount(27);
          const removeBlank=page.getByRole('button',{name:/^Remove Untitled design/});
          await removeBlank.scrollIntoViewIfNeeded();
          await expect(start).not.toBeInViewport();
          await removeBlank.focus();
          await page.keyboard.press('Enter');
          await removal.getByRole('checkbox').check();
          await button('Remove this copy').press('Enter');
          await expect(removeBlank).toHaveCount(0);
          await expect(start).toBeFocused();
          await expect(start).toBeInViewport({ratio:1});
          expect(await start.evaluate(el=>{
            const b=el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
          })).toBe(true);
          if(reports) await page.screenshot({path:resolve(reports,prefix+'-removed-focus.png')});
        }

        assert.equal(await page.evaluate(async()=>navigator.serviceWorker
          ? (await navigator.serviceWorker.getRegistrations()).length : 0),0);
        assert.deepEqual(unexpected,[]);
      } catch (e) {
        failures.push([prefix,e.message.slice(0,600),unexpected]);
        if (reports) await page.screenshot({path:resolve(reports,prefix+'-failed.png')}).catch(()=>{});
      } finally {
        if(reports)writeFileSync(resolve(reports,prefix+'.json'),JSON.stringify({states,unexpected,failures:failures.filter(x=>x[0]===prefix)}));
        console.log(prefix,states.length,unexpected,failures.filter(x=>x[0]===prefix));
        await context.close();
      }
    }
  } finally {await browser.close();}
}
} finally { server.close();server.closeAllConnections(); }
assert.deepEqual(failures,[]);
