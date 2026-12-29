import { recoveryReleases, recoveryArchive } from '../../frontend/src/lib/recoveryReleases.js';
// Offline link, accessibility, fingerprint and layout checks for the three guides.
// Needs frontend dependencies, Playwright Chromium and Python markdown-it-py.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('playwright');
const repos=['Covex','Covex-Wallet','covex-recovery'];
const documents = repos.flatMap(repo=>['README.md','ABOUT.md','CONTRIBUTING.md','docs/index.md'].map(f=>repo+'/'+f));
documents.push('Covex/docs/showcase/README.md','Covex/docs/studio-projects.md','Covex/docs/guide-artwork.md','Covex/docs/logic-studio.md','Covex/docs/pending-outputs.md',
  'Covex/docs/event-inspection.md','Covex/docs/event-embed.md',
  'Covex/docs/wallet-resume.md','covex-recovery/docs/project-recovery.md',
  'Covex-Wallet/docs/signing.md','Covex/docs/partial-recovery.md','Covex/docs/scenario-transactions.md',
  'Covex/docs/path-editor.md','Covex/docs/design-editor.md','Covex/docs/capacity-writes.md',
  'Covex/docs/studio-examples/README.md','covex-recovery/docs/offline-kit.md');
const out=process.env.COVEX_DOCS_DIR;
if(out) mkdirSync(out,{ recursive:true });
const read = path => readFileSync(resolve(workspace,path));
const python = `from markdown_it import MarkdownIt
from pathlib import Path
import sys,json
md=MarkdownIt('commonmark',{'html':True}).enable('table')
print(json.dumps([md.render(Path(p).read_text()) for p in sys.argv[1:]]))`;
const html = JSON.parse(execFileSync('python3',['-c',python,...documents],{ cwd:workspace }));
const issues=[];
let checked=0;
const browser=await chromium.launch();
const context=await browser.newContext({serviceWorkers:'block'});
const page=await context.newPage();
const local='https://guide.test/';
await context.route('**/*',route=>{
  const url=route.request().url();
  const path=url.slice(local.length);
  if(url===local+'Covex/docs/capacity/writes.svg')return route.fulfill({ path:resolve(workspace,path) });
  if (url.startsWith(local) && /^(Covex|Covex-Wallet|covex-recovery)\/assets\/guide\/[a-z-]+\.(jpg|svg|png)$/.test(path)) {
    return route.fulfill({ path:resolve(workspace,path) });
  }
  issues.push('Unexpected request outside the local guide assets');
  return route.abort();
});
function verify(base,ref) {
  const url=new URL(ref, local+base);
  if(url.hostname==='github.com' && url.pathname.startsWith('/CovexStudio/')) {
    const pinned=url.pathname.match(/^\/CovexStudio\/(Covex|Covex-Wallet|covex-recovery)\/(?:blob|tree)\/([a-f0-9]{40})\/([A-Za-z0-9_.\/-]+)$/);
    if(pinned) {
      execFileSync('git',['cat-file','-e',pinned[2]+':'+pinned[3]],{cwd:resolve(workspace,pinned[1])});
      checked++;
      return;
    }
    url.hostname='guide.test';
    url.pathname=url.pathname.slice('/CovexStudio'.length).replace(/\/(blob|tree)\/main\//, '/');
  }
  if(url.hostname!=='guide.test') return;
  const path = decodeURIComponent(url.pathname.slice(1));
  if(!repos.includes(path.split('/')[0]) || !existsSync(resolve(workspace,path))) {
    issues.push(base+' links to missing '+ref);
    return;
  }
  if(url.hash) {
    const target=path.endsWith('.md') ? path : path+'/README.md';
    const headings = [...read(target).toString().matchAll(/^#+ (.+)$/gm)].map(x=>x[1].toLowerCase().replace(/[^a-z0-9 -]/g,'').replaceAll(' ','-'));
    if(!headings.includes(url.hash.slice(1))) issues.push('Missing heading '+ref);
  }
  checked++;
}
const styles = `
  html{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif}
  body{margin:0;color:#1f2328;background:#fff}
  article{max-width:848px;margin:0 auto;padding:24px;overflow-wrap:break-word}
  img{max-width:100%;height:auto}p{margin:0 0 16px}
  pre,code{font:85%/1.5 monospace;background:#eff1f3;border-radius:4px;padding:.2em .4em}
  pre{padding:16px;overflow:auto} pre code{font-size:100%;padding:0}
  h1,h2{padding-bottom:.3em;border-bottom:1px solid #8884}
  h2{margin-top:24px}a{color:#0969da}
  table{display:block;max-width:100%;overflow:auto;border-collapse:collapse}
  th,td{border:1px solid #8886;padding:6px 13px}li+li{margin-top:.25em}
  @media(max-width:720px){article{padding:16px}}
  @media(prefers-color-scheme:dark){body{color:#e6edf3;background:#0d1117}a{color:#58a6ff}pre,code{background:#242b33}}
`;
try {
  for(const [index,doc] of documents.entries()) {
    const repo=doc.split('/')[0];
    const main=doc===repo+'/README.md';
    await page.setContent(`<!doctype html><base href="${local}${doc}"><style>${styles}</style><article>${html[index]}</article>`);
    if(main) {
      // A clipped caption or truncated GitHub link is plain text to Markdown.
      // Checking only the surviving anchors silently misses both failures.
      const broken=await page.locator('article p').evaluateAll(nodes=>nodes
        .map(p=>p.textContent.trim()).filter(text=>
          /^\*[^*]/.test(text) || /^[\w.-]*\/(?:blob|tree)\/[^ ]+\)/.test(text)));
      assert.deepEqual(broken,[],doc+' has incomplete captions or link fragments: '+broken.join(' | '));
    }
    const refs=await page.locator('a,img,source').evaluateAll(elements=>elements.map(el=>el.getAttribute('href')||el.getAttribute('src')||el.getAttribute('srcset')));
    for(const ref of refs) verify(doc,ref);
    assert.equal(await page.locator('h1').count(),1);
    assert.equal(await page.locator('img:not([alt]),img[alt=""]').count(),0);
    for(const width of [320,375,390,430,720,768,1024,1440,1920]) {
      await page.setViewportSize({width,height:900});
      await page.evaluate(async () => {
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await Promise.all([...document.images].map(img=>img.decode()));
      });
      const mobile = await page.locator('picture img').evaluateAll(imgs=>imgs.map(img=>img.currentSrc.endsWith('-mobile.svg')));
      if(mobile.some(value=>value!==(width<=720))) issues.push(doc+' selected incorrect artwork at '+width);
      const overflow = await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
      if(overflow) issues.push(doc+' page overflow at '+width);
      if(out && (main||doc.endsWith('/index.md')) && [390,1440].includes(width)) {
        for(const colorScheme of ['light','dark']) {
          await page.emulateMedia({ colorScheme });
          const file=repo+(main?'':'-guide')+'-'+colorScheme+'-'+width+'.png';
          await page.screenshot({path:resolve(out,file),fullPage:true});
          if(colorScheme==='dark') {
            await page.evaluate(() => window.scrollTo(0,0));
            await page.screenshot({path:resolve(out,'top-'+file)});
            if(main) await page.locator('picture img').last().screenshot({path:resolve(out,'flow-'+file)});
          }
        }
      }
    }
    if(!main) continue;
    const asset=repo+'/assets/guide/';
    const social=read(asset+'social.jpg');
    assert(social.byteLength<100000);
    const dimensions=await page.evaluate(async src=>{
      const img=new Image();
      img.src=src;
      await img.decode();
      return [img.naturalWidth,img.naturalHeight];
    },local+asset+'social.jpg');
    assert.deepEqual(dimensions,[1280,640]);
    for (const kind of ['hero','flow','ecosystem']) for(const suffix of ['','-mobile']) {
      const file=asset+kind+suffix+'.svg';
      const svg=read(file).toString();
      assert(Buffer.byteLength(svg)<100000);
      assert(!/<script|<foreignObject|https?:\/\/(?!www.w3.org)/.test(svg));
      const clipped=await page.evaluate(svg=>{
        const div=document.createElement('div');
        div.innerHTML=svg;
        document.body.appendChild(div);
        const box=div.querySelector('svg').viewBox.baseVal;
        const texts=[...div.querySelectorAll('text')].filter(el=>{
          const b=el.getBBox();
          return b.x<0||b.y<0||b.x+b.width>box.width||b.y+b.height>box.height;
        }).map(el=>el.textContent);
        div.remove();
        return texts;
      },svg);
      if(clipped.length) issues.push(file+' clips '+clipped.join(', '));
    }
  }
  for(const file of ['covex-cold-recovery.html','family-project.js']) {
    const digest=createHash('sha256').update(read('covex-recovery/'+file)).digest('hex');
    assert(read('covex-recovery/SHA256SUMS').toString().split(/\r?\n/).includes(digest+'  '+file));
  }
  for (const id of recoveryReleases) {
    const root='covex-recovery/releases/'+id+'/';
    const checks=read(root+'SHA256SUMS').toString();
    assert.equal(checks,read('Covex/frontend/tools/checksums/'+id+'.sha256').toString());
    const zip='covex-recovery-'+id+'.zip';
    const releaseHash=createHash('sha256').update(read(root+zip)).digest('hex');
    assert.equal(checks.split('\n')[0],releaseHash+'  '+zip);
    assert(read('covex-recovery/docs/offline-kit.md').toString().includes(releaseHash));
    execFileSync(process.execPath,['scripts/verify-kit.mjs','--release',id],{cwd:resolve(workspace,'covex-recovery')});
  }
  assert(read('covex-recovery/README.md').toString().includes(recoveryArchive));
  const historical='project-recovery.html';
  assert.equal(read('covex-recovery/project-recovery.sha256').toString().trim(),
    createHash('sha256').update(read('Covex/frontend/public/tools/'+historical)).digest('hex')+'  '+historical);
  console.log(documents.length+' documents, '+checked+' local references, 9 viewport widths, 18 SVGs, 3 social previews and '+(3+recoveryReleases.length)+' recovery file checksums');
  assert.deepEqual(issues,[]);
} finally { await browser.close(); }
