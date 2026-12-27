// Exercise the real sandbox loader against a changing project, with no external transport.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';
import { chromium, firefox, webkit } from 'playwright';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { CardCodeFrame } from './src/sites/CreatorEventCard.jsx';
const root = createRoot(document.querySelector('main'));
window.changeCard = (id, name, amount) => {
  const data = {event:{id,name},counts:{},locked:amount};
  const html = '<body><p>'+name+' {{locked}}</p></body>';
  root.render(<CardCodeFrame id={id} title={name} data={data} html={html} eager />);
};
window.changeCard('1', 'East', '42 KAS');
`;
const entry = resolve('swap-card-fixture.jsx');
const built = await build({
  configFile:false, publicDir:false, logLevel:'error', esbuild:{jsx:'automatic'},
  resolve:{alias:{'@':resolve('src')}},
  plugins:[{name:'fixture',resolveId:id=>id===entry?entry:null,load:id=>id===entry?fixture:null}],
  build:{write:false,rollupOptions:{input:entry,output:{codeSplitting:false}}},
});
const script = built.output.find(c=>c.isEntry).code;
const runner = await readFile('public/creator-frame.html');
const origin = 'http://127.0.0.1:51303';
for(const [name,engine] of Object.entries({chromium,firefox,webkit})){
  const browser = await engine.launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try {
    const page = await browser.newPage({reducedMotion:'no-preference'});
    const blocked=[], errors=[];
    // Playwright's serviceWorkers=block injects a forbidden property read
    // into opaque frames. Check the real isolated browser context instead.
    page.context().on('serviceworker',()=>errors.push('Unexpected service worker'));
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin===origin && req.method()==='GET'){
        if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<main></main><script type="module" src="/fixture.js"></script>'});
        if(url.pathname==='/fixture.js') return route.fulfill({contentType:'text/javascript',body:script});
        if(url.pathname==='/creator-frame.html') return route.fulfill({contentType:'text/html',body:runner});
      }
      blocked.push(url.pathname);
      return route.abort();
    });
    await page.goto(origin);
    const frame=page.frameLocator('iframe');
    const expect=async (text,sandbox)=>{
      await page.locator('iframe[sandbox="'+sandbox+'"]').waitFor({state:'attached',timeout:5000});
      await frame.getByText(text,{exact:true}).waitFor({timeout:5000});
      assert.equal(await page.locator('iframe').count(),1);
      assert.equal(await page.locator('iframe').getAttribute('sandbox'),sandbox);
    };
    await expect('East 42 KAS','allow-scripts');
    // Equal length, different contents. No old project may receive the new record.
    await page.evaluate(()=>window.changeCard('2','West','81 KAS'));
    await expect('West 81 KAS','allow-scripts');
    await page.evaluate(()=>window.changeCard('2','West','83 KAS'));
    await expect('West 83 KAS','allow-scripts');
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect('West 83 KAS','');
    await page.evaluate(()=>window.changeCard('3','Dawn','12 KAS'));
    await expect('Dawn 12 KAS','');
    assert.equal(page.context().serviceWorkers().length,0);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(errors,[]);
    console.log(name,'project change, live amount and still frame passed');
  } finally { await browser.close(); }
}
