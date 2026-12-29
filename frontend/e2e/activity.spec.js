import { test, site, expect } from './isolated.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress, schnorrXonlyHexFromAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { buildPartial, readPartial, slotDigest } from '../src/lib/platform/partialSpend.js';
import { participantTag } from '../src/lib/activityLibrary.js';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';

// Throwaway identities and fictional previous outputs, no wallet or network access.
const key = schnorr.utils.randomPrivateKey();
const signer = Buffer.from(schnorr.getPublicKey(key)).toString('hex');
const address = encodeKaspaAddress(schnorr.getPublicKey(key));
const other = encodeKaspaAddress(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
const parent = 'af'.repeat(32), contract = '53'.repeat(32), pending = '91'.repeat(32);
const owner = createHash('sha256').update('covex.mainnet.outpoints.v2:'+address).digest('hex');
const receipt = {covenant_id:contract,network:'mainnet',participant:participantTag(signer),tx_id:parent,index:2};
function example() {
  const scriptPublicKey='000020'+signer+'ac';
  const tx={version:1,lockTime:'0',subnetworkId:'00'.repeat(20),gas:'0',payload:'',
    inputs:[0,1].map(index=>({transactionId:parent,index,sequence:'0',sigOpCount:0,computeBudget:10,
      signatureScript:'',utxo:{amount:'100000000',scriptPublicKey,blockDaaScore:'5',isCoinbase:false,covenantId:null}})),
    outputs:[{value:'199000000',scriptPublicKey}]};
  const item=buildPartial({plan:{inputs:[]},funding:{coins:[{},{}]},madeBy:signer,request:{txJsonString:JSON.stringify(tx)}});
  const read=readPartial(item);
  item.sigs[0]=Buffer.from(schnorr.sign(slotDigest(read.u,read.slots[0],read.parsed),key)).toString('hex');
  return {...item,expires_ms:Date.now()+240000};
}

async function openActivity(page) {
  const item=example();
  const summary={id:item.id,signers:[signer]};
  let reviewLists=0;
  await page.setViewportSize({width:320,height:780});
  await page.route('**/api/platform/pending**', route=>{
    const url=new URL(route.request().url());
    const rows=url.searchParams.get('signer')===signer?[summary,summary]:[];
    if (rows.length && !url.pathname.endsWith(item.id)) reviewLists++;
    return route.fulfill({json:url.pathname.endsWith(item.id)?{ok:true,spend:item}:{ok:true,spends:rows,now_ms:Date.now()}});
  });
  await page.addInitScript({content:`(()=>{
    if (location.origin!=='${site}' || window!==window.top) return;
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    window.calls=[];
    window.covex=(${createCovexProvider.toString()})(async(type)=>{
      switch(type){
        case PAGE_MESSAGES.REQUEST_ACCOUNTS:case PAGE_MESSAGES.GET_ACCOUNTS:return [window.next||'${address}'];
        case PAGE_MESSAGES.GET_NETWORK:return 'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY:return window.next?'2d'.repeat(32):'${signer}';
        case PAGE_MESSAGES.GET_BALANCE:return {available:'0'};
        default:window.calls.push(type);throw Error('No financial actions');
      }
    });
    Object.defineProperty(window,'Notification',{value:class {
      static permission='default';
      static requestPermission(){window.calls.push('permission');return new Promise(resolve=>{window.deny=()=>resolve('denied');});}
      constructor(){window.calls.push('notification');}
    }});
    localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    localStorage.setItem('covex_connected_wallet','Covex');
    localStorage.setItem('covex_terms_accepted','1');
    localStorage.setItem('covex.personal.display.v1',JSON.stringify({lead:5}));
    localStorage.setItem('covex.saved-events.v1.mainnet',JSON.stringify(['${contract}']));
    localStorage.setItem('covex.event.receipts.v1',JSON.stringify([${JSON.stringify(receipt)}]));
    localStorage.setItem('covex.mainnet.outpoints.v2',JSON.stringify([{id:'${pending}',owner:'${owner}',spent:['${parent}:3'],createdAt:Date.now(),until:null}]));
    localStorage.setItem('covex:studio-drafts',JSON.stringify([{id:'${contract}',source:'Device draft'}]));
  })();`});
  await page.goto(site+'/activity');
  return {item, lists:()=>reviewLists};
}

test('P5a · granting alerts without writable storage keeps reminders private and suppresses repeat notifications',async({page})=>{
  const {lists}=await openActivity(page);
  const home=page.locator('.activity-center');
  const dismiss=home.getByRole('button',{name:/Dismiss reminder/});
  await expect(dismiss).toHaveCount(1);
  await page.evaluate(()=>{
    const write=Storage.prototype.setItem;
    window.deniedWrites=0;
    Storage.prototype.setItem=function(key,value){
      if (key==='covex.review-alerts.v1') {
        window.deniedWrites++;
        throw new DOMException('Storage blocked','SecurityError');
      }
      return write.call(this,key,value);
    };
    window.Notification.permission='granted';
    window.Notification=new Proxy(window.Notification,{
      construct(target,args){
        window.message=args;
        return Reflect.construct(target,args);
      }
    });
  });
  const enable=home.getByRole('button',{name:/Enable browser alerts/});
  const stop=home.getByRole('button',{name:/Turn off browser alerts/});
  const refresh=home.getByRole('button',{name:'Refresh',exact:true});
  async function replay() {
    await expect(refresh).toBeEnabled();
    const before=lists();
    await refresh.click();
    await expect.poll(lists).toBe(before+1);
    await expect(refresh).toBeEnabled();
    await expect(stop).toBeVisible();
  }
  await enable.click();
  await expect.poll(()=>page.evaluate(()=>window.calls)).toEqual(['notification']);
  expect(await page.evaluate(()=>window.message)).toEqual(['Covex',{
    body:'Open My activity to review a pending request.',tag:'covex-review',
  }]);
  await replay();
  await expect(dismiss).toHaveCount(1);
  await dismiss.click();
  await expect(dismiss).toHaveCount(0);
  await replay();
  await expect(dismiss).toHaveCount(0);
  expect(await page.evaluate(()=>window.deniedWrites)).toBe(2);
  expect(await page.evaluate(()=>window.calls)).toEqual(['notification']);
  await stop.click();
  await expect(enable).toBeVisible();
});

test('P4a P4b P5a isolated wallet switch, expiry, reminder denial, duplicate replay and archive',async({page})=>{
  const {item,lists}=await openActivity(page);
  const home=page.locator('.activity-center');
  const button = name=>home.getByRole('button',{name});
  const review = home.getByRole('link',{name:'Review spend'});
  await expect(review).toHaveAttribute('href','/cosign#slot.'+item.id);
  await expect(button(/Dismiss reminder/)).toHaveCount(1);
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
  const alerts=button(/Enable browser alerts/);
  await alerts.press('Enter');
  await expect.poll(()=>page.evaluate(()=>window.calls)).toEqual(['permission']);
  await expect.soft(alerts).toBeFocused({timeout:800});
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>window.calls)).toEqual(['permission']);
  await page.evaluate(()=>window.deny());
  await expect(home.getByText(/Permission denied/)).toBeVisible();
  await expect(alerts).toBeFocused({timeout:1000});
  expect(await page.evaluate(()=>window.calls)).toEqual(['permission']);
  // Two fresh snapshots after permission denial must keep one reminder,
  // even when both snapshots also contain a repeated list entry.
  const refresh=home.getByRole('button',{name:'Refresh',exact:true});
  for (let replay=0; replay<2; replay++){
    await expect(refresh).toBeEnabled();
    const before=lists();
    await refresh.click();
    await expect.poll(lists).toBe(before+1);
    await expect(refresh).toBeEnabled();
    await expect(button(/Dismiss reminder/)).toHaveCount(1);
    await expect(review).toHaveAttribute('href','/cosign#slot.'+item.id);
    await expect(home.getByText(/Permission denied/)).toBeVisible();
    expect(await page.evaluate(()=>window.calls)).toEqual(['permission']);
  }
  await button(/Dismiss reminder/).press('Enter');
  await expect(button(/Dismiss reminder/)).toHaveCount(0);
  await expect(review).toBeVisible();
  await expect(review).toBeFocused();
  await expect(review).toBeInViewport();
  const soon=home.locator('.ac-line strong.ac-soon');
  await expect(soon).toHaveText('Expiring soon');
  expect(await soon.evaluate(el=>{
    const a=el.getBoundingClientRect(),b=el.nextElementSibling.getBoundingClientRect();
    return b.top>=a.bottom-0.5 || b.left>=a.right+4;
  })).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(site+'/cosign#slot.'+item.id);
  await expect(page.getByText('Spend ID '+item.id,{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.calls)).toEqual(['permission']);
  await page.goBack();
  await expect(page).toHaveURL(site+'/activity');
  await expect(review).toHaveAttribute('href','/cosign#slot.'+item.id);
  await expect(button(/Dismiss reminder/)).toHaveCount(0);
  await page.reload();
  await expect(review).toBeVisible();
  await expect(button(/Dismiss reminder/)).toHaveCount(0);
  await expect(home.getByText(parent+':2',{exact:true})).toBeVisible();
  await button('Show account receipts').click();
  await expect(home.getByText(pending,{exact:true})).toBeVisible();
  await button('Show device receipts').click();
  await expect(home.locator('#ac-history')).not.toContainText(pending);
  await button('Show saved events').click();
  await expect(home.locator('#ac-saved-links a')).toHaveAttribute('href','/covenant/'+contract);
  await expect(home.getByText('1 unfunded draft')).toBeVisible();
  await page.evaluate(()=>localStorage.removeItem('covex:studio-drafts'));
  await button('Refresh').click();
  await expect(home.getByText('0 unfunded drafts')).toBeVisible();
  await expect(review).toBeVisible();
  await expect(home.getByText(parent+':2',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.evaluate(a=>{window.next=a;window.covex._emit('accountsChanged',[a]);},other);
  await expect(review).toHaveCount(0);
  await button('Show account receipts').click();
  await expect(home).not.toContainText(pending);
  await expect(home).not.toContainText(parent+':2');
  await expect(home.locator('#ac-saved-links a')).toHaveCount(0);
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
});

test('P4b · archiving and restoring a covenant leaves its review and receipts intact', async ({page})=>{
  const project={covenant_id:contract,txid:parent,index:2,owner:address,contract:'Garden',source:'Device design',network:'mainnet'};
  await page.addInitScript({content:`(()=>{
    if (location.origin!=='${site}' || window!==window.top) return;
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    window.calls=[];
    window.covex=(${createCovexProvider.toString()})(async(type)=>{
      switch(type){
        case PAGE_MESSAGES.REQUEST_ACCOUNTS:case PAGE_MESSAGES.GET_ACCOUNTS:return ['${address}'];
        case PAGE_MESSAGES.GET_NETWORK:return 'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY:return '${signer}';
        case PAGE_MESSAGES.GET_BALANCE:return {available:'0'};
        default:window.calls.push(type);throw Error('No financial actions');
      }
    });
    if(localStorage.getItem('fixture-ready'))return;
    localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    localStorage.setItem('covex_connected_wallet','Covex');
    localStorage.setItem('covex_terms_accepted','1');
    localStorage.setItem('covex.event.receipts.v1',JSON.stringify([${JSON.stringify(receipt)}]));
    localStorage.setItem('covex:my-covenants',JSON.stringify([${JSON.stringify(project)}]));
    localStorage.setItem('covex.mainnet.outpoints.v2',JSON.stringify([{id:'${pending}',owner:'${owner}',spent:['${parent}:3'],createdAt:Date.now(),until:null}]));
    localStorage.setItem('fixture-ready','yes');
  })();`});
  await page.setViewportSize({width:320,height:780});
  await page.goto(site+'/studio');
  const projects=page.getByRole('list',{name:'Your projects'});
  const toggle=projects.getByRole('button',{name:/Details for/});
  await toggle.click();
  const saved=()=>page.evaluate(()=>['covex:my-covenants','covex.event.receipts.v1','covex.mainnet.outpoints.v2'].map(k=>JSON.parse(localStorage.getItem(k))));
  const before=await saved();
  expect(before[0][0]).toMatchObject(project);
  expect(before[1]).toEqual([receipt]);
  expect(before[2][0].id).toBe(pending);
  await projects.getByRole('button',{name:'Archive in this browser'}).press('Enter');
  await expect(projects).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Show archived projects'})).toBeFocused();
  if(process.env.COVEX_TEST_ACTIVITY_SHOTS)await page.screenshot({fullPage:true,path:process.env.COVEX_TEST_ACTIVITY_SHOTS+'/archive.png'});
  const archives=page.getByRole('button',{name:'Show archived projects'});
  await archives.click();
  await expect(projects.getByText('Archived',{exact:true})).toBeVisible();
  await toggle.click();
  await expect(projects.getByRole('link',{name:'Inspect a spend'})).toHaveAttribute('href','/build?mode=spend');
  expect(await saved()).toEqual(before);
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
  await page.goto(site+'/activity');
  await expect(page.getByText(parent+':2',{exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'Inspect event'})).toHaveAttribute('href','/covenant/'+contract);
  await page.getByRole('button',{name:'Show account receipts'}).click();
  await expect(page.getByText(pending,{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
  await page.goto(site+'/studio');
  await page.reload();
  await expect(archives).toBeVisible();
  await expect(projects).toHaveCount(0);
  await archives.click();
  await expect(projects.getByText('Archived',{exact:true})).toBeVisible();
  await toggle.click();
  await projects.getByRole('button',{name:'Restore project'}).press('Enter');
  await expect(projects.getByText('Archived',{exact:true})).toHaveCount(0);
  await expect(toggle).toBeVisible();
  await expect(page.locator('#ide-picker-title')).toBeFocused();
  expect(await saved()).toEqual(before);
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
});

test('P4a · draft visibility and unresolved payment follow a live account switch without writing to exports', async ({page})=>{
  const drafts=[{id:contract,contract:'Garden',source:'First draft'},{id:'10'.repeat(32),contract:'Shared notes',source:'Second draft'}];
  const requests=[];
  page.on('request',req=>requests.push(req.url()));
  await page.addInitScript({content:`(()=>{
    if (location.origin!=='${site}' || window!==window.top) return;
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    const active=()=>sessionStorage.getItem('which')==='other' ? '${other}' : '${address}';
    window.covex=(${createCovexProvider.toString()})(async(type)=>{
      switch(type){
        case PAGE_MESSAGES.REQUEST_ACCOUNTS:case PAGE_MESSAGES.GET_ACCOUNTS:return [active()];
        case PAGE_MESSAGES.GET_NETWORK:return 'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY:return active()==='${address}'?'${signer}':'${schnorrXonlyHexFromAddress(other)}';
        case PAGE_MESSAGES.GET_BALANCE:return {available:'0'};
        default:sessionStorage.setItem('unexpected-write','yes');throw Error('No financial actions');
      }
    });
    window.switchFixture=which=>{sessionStorage.setItem('which',which);window.covex._emit('accountsChanged',[active()]);};
    if(localStorage.getItem('fixture-ready'))return;
    localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    localStorage.setItem('covex_connected_wallet','Covex');
    localStorage.setItem('covex_terms_accepted','1');
    localStorage.setItem('covex.mainnet.outpoints.v2',JSON.stringify([{id:'${pending}',owner:'${owner}',spent:['${parent}:3'],createdAt:Date.now(),until:null}]));
    localStorage.setItem('covex:studio-drafts',JSON.stringify(${JSON.stringify(drafts)}));
    localStorage.setItem('fixture-ready','yes');
  })();`});
  await page.setViewportSize({width:320,height:780});
  await page.goto(site+'/activity');
  const box=page.locator('.ac-drafts');
  const open=()=>box.getByText('Draft visibility',{exact:true}).click();
  const flag=name=>box.getByRole('checkbox',{name:'Only this account for '+name});
  await expect(box.getByText('2 unfunded drafts')).toBeVisible();
  await open();
  await expect(box.getByText(/does not encrypt/i)).toBeVisible();
  await flag('Garden').check();
  await expect(flag('Shared notes')).not.toBeChecked();
  const receipts=()=>page.getByRole('button',{name:'Show account receipts'}).click();
  await receipts();
  await expect(page.getByText(pending,{exact:true})).toBeVisible();
  await page.evaluate(()=>window.switchFixture('other'));
  await expect(box.getByText('1 unfunded draft')).toBeVisible();
  await open();
  await expect(box).not.toContainText('Garden');
  await expect(flag('Shared notes')).toBeVisible();
  await receipts();
  await expect(page.locator('.activity-center')).not.toContainText(pending);
  await page.evaluate(()=>window.switchFixture('original'));
  await expect(box.getByText('2 unfunded drafts')).toBeVisible();
  await open();
  await expect(flag('Garden')).toBeChecked();
  await receipts();
  await expect(page.getByText(pending,{exact:true})).toBeVisible();
  await page.goto(site+'/studio?new=1');
  await page.getByLabel('Project name').fill('Window Garden');
  await page.getByRole('button',{name:'Create project',exact:true}).click();
  await expect(page.getByTestId('ide-canvas')).toBeVisible();
  const exportCopy=async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Export',exact:true}).click()]);
    return readFile(await download.path(),'utf8');
  };
  const before=await exportCopy();
  await page.goto(site+'/activity');
  await open();
  await flag('Window Garden').check();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if(process.env.COVEX_TEST_ACTIVITY_SHOTS)await box.screenshot({path:process.env.COVEX_TEST_ACTIVITY_SHOTS+'/mobile.png'});
  await page.setViewportSize({width:768,height:1024});
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);
  if(process.env.COVEX_TEST_ACTIVITY_SHOTS)await page.screenshot({fullPage:true,path:process.env.COVEX_TEST_ACTIVITY_SHOTS+'/tablet.png'});
  await page.setViewportSize({width:1366,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
  if(process.env.COVEX_TEST_ACTIVITY_SHOTS)await box.screenshot({path:process.env.COVEX_TEST_ACTIVITY_SHOTS+'/desktop.png'});
  const prefs=await page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('covex.draft.visibility.')));
  expect(prefs).toHaveLength(2);
  for(const secret of [contract,address,other,'Window Garden','Garden'])expect(JSON.stringify(prefs)).not.toContain(secret);
  await page.goto(site+'/studio');
  const gallery=page.getByRole('region',{name:'Local projects'});
  await expect(gallery).toContainText('Window Garden');
  await page.evaluate(()=>window.switchFixture('other'));
  await expect(gallery).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('ide-picker')).toBeVisible();
  await expect(gallery).toHaveCount(0);
  await page.evaluate(()=>window.switchFixture('original'));
  await gallery.getByRole('link',{name:/Window Garden/}).click();
  expect(await exportCopy()).toBe(before);
  for(const value of prefs.flat())expect(requests.join(' ')).not.toContain(value);
  await page.goto(site+'/activity');
  await open();
  await flag('Garden').uncheck();
  await page.evaluate(()=>window.switchFixture('other'));
  await expect(box.getByText('2 unfunded drafts')).toBeVisible();
  await open();
  await expect(flag('Garden')).toBeVisible();
  await expect(box).not.toContainText('Window Garden');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('covex:studio-drafts')))).toEqual(drafts);
  expect(await page.evaluate(()=>sessionStorage.getItem('unexpected-write'))).toBeNull();
});
