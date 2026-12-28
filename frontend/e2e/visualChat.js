import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

export function registerVisualChat({test,expect,site,fixture,eventId,eventUrl,selector}){
  for(const [width,withdrawn] of [[320,false],[1440,false],[390,true],[360,404],[768,503]])test('VI chat review and explicit dismissal at '+width,async({page},info)=>{
    await fixture(page);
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
    // The local codec test vector with a made-up output never reaches a
    // signing adapter. All transfers are declined on the host sheet.
    await page.setViewportSize({width,height:width===320?640:900});
    const chat='c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
    const chatAddress=encodeKaspaAddress(Buffer.from(chat,'hex'));
    let online=false;
    await page.route(site+'/api/address/*/utxos',route=>online?route.fulfill({json:[{
      address:chatAddress,outpoint:{transactionId:'cc'.repeat(32),index:1},
      utxoEntry:{amount:'21234567',blockDaaScore:'12445500',isCoinbase:false,scriptPublicKey:{version:0,scriptPublicKey:'20'+chat+'ac'}},
    }]}):route.fulfill({status:503,json:{error:'Unavailable'}}));
    await page.route(site+'/api/platform/chat/'+eventId+'/summary',route=>route.fulfill({json:{messages:1,links:1}}));
    const missing=typeof withdrawn==='number';
    if(missing){
      await page.route(site+'/api/platform/projects/'+eventId,r=>r.fulfill({status:withdrawn,json:{error:'No record'}}));
    }else if(withdrawn){
      await page.route(site+'/api/platform/projects/'+eventId,r=>r.fulfill({json:{project:{
        id:eventId,record:{name:'North Ridge',roots:[],contracts:[],steps:[]},ui:{review:'flagged'},
      }}}));
      await page.route(site+'/api/platform/chat/'+eventId+'/summary',async r=>{
        await page.waitForEvent('close');
        await r.abort().catch(()=>{});
      });
    }
    await page.goto(site+eventUrl);
    const frame=page.frameLocator('.ps-frame').locator('body');
    if(missing)await page.getByRole('heading',{name:withdrawn===404?'Event not found':'Could not load the event',exact:true}).waitFor();
    else if(withdrawn)await page.locator('.ps-flag').waitFor();
    else await frame.waitFor();
    await expect(page.locator('.wallet-account-trigger:visible')).toBeVisible();
    await page.evaluate(({eventId,key,chat,room})=>new Promise((resolve,reject)=>{
      const db=indexedDB.open('covex-chat-keys',1);
      db.onupgradeneeded=()=>db.result.createObjectStore('keys');
      db.onerror=()=>reject(db.error);
      db.onsuccess=()=>{
        const tx=db.result.transaction('keys','readwrite');
        tx.oncomplete=()=>{db.result.close();resolve();};
        tx.onerror=()=>reject(tx.error);
        tx.objectStore('keys').put({project:eventId,room,seat:'A',player:key,xonly:chat,
          priv:'0'.repeat(63)+'2',coins:[]},eventId+'|k|'+room+'|A');
      };
    }),{eventId,key,chat,room:missing?'league|A':'Atrium'});
    await expect(page.locator(selector)).toHaveCount(1);
    await page.locator(selector).click();
    const inspector=page.getByRole('dialog',{name:'Details',exact:true});
    await expect(inspector.getByText('Balance unavailable',{exact:true})).toBeAttached();
    await expect(inspector.getByRole('button',{name:'Review return to wallet'})).toHaveCount(0);
    online=true;
    await inspector.getByRole('button',{name:'Refresh chat balances'}).click();
    const review=inspector.getByRole('button',{name:'Review return to wallet'});
    await expect(review).toBeVisible();
    await review.click();
    const transfer=page.getByRole('dialog',{name:'Return chat funds'});
    await expect(transfer).toBeVisible();
    if(missing)await expect(transfer).toContainText('league|A');
    await expect(transfer).toContainText('0.21234567 KAS');
    await expect(transfer).toContainText(address);
    await expect(transfer).toContainText('Network fee');
    await expect(page.locator('[data-covex-details-host]')).toHaveAttribute('inert','');
    await page.screenshot({path:info.outputPath('return.png')});
    expect(await transfer.locator('.ps-sheet').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    async function checkActions(sheet,name) {
      await sheet.locator('.ps-sheet').evaluate(el=>el.scrollTo({top:el.scrollHeight,behavior:'instant'}));
      await expect(sheet.getByText('Approving in Covex Wallet',{exact:false})).toBeInViewport({ratio:1});
      for(const label of ['Decline','Continue to Covex Wallet']){
        await expect(sheet.getByRole('button',{name:label,exact:true})).toBeInViewport({ratio:1});
      }
      await page.screenshot({path:info.outputPath(name+'-actions.png')});
    }
    await checkActions(transfer,'return');
    await transfer.getByRole('button',{name:'Decline',exact:true}).click();
    await expect(review).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator(selector)).toBeFocused();
    if(withdrawn){expect(blocked).toEqual([]);return;}
    await frame.evaluate(()=>parent.postMessage({cvx:1,id:'chat-public',method:'chat.send',
      params:{room:'Atrium',seat:'A',open:true,text:'Review this exact text.'}},'*'));
    const send=page.getByRole('dialog',{name:'Review message'});
    await expect(send).toBeVisible();
    await expect(send).toContainText('Anyone can read');
    await expect(send).toContainText('Review this exact text.');
    expect(await send.locator('.ps-sheet').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:info.outputPath('send.png')});
    await checkActions(send,'send');
    await page.keyboard.press('Escape');
    await expect(send).toHaveCount(0);
    expect(blocked).toEqual([]);
  });
}
