import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { canonical, fingerprint } from '../src/lib/platform/publication.js';
import { signMessageWithKey } from '../src/wallet/core/signMessage.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { readFile } from 'node:fs/promises';
import { test, expect, site } from './isolated.js';

const action=(page,name)=>page.getByRole('button',{name,exact:true});
const tab=(page,name)=>action(page.locator('.local-tabs'),name).click();
const saved=page=>expect(page.getByText('Saved in this browser',{exact:true})).toBeVisible();

async function start(page) {
  await page.goto(site+'/studio?new=1');
  await action(page,'Create project').click();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  expect(page.url()).toMatch(/\/studio\/w\/local-[a-f0-9]{32}$/);
  return page.url();
}
async function write(page,file,text) {
  await page.getByLabel('Code of '+file,{exact:true}).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(text);
  await saved(page);
}
async function download(page) {
  const [file]=await Promise.all([page.waitForEvent('download'),action(page,'Export').click()]);
  return JSON.parse(await readFile(await file.path(),'utf8'));
}

test('C1a C2a · reopened CodeMirror buffers write only to their own file',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const url=await start(page);
  await tab(page,'Code');
  const files=page.getByLabel('Project files');
  await write(page,'index.html','<h1>One</h1>');
  await files.selectOption('app.js');
  await write(page,'app.js','// Two');
  await tab(page,'Source');
  await write(page,'program.sil','// Three');
  await tab(page,'Code');
  await files.selectOption('index.html');
  await write(page,'index.html','<h1>Four</h1>');
  await page.reload();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  const project=await download(page);
  expect(project.source.source).toBe('// Three');
  expect(project.files.find(f=>f.path==='app.js').data).toBe('// Two');
  expect(project.files.find(f=>f.path==='index.html').data).toBe('<h1>Four</h1>');
  await page.goto(site+'/studio?import=1');
  await page.locator('input[type=file]').setInputFiles({
    name:'copy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project)),
  });
  await action(page,'Import copy').click();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  expect(page.url()).not.toBe(url);
  await expect(page.locator('iframe.local-preview')).toHaveCount(0);
  expect(await download(page)).toEqual(project);
});

test.describe('Opaque preview isolation',()=>{
  test.use({serviceWorkers:'allow'});
  test('C4b · Preview keeps the exact mixed-case HTML path after a reload', async({page})=>{
    // The built-in block script reads navigator.serviceWorker in every frame.
    // Opaque sandbox documents throw on that getter. Block registration at the
    // prototype before any script runs instead. Keep all page errors fatal.
    await page.context().addInitScript(()=>{
      if (typeof ServiceWorkerContainer!=='undefined' &&
            Object.getOwnPropertyDescriptor(ServiceWorkerContainer.prototype,'register')?.writable) {
        Object.defineProperty(ServiceWorkerContainer.prototype,'register',{
          value:async()=>{ throw new Error('Offline preview disallows service workers'); },
          configurable:false, writable:false,
        });
      }
    });
    const workers=[];
    page.context().on('serviceworker', worker=>workers.push(worker.url()));
    await start(page);
    await tab(page,'Code');
    const filename='docs/Proof.HtMl';
    await page.getByLabel('New filename').fill(filename);
    await action(page,'Add file').click();
    await write(page,filename,'<h1>Local proof page</h1>');
    await page.reload();
    await expect(page.getByTestId('ide-canvas')).toBeVisible();
    await tab(page,'Preview');
    expect(await page.evaluate(()=>!('serviceWorker' in navigator) ||
      Object.getOwnPropertyDescriptor(ServiceWorkerContainer.prototype,'register').writable===false)).toBe(true);
    await expect(page.locator('iframe.local-preview')).toHaveAttribute('sandbox','');
    const select=page.getByLabel('Preview page');
    await expect(select.locator('option').filter({hasText:filename})).toHaveCount(1);
    await select.selectOption(filename);
    await expect(page.frameLocator('iframe.local-preview').getByRole('heading',{name:'Local proof page'})).toBeVisible();
    expect(workers).toEqual([]);
  });
});

test('C2b · a private unsaved revision has a recovery link and discard preserves the stored copy',async({page,context})=>{
  await page.setViewportSize({width:320,height:780});
  const url=await start(page);
  const title=page.getByLabel('Project name');
  await title.fill('First revision');
  await saved(page);
  const other=await context.newPage();
  await other.goto(url);
  const external=other.getByLabel('Project name');
  await expect(external).toHaveValue('First revision');
  await external.fill('Saved elsewhere');
  await saved(other);
  await title.fill('Unsaved name');
  await expect(page.getByText(/Another tab saved changes/)).toBeVisible();
  const leave=page.getByRole('link',{name:'All projects'});
  page.once('dialog',dialog=>dialog.accept());
  await leave.click();
  const resume=page.getByRole('link',{name:/Resume unsaved project/});
  await expect(resume).toHaveAttribute('href',new URL(url).pathname);
  await expect(resume).not.toContainText('Unsaved name');
  await expect(page.getByRole('button',{name:/Remove (Saved elsewhere|Unsaved name)/})).toHaveCount(0);
  await resume.click();
  await expect(title).toHaveValue('Unsaved name');
  const discard=action(page,'Discard unsaved edits');
  page.once('dialog',dialog=>dialog.dismiss());
  await discard.click();
  await expect(title).toHaveValue('Unsaved name');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  page.once('dialog',dialog=>dialog.accept());
  await discard.click();
  const original=page.getByRole('link',{name:/Saved elsewhere/});
  await expect(original).toBeVisible();
  await expect(resume).toHaveCount(0);
  await original.click();
  await expect(title).toHaveValue('Saved elsewhere');
  await saved(page);
});

test('C2b · browser Back during a failed save keeps edits in this tab without replacing another revision',async({page,context})=>{
  await page.goto(site);
  await page.getByRole('navigation',{name:'Project shortcuts'}).getByRole('link',{name:'Start blank'}).click();
  await action(page,'Create project').click();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  const url=page.url();
  const name=page.getByLabel('Project name');
  await name.fill('Original name');
  await saved(page);
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      const request=put.apply(this,args);
      if(this.name==='current' && this.transaction.db.name==='covex.studio.local'){
        IDBObjectStore.prototype.put=put;
        this.transaction.abort();
      }
      return request;
    };
  });
  await name.fill('First unsaved');
  await expect(page.getByText(/Not saved. Check free space/)).toBeVisible();
  await name.fill('Last unsaved');
  await page.goBack();
  await expect(page).toHaveURL(site+'/');
  const other=await context.newPage();
  await other.goto(url);
  const external=other.getByLabel('Project name');
  await expect(external).toHaveValue('Original name');
  await external.fill('Separate tab');
  await saved(other);
  await page.goForward();
  await expect(page).toHaveURL(url);
  await expect(name).toHaveValue('Last unsaved');
  await expect(page.getByText(/Another tab saved changes/)).toBeVisible();
  expect((await download(page)).source.name).toBe('Last unsaved');
  await action(page,'Save as copy').click();
  await expect(page).not.toHaveURL(url);
  await expect(name).toHaveValue('Last unsaved');
  await saved(page);
  await page.goBack();
  await expect(page).toHaveURL(url);
  await expect(name).toHaveValue('Separate tab');
  await saved(page);
});

test('C2b · aborted save keeps the earlier version, offers export and retries',async({page,context})=>{
  const url=await start(page);
  await page.getByLabel('Project name').fill('Earlier');
  await saved(page);
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==='current' && this.transaction.db.name==='covex.studio.local'){
        IDBObjectStore.prototype.put=put;
        const request=put.apply(this,args);
        this.transaction.abort();
        return request;
      }
      return put.apply(this,args);
    };
  });
  await page.getByLabel('Project name').fill('Later');
  await expect(page.getByText(/Not saved. Check free space/)).toBeVisible();
  expect((await download(page)).source.name).toBe('Later');
  const other=await context.newPage();
  await other.goto(url);
  await expect(other.getByLabel('Project name')).toHaveValue('Earlier');
  await action(page,'Retry save').click();
  await saved(page);
  await other.getByLabel('Project name').fill('Separate edits');
  await expect(other.getByText(/Another tab saved changes/)).toBeVisible();
  await action(other,'Save as copy').click();
  await expect(other).not.toHaveURL(url);
  await expect(other.getByLabel('Project name')).toHaveValue('Separate edits');
  await page.reload();
  await expect(page.getByLabel('Project name')).toHaveValue('Later');
});

test('C1b · an unrelated account cannot view or edit the saved owner workspace',async({page})=>{
  const id='bc'.repeat(32);
  await page.goto(site+'/studio');
  await page.evaluate(cid=>localStorage.setItem('covex:my-covenants',JSON.stringify([{
    covenant_id:cid,txid:'ad'.repeat(32),index:0,owner:'synthetic-owner',contract:'OwnerName',
    source:'Private marker',network:'mainnet',
  }])),id);
  await page.goto(site+'/studio/w/'+id);
  await expect(action(page,'Inspect published design')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/OwnerName|Private marker|synthetic-owner/);
  await expect(page.getByTestId('ide-canvas')).toHaveCount(0);
  await expect(page.locator('iframe.ide-frame')).toHaveCount(0);
});

test('C3 C7 · changed inputs invalidate compiler output and review uses one saved copy',async({page})=>{
  const compiler=[];
  await page.route(site+'/api/compile',route=>{
    expect(route.request().method()).toBe('POST');
    compiler.push(route.request().postDataJSON());
    return route.fulfill({json:{success:true,contract_name:'Offline',compiler_version:'synthetic-fixture',script_hex:'51'}});
  });
  const url=await start(page);
  await tab(page,'Source');
  await write(page,'program.sil','contract Offline(int limit) {}');
  await page.getByText('Inputs and review',{exact:true}).click();
  await page.getByLabel('limit · int').fill('20');
  await saved(page);
  expect(compiler).toHaveLength(0);
  await action(page,'Send to compiler').click();
  await expect(page.getByText(/synthetic-fixture/)).toBeVisible();
  expect(Object.keys(compiler[0]).sort()).toEqual(['constructor_args','source']);
  await page.getByLabel('limit · int').fill('24');
  await saved(page);
  await expect(action(page,'Save copy for review in Build')).toHaveCount(0);
  await action(page,'Send to compiler').click();
  await action(page,'Save copy for review in Build').click();
  await expect(page).toHaveURL(/build\?draft=[a-f0-9]{64}$/);
  const review=page.url();
  await page.goto(url);
  await tab(page,'Source');
  await page.getByText('Inputs and review',{exact:true}).click();
  await action(page,'Return to saved review').click();
  await expect(page).toHaveURL(review);
  expect(compiler).toHaveLength(2);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('covex:studio-drafts')).length)).toBe(1);
});

test('L2 L4 · moving and correcting rules keeps focus on the intended condition',async({page})=>{
  await page.goto(site+'/design?start=vault');
  const required=page.getByLabel('Approvals required',{exact:true});
  await required.selectOption('4');
  await expect(required).toHaveAttribute('aria-invalid','true');
  await expect(required).toBeFocused();
  await expect(page.getByText('Choose at most 3 approvals or add another signer.')).toBeVisible();
  await required.selectOption('2');
  await expect(required).toHaveAttribute('aria-invalid','false');
  const delay=page.locator('[data-path="1"] button[data-rule="time"]');
  await delay.click();
  await action(page,'Move down').click();
  await expect(delay).toBeFocused();
  await expect(delay.locator('..')).toHaveAttribute('data-step','1');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(delay).toBeFocused();
  await expect(delay.locator('..')).toHaveAttribute('data-step','0');
  await expect(page.getByText(/Claim and refund can compete/)).toBeVisible();
});

test('L3b · returning from unsupported code requires comparison and keeps a copy',async({page})=>{
  await page.goto(site+'/design?start=vault');
  await action(page,'Advanced').click();
  const raw=page.getByLabel('Redeem hex or assembly');
  await raw.fill('ff');
  await action(page,'Return to rules').click();
  await expect(page.getByRole('dialog',{name:'Compare code and rules'})).toBeVisible();
  await action(page,'Keep editing code').click();
  await expect(raw).toHaveValue('ff');
  await action(page,'Return to rules').click();
  await action(page,'Keep a copy and return to rules').click();
  await action(page,'Restore raw code').click();
  await expect(raw).toHaveValue('ff');
  const archived=await download(page);
  expect(archived.artifact).toEqual({format:'raw',bytes:'ff'});
});

test('O1b remove one local design after export without disturbing another draft, review or receipt', async({page})=>{
  await page.setViewportSize({width:320,height:780});
  const first=await start(page);
  await tab(page,'Code');
  await write(page,'index.html','<h1>Keep this draft</h1>');
  const second=await start(page);
  await tab(page,'Code');
  await write(page,'index.html','<h1>Export this one</h1>');
  const id=second.split('/').pop();
  const receipt={id:'a'.repeat(64),spent:['b'.repeat(64)+':1'],createdAt:Date.now(),until:null};
  await page.evaluate(row=>{
    localStorage.setItem('covex.mainnet.outpoints.v2',JSON.stringify([row]));
    localStorage.setItem('covex:studio-funding:'+'d'.repeat(64),'unresolved');
  },receipt);
  await page.goto(site+'/studio?pick=1');
  const target=page.locator('.local-list a[href="/studio/w/'+id+'"]');
  await target.waitFor();
  const remove=target.locator('..').getByRole('button',{name:/Remove/});
  await remove.click({timeout:4000});
  const dialog=page.getByRole('dialog',{name:'Remove local project'});
  await expect(dialog).toContainText('unresolved');
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  await remove.click();
  const [backup]=await Promise.all([page.waitForEvent('download'),dialog.getByText('Export first').click()]);
  const data=JSON.parse(await readFile(await backup.path(),'utf8'));
  expect(data.files.find(f=>f.path==='index.html').data).toBe('<h1>Export this one</h1>');
  expect(JSON.stringify(data)).not.toContain(receipt.id);
  await dialog.getByLabel('I understand').check();
  await dialog.getByRole('button',{name:'Remove this copy'}).click();
  await expect(target).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.local-list a')).toHaveCount(1);
  const stores=await page.evaluate(async key=>{
    const db=await new Promise(resolve=>{const open=indexedDB.open('covex.studio.local');open.onsuccess=()=>resolve(open.result);});
    const names=['current','previous','index'];
    const tx=db.transaction(names);
    const counts=await Promise.all(names.map(name=>new Promise(resolve=>{
      const req=tx.objectStore(name).count(key);req.onsuccess=()=>resolve(req.result);
    })));
    db.close();
    return {counts,journal:JSON.parse(localStorage.getItem('covex.mainnet.outpoints.v2')),review:localStorage.getItem('covex:studio-funding:'+'d'.repeat(64))};
  },id);
  expect(stores).toEqual({counts:[0,0,0],journal:[receipt],review:'unresolved'});
  await page.goto(first);
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  expect((await download(page)).files.find(f=>f.path==='index.html').data).toBe('<h1>Keep this draft</h1>');
});

test('O1b a fresh review in another tab blocks removal even before the next design revision', async({page})=>{
  const id=(await start(page)).split('/').pop();
  await page.goto(site+'/studio?pick=1');
  const item=page.locator('.local-list a[href="/studio/w/'+id+'"]');
  await item.locator('..').getByRole('button',{name:/Remove/}).click();
  const dialog=page.getByRole('dialog',{name:'Remove local project'});
  await dialog.getByLabel('I understand').check();
  await page.evaluate(async id=>{
    const db=await new Promise(resolve=>{const open=indexedDB.open('covex.studio.local');open.onsuccess=()=>resolve(open.result);});
    const tx=db.transaction(['current'],'readwrite');
    const store=tx.objectStore('current');
    const req=store.get(id);
    req.onsuccess=()=>store.put({...req.result,review:{id:'b'.repeat(64)}},id);
    await new Promise(resolve=>{tx.oncomplete=resolve;});
    db.close();
  },id);
  await dialog.getByRole('button',{name:'Remove this copy'}).click();
  await expect(dialog.getByText('The project or its Build review changed.',{exact:false})).toBeVisible();
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.reload();
  await expect(item).toBeVisible();
});

test('O1a C2 · opening shared source never overwrites a draft or sends new source in a query', async({page})=>{
  const original='previous buffer';
  const shared='// shared terms\ncontract Garden() {}\n';
  const token=Buffer.from(shared).toString('base64url');
  const sent=[];
  page.on('request',req=>sent.push(req.url().split('#')[0]));
  await page.goto(site+'/build');
  await page.evaluate(source=>sessionStorage.setItem('covex.sandbox.draft.v1',JSON.stringify({source})),original);
  const old=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('covex.sandbox.draft.v1')).source);
  await page.goto(site+'/sandbox?s='+token);
  const copy=page.getByRole('button',{name:'Open as new file'});
  await expect(copy).toBeVisible();
  expect(await old()).toBe(original);
  await expect(page).toHaveURL(/\/build#source=/);
  sent.length=0;
  await page.reload();
  await expect(page.getByLabel('Shared source preview')).toHaveValue(shared);
  expect(await old()).toBe(original);
  await copy.click();
  await expect(page).toHaveURL(/\/build\?file=[a-f0-9]{32}$/);
  const id=new URL(page.url()).searchParams.get('file');
  const saved=await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),'covex.source.workspace.v1.mainnet.'+id);
  expect(saved.buffers.silverscript).toBe(shared);
  expect(await old()).toBe(original);
  expect(sent.some(url=>url.includes(token)||url.includes('shared%20terms'))).toBe(false);
  await page.goto(site+'/build#source=invalid-token');
  await expect(page.getByRole('alert').filter({hasText:'source link'})).toBeVisible();
  await expect(copy).toHaveCount(0);
  expect(await old()).toBe(original);
});

test('C1b · a connected non-owner can inspect a verified publication and edit only its public copy', async ({page}) => {
  // A throwaway fixture authenticates the public record. The separate viewer
  // has a read-only provider, with no signing or transaction capability.
  const ownerKey = schnorr.utils.randomPrivateKey();
  const owner = schnorr.getPublicKey(ownerKey);
  const viewer = schnorr.getPublicKey(schnorr.utils.randomPrivateKey());
  const address = encodeKaspaAddress(viewer);
  const id = 'ab'.repeat(32), cid = 'bc'.repeat(32);
  const html = '<!doctype html>\n<title>Public fixture</title>';
  const source = 'contract Published {}';
  const file = {size:Buffer.byteLength(html),sha256:fingerprint(html)};
  const hash = fingerprint('index.html\nindex.html ' + file.size + ' ' + file.sha256 + '\n');
  const record = {
    name:'Public design', contracts:[{name:'Published',source}],
    roots:[{contract:'Published',covenant_id:cid}],
    ui:{digest:hash,entry:'index.html',files:{'index.html':file}},
  };
  const digest = fingerprint(canonical(record));
  const message = ['Covex creator platform','purpose: project','target: '+id,'digest: '+digest,'nonce: fixture'].join('\n');
  const project = {
    id,record,digest,owner_address:encodeKaspaAddress(owner),owner_xonly:Buffer.from(owner).toString('hex'),
    signed_message:message,signature:signMessageWithKey(message,ownerKey),
    compiled:{Published:{source_sha256:fingerprint(source)}},ui:{version:2,digest:hash,review:'passed'},
  };
  const savedOwner = {covenant_id:cid,txid:'ad'.repeat(32),index:0,owner:project.owner_address,
    contract:'Private contract',source:'Private marker',network:'mainnet'};
  const reads = [];
  let corrupt = true;
  await page.route(site+'/api/platform/projects**', route => {
    const req = route.request();
    expect(req.method()).toBe('GET');
    const path = new URL(req.url()).pathname.slice('/api/platform/projects'.length);
    reads.push(path);
    if (!path) return route.fulfill({json:{ok:true,projects:[{id,record}]}});
    if (path === '/'+id) return route.fulfill({json:{ok:true,project}});
    if (path === '/'+id+'/source/2/index.html') return route.fulfill({body:corrupt ? html.replace('fixture','changed') : html});
    return route.fallback();
  });
  await page.addInitScript({content:`(()=>{
    if (location.origin!=='${site}' || window!==window.top) return;
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    window.calls=[];
    window.covex=(${createCovexProvider.toString()})(async type=>{
      switch(type){
        case PAGE_MESSAGES.REQUEST_ACCOUNTS:case PAGE_MESSAGES.GET_ACCOUNTS:return ['${address}'];
        case PAGE_MESSAGES.GET_NETWORK:return 'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY:return '${Buffer.from(viewer).toString('hex')}';
        case PAGE_MESSAGES.GET_BALANCE:return {available:'0'};
        default:window.calls.push(type);throw Error('Read-only test provider');
      }
    });
    localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    localStorage.setItem('covex_connected_wallet','Covex');
    localStorage.setItem('covex_terms_accepted','1');
    localStorage.setItem('covex:my-covenants',JSON.stringify([${JSON.stringify(savedOwner)}]));
  })();`});
  await page.goto(site+'/studio/w/'+cid);
  await expect(page.locator('.wallet-account-trigger').first()).toHaveAttribute('title',new RegExp('^'+address));
  await action(page,'Inspect published design').click();
  await page.getByText('Published source',{exact:true}).click();
  await expect(page.locator('pre').filter({hasText:source})).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/Private marker|Private contract/);
  await expect(page.getByTestId('ide-canvas')).toHaveCount(0);
  await expect(page.locator('.studio-restore').getByRole('button')).toHaveCount(1);
  const copy = action(page,'Copy public design');
  await copy.click();
  await expect(page.locator('.studio-restore [role="status"]').last()).toContainText('does not match the published SHA-256');
  await expect(page).toHaveURL(site+'/studio/w/'+cid);
  corrupt = false;
  await copy.click();
  await expect(page).toHaveURL(/\/studio\/w\/local-[a-f0-9]{32}$/);
  await expect(page.getByLabel('Project name')).toHaveValue('Copy of Public design');
  const projectCopy = await download(page);
  expect(projectCopy.source.source).toBe(source);
  expect(projectCopy.files.find(f=>f.path==='index.html').data).toBe(html);
  expect(JSON.stringify(projectCopy)).not.toContain('Private marker');
  expect(JSON.stringify(projectCopy)).not.toContain(project.owner_address);
  await tab(page,'Code');
  await write(page,'index.html','<title>Local edit</title>');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('covex:my-covenants')))).toEqual([savedOwner]);
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
  expect(reads.filter(path=>path.endsWith('/source/2/index.html'))).toHaveLength(2);
});
