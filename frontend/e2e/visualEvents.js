import { hash, game, row, tip } from './chessFixture.js';

// Measure text against every painted gold stop, including the darkest end.
function hallContrast(el) {
  const css=getComputedStyle(el);
  const luminance=color=>{
    const rgb=color.match(/[\d.]+/g).map(Number);
    if(rgb.length!==3)throw new Error('Expected an opaque color');
    const [r,g,b]=rgb.map(n=>n<=10.31475?n/3294.6:((n/255+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  };
  const stops=css.backgroundImage.match(/rgba?\([^)]+\)/g) || [css.backgroundColor];
  const text=luminance(css.color);
  if(Number(css.opacity)!==1)return 0;
  return Math.min(...stops.map(color=>{
    const fill=luminance(color);
    return (Math.max(text,fill)+.05)/(Math.min(text,fill)+.05);
  }));
}

// A site's own Contract details action reports page.chrome via the real
// site kit. It may open the host sheet, but cannot take ownership of it.
export function registerEventInspection({test,expect,site,fixture,eventId,eventUrl,selector,controlIssues}) {
  const full=process.env.COVEX_VISUAL_ROUTES==='1';
  test('VI mixed case chess links resolve the indexed game',async({page})=>{
    await fixture(page);
    const table='ab'.repeat(32), origin='cd'.repeat(32);
    const games=[];
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,
      templates:[{kind:'chess',title:'Chess',listed:true,template_hash:table,clock_initial_daa:6000}]}}));
    await page.route('**/api/chess/table/*/games?*',r=>{
      games.push(new URL(r.request().url()).pathname);
      return r.fulfill({json:{games:[{...row,genesis_tx_id:origin,status:'live'}]}});
    });
    await page.goto(site+'/c/chess/'+table.toUpperCase()+'/'+origin.toUpperCase());
    await expect(page.locator('[data-clock="white"]')).toBeVisible({timeout:4000});
    expect(games.length).toBeGreaterThan(0);
    expect(new Set(games)).toEqual(new Set(['/api/chess/table/'+table+'/games']));
    await page.locator(selector).click();
    await expect(page.locator('.cd-instance-line')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(selector)).toBeFocused();
  });
  for(const width of [390,1440])test('VI chess Details marks a saved position until the index recovers '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:900});
    await fixture(page);
    let down=false;
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,
      templates:[{kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000}]}}));
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill(down
      ? {status:503,json:{error:'Index offline'}}
      : {json:{games:[{...row,status:'live'}]}}));
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    await page.locator('[data-clock="white"]').waitFor({timeout:5000});
    const action=page.locator(selector);
    await action.click();
    const panel=page.getByRole('dialog',{name:'Details',exact:true});
    const warning=panel.getByRole('status').filter({hasText:'Last known position'});
    await expect(panel.locator('.cd-instance-line')).toBeVisible();
    await expect(warning).toHaveCount(0);
    down=true;
    const network=state=>page.evaluate(event=>window.dispatchEvent(new Event(event)),state);
    await network('offline');
    await expect(warning).toBeInViewport();
    await expect(panel).not.toContainText('reported unspent');
    await network('online');
    await page.locator('.chg-page .cg-fine').filter({hasText:'Index offline'}).waitFor({timeout:5000});
    await page.screenshot({path:info.outputPath('chess-refresh-failed.png')});
    await expect(warning).toBeInViewport({timeout:1500});
    await expect(panel).toContainText('last recorded coin');
    await expect(panel).not.toContainText('Unspent output');
    await expect(panel).not.toContainText('value locked');
    await expect(panel.locator('.cd-instance-line')).toBeVisible();
    down=false;
    await network('offline');
    await network('online');
    await expect(warning).toHaveCount(0);
    await expect(panel).toContainText('current coin');
    await expect(panel).toContainText('Unspent output');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(action).toBeFocused();
  });
  test('VI chess reconnect waits for a new read after a tab switch',async({page})=>{
    await fixture(page);
    let hold=false;
    const gate=Promise.withResolvers();
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[]}}));
    await page.route('**/api/chess/table/*/games?*',async r=>{
      if(hold)await gate.promise;
      return r.fulfill({json:{games:[{...row,status:'live'}]}});
    });
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    await page.locator('[data-clock="white"]').waitFor({timeout:5000});
    await page.locator(selector).click();
    const panel=page.getByRole('dialog',{name:'Details',exact:true});
    await expect(panel).toContainText('Unspent output');
    hold=true;
    try {
      const refreshing=page.waitForRequest('**/api/chess/table/*/games?*');
      await page.evaluate(()=>{
        for(const hidden of [true,false]){
          Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
          document.dispatchEvent(new Event('visibilitychange'));
        }
        delete document.hidden;
      });
      await refreshing;
      await expect(panel).toContainText('Last known position',{timeout:1500});
      await expect(panel).not.toContainText('Unspent output');
    } finally { gate.resolve(); }
    await expect(panel).toContainText('Unspent output');
  });
  for(const phase of ['waiting','seated','opening_spent'])test('VI chess deposit evidence for '+phase,async({page},info)=>{
    await fixture(page);
    const seat=phase==='seated';
    const opening={...row,status:phase,member:seat?'seat':'opening',white_pk:null,black_pk:seat?row.black_pk:null,
      state:seat?{member:'seat',fields:{opener_pk:row.white_pk,joiner_pk:row.black_pk,deposit:row.deposit_sompi}}:null,
      forfeit_after_daa:12000,current_coin:{...row.current_coin,
      unspent:phase!=='opening_spent',value_sompi:seat?1000000000:500000000}};
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[]}}));
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[opening]}}));
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    const view=page.locator('[data-chess-game]');
    await expect(view).toBeVisible();
    if(phase==='opening_spent')await page.screenshot({path:info.outputPath('opening-clock.png'),fullPage:true});
    await expect.soft(view.locator('.chg-clock-id')).toHaveCount(0,{timeout:1000});
    await expect.soft(view.locator('.chg-clock-daa')).toHaveCount(0,{timeout:1000});
    await expect.soft(view.locator('[data-clock][aria-label$="unavailable"]')).toHaveCount(2,{timeout:1000});
    if(phase==='opening_spent'){
      await page.screenshot({path:info.outputPath('opening-spent.png'),fullPage:true});
      await expect(view).toContainText('Opening deposit 5 KAS');
      await expect(view).not.toContainText('Both deposits');
      await expect(view).toContainText('joined or cancelled');
      await expect(view.getByRole('button',{name:'Refresh board'})).toBeVisible();
    }else{
      await expect(view).toContainText(seat?'Both deposits are locked':'opening deposit is still locked');
      await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
      await expect(view).not.toContainText('locked',{timeout:1500});
      if(seat){
        await expect(view).toContainText('12,000 DAA');
        await expect(view.locator('[data-action="forfeit"]')).toBeDisabled();
        await expect(view.locator('[data-action="reveal"]')).toBeDisabled();
      }
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await expect(view).toContainText(seat?'Both deposits are locked':'opening deposit is still locked');
      if(seat)await expect(view.locator('[data-action="forfeit"]')).toBeEnabled();
    }
    await expect(page.locator(selector)).toHaveCount(1);
  });
  test('VI chess opening uses the recorded table clock before play',async({page})=>{
    await fixture(page);
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,
      templates:[{kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:18000}]}}));
    const opening={...row,status:'waiting',white_pk:null,black_pk:null,state:null,member:'opening',
      current_coin:{...row.current_coin,value_sompi:row.deposit_sompi}};
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[opening]}}));
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    await expect(page.locator('.chg-clock-daa')).toHaveText(['18,000 DAA','18,000 DAA']);
    await expect(page.locator('.chg-clock-time')).toHaveText(['30:00','30:00']);
  });
  test('VI chess Details ignores an unconfirmed gross amount from an older index',async({page})=>{
    await fixture(page);
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[]}}));
    const prior={...row,status:'live',current_coin:{...row.current_coin,unspent:null}};
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[prior]}}));
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    await page.locator('[data-clock="white"]').waitFor({timeout:5000});
    await page.locator(selector).click();
    const panel=page.getByRole('dialog',{name:'Details',exact:true});
    await expect(panel.locator('.cd-instance-line')).toContainText('Amount unavailable',{timeout:1500});
    await expect(panel).not.toContainText('10 KAS');
    await expect(panel).toContainText('spend status unavailable');
  });
  test('VI chess paid game distinguishes a payout from a retained fee',async({page})=>{
    await fixture(page);
    const paid={...row,status:'ended',state:{...row.state,fields:{...row.state.fields,status:6}},
      current_coin:{...row.current_coin,unspent:false,value_sompi:20000000}};
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[]}}));
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[paid]}}));
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    const view=page.locator('[data-chess-game]');
    await expect(view).toContainText('Draw, paid out');
    await expect(view).not.toContainText('fee remains in this game coin',{timeout:1000});
    await expect(view).toContainText('Fee balance unverified');
    await expect(view.locator('[data-action="owner-claim"]')).toHaveCount(0);
    await expect(view.getByRole('button',{name:'Refresh board'})).toBeVisible();
  });
  test('VI chess index failure never becomes an empty result',async({page})=>{
    await fixture(page);
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,templates:[]}}));
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({status:503,json:{error:'Index offline'}}));
    await page.goto(site+'/studio/games/chess/'+hash+'/'+game);
    await page.locator('.chg-page .cg-fine').filter({hasText:'Index offline'}).waitFor({timeout:5000});
    await page.locator(selector).click();
    const link=page.getByRole('region',{name:'Game link'});
    await expect(link).toContainText('The game index is unavailable.',{timeout:1000});
    await expect(link).not.toContainText('no confirmed record');
    await expect(link).toContainText('Game fee unavailable');
    await expect(link).toContainText(game);
  });
  for(const width of [390,1440])test('VI unindexed chess keeps identity during a source outage '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:900});
    await fixture(page);
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[]}}));
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[]}}));
    let down=true;
    await page.route(site+'/covenant-spec/chess.json',r=>down?r.fulfill({status:503}):r.fallback());
    await page.goto(site+'/c/chess/'+hash+'/'+game);
    await page.getByText('This game is not in the table index yet.',{exact:true}).waitFor({timeout:6000});
    const action=page.locator(selector);
    await expect(action).toHaveCount(1);
    await action.click();
    const panel=page.getByRole('dialog',{name:'Details',exact:true});
    const retry=panel.getByRole('button',{name:'Retry source lookup'});
    await expect(retry).toBeVisible();
    await page.screenshot({path:info.outputPath('chess-source-unavailable.png')});
    const identity=panel.getByRole('region',{name:'Game link'});
    await expect(identity).toBeVisible();
    await expect(identity).toContainText(hash);
    await expect(identity).toContainText(game);
    await expect(identity).toContainText('Game fee unavailable');
    await expect(panel).not.toContainText('Unspent output');
    down=false;
    await retry.click();
    await expect(panel.locator('[data-covenant-details="chess"]')).toBeVisible();
    await expect(identity).toBeVisible();
    await page.screenshot({path:info.outputPath('chess-source-restored.png')});
    await page.keyboard.press('Escape');
    await expect(action).toBeFocused();
  });
  test('VI site kit repeated shares retain markup and exact locked values',async({page})=>{
    await fixture(page);
    await page.addInitScript(()=>{
      if(self!==top)return;
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{
        if(window.blocked)throw new DOMException('Denied','NotAllowedError');
      }}});
      document.execCommand=()=>false;
    });
    await page.route(site+'/api/site-bundle/'+eventId+'/1/index.html',r=>r.fulfill({
      contentType:'text/html',body:'<!doctype html><meta name="covex:layout" content="integrated">'+
        '<button data-covex="share" data-covex-copied="Copied"><svg width="12" height="12"></svg><span>Share event</span></button>'+
        '<output data-covex="locked"></output><script src="/site-sdk/v1.js"></script>',
    }));
    await page.goto(site+eventUrl);
    await page.locator('.ps-page[data-layout="integrated"]').waitFor({timeout:6000});
    const frame=page.frameLocator('.ps-frame'), button=frame.getByRole('button');
    await button.evaluate(el=>{window.original=el.querySelector('span');});
    await button.click();
    await expect(button).toHaveText('Copied');
    await button.click();
    await button.evaluate(()=>window.Covex.page.info());
    await expect.soft(button).toHaveText('Share event',{timeout:2400});
    expect.soft(await button.evaluate(el=>!!el.querySelector('svg')&&window.original===el.querySelector('span'))).toBe(true);
    await button.click();
    await expect(button).toHaveText('Copied');
    await page.evaluate(()=>{window.blocked=true;});
    await button.click();
    await expect(page.locator('.ps-toast')).toBeVisible();
    await button.evaluate(()=>window.Covex.page.info());
    await expect.soft(button).toHaveText('Share event',{timeout:400});
    for(const [value,expected] of [
      ['1','0.00000001 KAS'], ['100000003','1.00000003 KAS'],
      ['18446744073709551615','184,467,440,737.09551615 KAS'],
      [null,'Amount unavailable'], ['0','0 KAS'], [Number.MAX_SAFE_INTEGER+1,'Amount unavailable'],
    ]){
      await page.locator('.ps-frame').evaluate((el,locked_sompi)=>{
        el.contentWindow.postMessage({cvx:1,event:'info',data:{locked_sompi}},'*');
      },value);
      await expect(frame.locator('output')).toHaveText(expected);
    }
  });
  test('VI event instance navigation replaces the old frame and share context',async({page})=>{
    await fixture(page);
    await page.route(url=>url.origin===site && url.pathname==='/api/site-bundle/'+eventId+'/1/index.html',r=>r.fulfill({
      contentType:'text/html',body:'<!doctype html><meta name="covex:layout" content="integrated">'+
        '<button>Inspect link</button><script src="/site-sdk/v1.js"></script>',
    }));
    const a=eventUrl+'/'+'a'.repeat(64), b=eventUrl+'/'+'b'.repeat(64);
    await page.goto(site+a+'?p.round=1');
    const frame=page.frameLocator('.ps-frame').getByRole('button',{name:'Inspect link'});
    const ready=async()=>{
      await page.locator('.ps-page[data-layout="integrated"]').waitFor({timeout:6000});
      await expect(page.locator(selector)).toHaveCount(1);
      return frame.evaluate(async()=>({
        info:(await window.Covex.page.info()).url,
        share:(await window.Covex.page.shareCard()).url,
        fromPrevious:!!window.previousInstance,
      }));
    };
    const context=(path,round)=>({info:site+path,share:site+path.replace('/studio/c/','/covenant/e/')+'?p.round='+round,fromPrevious:false});
    expect(await ready()).toEqual(context(a,1));
    await frame.evaluate(()=>{window.previousInstance=true;});
    await page.evaluate(path=>{
      history.pushState({},'',path);
      dispatchEvent(new PopStateEvent('popstate'));
    },b+'?p.round=2');
    await expect(page.locator('.ps-frame')).toHaveAttribute('src',new RegExp('#covenant=b{64}$'));
    expect(await ready()).toEqual(context(b,2));
    await page.goBack();
    await expect(page.locator('.ps-frame')).toHaveAttribute('src',new RegExp('#covenant=a{64}$'));
    expect(await ready()).toEqual(context(a,1));
  });
  test('VI event share preview leaves the clipboard alone and reports blocked copies',async({page})=>{
    await fixture(page);
    await page.addInitScript(()=>{
      if(self!==top)return;
      window.copies=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
        window.copies.push(text);
        if(!window.allowCopy)throw new DOMException('Blocked','NotAllowedError');
      }}});
      document.execCommand=()=>false;
    });
    await page.route(url=>url.origin===site && url.pathname==='/api/site-bundle/'+eventId+'/1/index.html',r=>r.fulfill({
      contentType:'text/html',body:'<!doctype html><meta name="covex:layout" content="integrated">'+
        '<button data-covex="share" data-covex-copied="Copied">Share event</button><script src="/site-sdk/v1.js"></script>',
    }));
    await page.goto(site+eventUrl+'?p.round=2');
    await page.locator('.ps-page[data-layout="integrated"]').waitFor({timeout:6000});
    const share=page.frameLocator('.ps-frame').getByRole('button');
    const url=site+'/covenant/e/'+eventId+'?p.round=2';
    const card=await share.evaluate(()=>window.Covex.page.shareCard());
    expect(card.url).toBe(url);
    expect(card.image).toContain('/og-event/'+eventId+'/card.png');
    expect.soft(await page.evaluate(()=>window.copies)).toEqual([]);
    await share.click();
    await expect.poll(()=>page.evaluate(()=>window.copies.length)).toBeGreaterThan(0);
    const notice=page.locator('.ps-toast[role="status"]');
    await expect(notice).toBeVisible({timeout:3000});
    await expect(notice).toHaveText('From the event: Could not copy the event link. Copy the address from your browser.');
    // Cross the bridge again to allow the previous reply to reach the slot.
    await share.evaluate(()=>window.Covex.page.info());
    await expect(share).toHaveText('Share event');
    expect(await page.evaluate(()=>window.copies)).toEqual([url]);
    await page.evaluate(()=>{window.allowCopy=true;});
    await share.click();
    await expect(share).toHaveText('Copied');
    expect(await page.evaluate(()=>window.copies)).toEqual([url,url]);
    await expect(share).toHaveText('Share event');
    await expect(page.locator(selector)).toHaveCount(1);
  });
  test('VI wide event Details keeps the Inspect action with its peers',async({page},info)=>{
    await page.setViewportSize({width:1440,height:900});
    await fixture(page);
    const contract={name:'Table',source:'pragma silverscript ^0.1.0;\ncontract Table(int fee_bps, int close_daa) { entry check() { require(tx.time >= close_daa); } }',
      ctor_args:[100,610000600].map(value=>({kind:'int',data:value,value}))};
    await page.route(site+'/api/platform/projects/'+eventId,r=>r.fulfill({json:{project:{
      id:eventId,record:{name:'Chess table',roots:[],contracts:[contract],steps:[]},
      ui:{review:'passed',version:1,entry:'index.html'},
    }}}));
    await page.goto(site+eventUrl);
    await page.frameLocator('.ps-frame').getByRole('button',{name:'Event rules'}).waitFor();
    await page.locator(selector).click();
    const nav=page.getByRole('navigation',{name:'Details sections'});
    const actions=nav.getByRole('button');
    await expect(actions).toHaveCount(8);
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:info.outputPath('sections.png')});
    const boxes=await actions.evaluateAll(items=>items.map(a=>a.getBoundingClientRect().toJSON()));
    expect(new Set(boxes.map(box=>box.y)).size).toBe(1);
    expect(boxes.every(box=>box.height>=44 && box.width>=44)).toBe(true);
    await nav.getByRole('button',{name:'Inspect',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Inspect',exact:true})).toBeInViewport();
  });
  for(const width of [390,1440])test('VI chess hall discloses the right fee across tables '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:900});
    await fixture(page);
    const vault={default_bps:200,fixed_bps:125,listing:{fee_bps:125}};
    const table={kind:'chess',title:'Chess',listed:true,clock_initial_daa:6000,instances:{waiting:[],active:[],finished:[]}};
    let templates=[];
    await page.route(site+'/api/events/templates',route=>route.fulfill({json:{success:true,virtual_daa_score:tip,templates}}));
    for(const [name,fees,description] of [
      ['unlisted',[null],'No listed fee.'],
      ['vault',[vault],'Fee 1.25%. It goes to the event fee vault.'],
      ['mixed',[vault,{default_bps:200}],'Check the fee on each game.'],
      ['zero',[{fixed_bps:0}],'Game fee 0%.'],
      ['conflict',[{...vault,fixed_bps:150}],'Fee unavailable. Check the game details.'],
    ]){
      templates=fees.map((fee,index)=>({...table,template_hash:String(index+1).repeat(64),fee}));
      await page.goto(site+'/studio/games/chess');
      await expect(page.locator('.chg-hall .cg-fee-line')).toHaveText(description);
      await page.evaluate(()=>document.fonts.ready);
      expect(await controlIssues(page)).toEqual([]);
      await page.screenshot({path:info.outputPath(name+'.png')});
    }
  });
  for(const width of [390,1440])test('VI chess Details uses the indexed game fee and vault identity '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:900});
    await fixture(page);
    const vault='e1'.repeat(32);
    const table={kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000};
    const listed={default_bps:200,fixed_bps:125,listing:{fee_bps:125,vault_hash_hex:vault}};
    let fee,fields;
    await page.route(site+'/api/events/templates/chess',r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[{...table,fee}]}}));
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[{...row,status:'live',state:{...row.state,fields}}]}}));
    for(const [name,rule,rate,key,expected] of [
      ['vault',listed,125,vault,'1.25%'],
      ['override',{default_bps:200},150,'ab'.repeat(32),'1.5%'],
      ['missing',{default_bps:200},null,null,null],
      ['conflict',listed,125,'cd'.repeat(32),null],
    ]){
      fee=rule;
      fields={...row.state.fields,fee_bps:rate,owner_pk:key};
      await page.goto(site+'/c/chess/'+hash+'/'+game);
      await page.locator('[data-clock="white"]').waitFor();
      const meta=page.locator('.chg-meta');
      await expect.soft(meta).toContainText(expected?'fee '+expected:'Game fee unavailable',{timeout:1000});
      await page.locator(selector).click();
      const details=page.locator('.cd-instance-line');
      await expect(details).toBeVisible();
      // A new document must not cancel the previous game's source and
      // output checks. The isolated fixture has no verified chain evidence.
      await expect(page.locator('.cd-head')).toContainText('Source not matched yet');
      await page.screenshot({path:info.outputPath(name+'.png')});
      await expect.soft(details).toContainText(expected?'fixed fee of '+expected:'Game fee unavailable',{timeout:1000});
      if(name==='vault'){
        await expect.soft(details).toContainText('Fee vault hash',{timeout:1000});
        await expect.soft(details.getByRole('button',{name:'Copy Fee vault hash'})).toHaveCount(1,{timeout:1000});
        await expect.soft(details).not.toContainText('Fee owner key',{timeout:1000});
      }else if(name==='override'){
        await expect.soft(details).toContainText('Fee owner key',{timeout:1000});
      }else{
        await expect.soft(details.locator('.cd-fee-owner')).toHaveCount(0,{timeout:1000});
      }
      await page.keyboard.press('Escape');
      await expect(page.locator(selector)).toBeFocused();
    }
  });
  const sizes=full ? [[320,568],[390,844],[768,1024],[844,390],[1440,900]] : [[390,844]];
  for(const [width,height] of sizes) test('VI event anchor and chess inspection at '+width,async({page},info)=>{
    test.setTimeout(60000);
    await page.setViewportSize({width,height});
    await fixture(page);
    const trigger=page.locator(selector);
    const panel=page.getByRole('dialog',{name:'Details',exact:true});
    const measure=()=>trigger.evaluate(el=>{
      const {x,y,width,height}=el.getBoundingClientRect();
      return {top:y,end:document.documentElement.clientWidth-x-width,width,height};
    });
    let anchor;
    const inspect=async(label,content)=>{
      await trigger.waitFor();
      await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      await page.evaluate(async()=>{ await document.fonts.ready; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); });
      await page.screenshot({path:info.outputPath(label+'.png')});
      expect(await controlIssues(page),label).toEqual([]);
      const geometry=await measure();
      await info.attach(label,{body:JSON.stringify(geometry),contentType:'application/json'});
      anchor??=geometry;
      for(const key of Object.keys(geometry))expect.soft(geometry[key],label+' '+key).toBeCloseTo(anchor[key],0);
      if(label==='board-c'){
        const board=await page.evaluate(async()=>{
          const rect=selector=>document.querySelector(selector).getBoundingClientRect();
          const bar=document.querySelector('.cs-backbar');
          const header=rect('nav.site-header');
          const sticky=getComputedStyle(bar).position==='sticky';
          const clear=header.bottom+(sticky?bar.getBoundingClientRect().height:0);
          const parts=['.chg-board-frame','[data-clock="white"]','[data-clock="black"]'];
          const top=Math.min(...parts.map(s=>rect(s).top));
          const bottom=Math.max(...parts.map(s=>rect(s).bottom));
          // Center the full playing area. Include the turn heading when it
          // fits, but on short landscape screens give both clocks priority.
          const title=rect('.chg-title');
          const room=innerHeight-clear;
          if(bottom-title.top+12<=room)parts.push('.chg-title');
          const start=parts.includes('.chg-title') ? title.top : top;
          const gap=Math.max(0,(room-(bottom-start))/2);
          window.scrollBy({top:start-clear-gap,behavior:'instant'});
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const edge=Math.max(header.bottom,bar.getBoundingClientRect().bottom);
          return Object.fromEntries(parts.map(s=>{
            const box=rect(s);
            return [s,Math.min(box.top-edge,innerHeight-box.bottom,box.left,innerWidth-box.right)];
          }));
        });
        await page.screenshot({path:info.outputPath(label+'-play.png')});
        for(const [part,clearance] of Object.entries(board))expect.soft(clearance,part+' at play position').toBeGreaterThanOrEqual(part==='.chg-title'?4:0);
      }
      await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.screenshot({path:info.outputPath(label+'-scrolled.png')});
      expect(await controlIssues(page,{scrolled:true}),label+' scrolled').toEqual([]);
      expect(await measure()).toEqual(geometry);
      if(label==='board-c'){
        const backing=await page.locator('nav.site-header').evaluate(el=>({
          fill:parseFloat(getComputedStyle(el,'::before').height),
          height:el.getBoundingClientRect().height,
        }));
        expect.soft(backing.fill,'the header backing covers its full height').toBeGreaterThanOrEqual(backing.height-.1);
      }
      if(label.startsWith('board-') && width>=960){
        const fit=await page.evaluate(()=>{
          const box=selector=>document.querySelector(selector).getBoundingClientRect();
          const clear=Math.max(box('nav.site-header').bottom,box('.cs-backbar').bottom);
          return {
            title:box('.chg-title').top-clear,
            clocks:['black','white'].map(side=>{
              const rect=box('[data-clock="'+side+'"]');
              return Math.min(rect.top-clear,innerHeight-rect.bottom);
            }),
          };
        });
        expect.soft(fit.title,label+' turn heading clearance').toBeGreaterThanOrEqual(4);
        expect.soft(Math.min(...fit.clocks),label+' both clocks in view').toBeGreaterThanOrEqual(8);
      }
      if(label==='hall'){
        await expect(page.locator('.chg-hall .cg-fee-line')).toContainText('Default fee 2%');
        await expect.soft(page.locator('.chg-hall .cg-rules')).not.toContainText('the listed fee stays',{timeout:500});
        const studio=page.locator('.chg-hall [data-create-retired] a.cg-btn-solid');
        await expect(studio).toHaveText('Open Studio');
        expect.soft(await studio.evaluate(hallContrast),'chess hall link contrast').toBeGreaterThanOrEqual(4.5);
      }
      await trigger.click();
      await expect(panel).toBeVisible();
      if(content)await expect(panel.locator(content)).toBeVisible();
      await page.screenshot({path:info.outputPath(label+'-details.png')});
      if(label.startsWith('board-')){
        const owner=panel.locator('.cd-instance-line');
        const copy=owner.locator('button.cvx-id-copy');
        await expect(copy).toBeVisible();
        const sequence=[];
        for(let i=0;i<6;i++){
          await page.keyboard.press('Tab');
          const active=await copy.evaluate(el=>{
            const current=el.getRootNode().activeElement;
            return {label:current?.getAttribute('aria-label'),name:current?.className,
              copy:current===el,visible:current?.matches(':focus-visible')};
          });
          sequence.push(active);
          if(active.copy)break;
        }
        await info.attach(label+'-keyboard',{body:JSON.stringify(sequence),contentType:'application/json'});
        expect(sequence.at(-1),JSON.stringify(sequence)).toMatchObject({copy:true,visible:true});
        await expect(copy).toBeFocused();
        await copy.scrollIntoViewIfNeeded();
        await page.screenshot({path:info.outputPath(label+'-copy-focus.png')});
        const hit=await copy.evaluate(el=>{
          const rect=el.getBoundingClientRect();
          const root=el.getRootNode();
          const points=[rect.top+3,rect.top+rect.height/2,rect.bottom-3];
          const style=getComputedStyle(el);
          return {opacity:Number(style.opacity),height:rect.height,
            outline:parseFloat(style.outlineWidth),offset:parseFloat(style.outlineOffset),
            hits:points.map(y=>el.contains(root.elementFromPoint(rect.x+rect.width/2,y)))};
        });
        expect.soft(hit.opacity,'Copy text uses the full foreground contrast').toBe(1);
        expect.soft(hit.height).toBeGreaterThanOrEqual(44);
        expect.soft(hit.outline).toBeGreaterThanOrEqual(2);
        expect.soft(hit.offset).toBeLessThanOrEqual(-hit.outline);
        expect.soft(hit.hits,'unclipped Copy hit area').toEqual([true,true,true]);
        await expect(owner).toContainText('Fee owner key');
        expect(await owner.evaluate(el=>el.lastChild.nodeType===Node.TEXT_NODE && el.lastChild.textContent.trim()==='.'),'orphan punctuation after key').toBe(false);
      }
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    };
    await page.goto(site+eventUrl);
    await page.frameLocator('.ps-frame').getByRole('button',{name:'Event rules'}).waitFor();
    await inspect('plain','[data-covex-details="event"]');
    await page.route(site+'/api/site-bundle/'+eventId+'/1/index.html',r=>r.fulfill({
      contentType:'text/html',body:'<!doctype html><meta name="covex:layout" content="integrated"><meta name="covex:details" content="own">'+
        '<style>html{overflow-y:scroll;color-scheme:dark}body{min-height:1800px}</style><h1>Chess</h1>'+
        '<button data-covex="details">Contract details</button><script src="/site-sdk/v1.js"></script>',
    }));
    await page.reload();
    await page.locator('.ps-page[data-layout="integrated"]').waitFor();
    await inspect('integrated','[data-covex-details="event"]');
    await page.frameLocator('.ps-frame').getByRole('button',{name:'Contract details'}).click();
    await expect(panel).toBeVisible();
    await expect(page.locator('[data-covex-details-host]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    if(!full)return;
    const read=r=>r.fulfill({json:{success:true,virtual_daa_score:tip,templates:[
      {kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000,fee:{default_bps:200},instances:{waiting:[],active:[row],finished:[]}},
    ]}});
    await page.route(site+'/api/events/templates',read);
    await page.route(site+'/api/events/templates/chess',read);
    const owned={...row,state:{...row.state,fields:{...row.state.fields,owner_pk:'ab'.repeat(32)}}};
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[{...owned,status:'live'}]}}));
    await page.goto(site+'/studio/games/chess');
    await page.locator('.chg-hall #sg-title').waitFor();
    await inspect('hall','[data-covenant-details="chess"]');
    await page.locator('.chg-hall [data-create-retired]').getByRole('link',{name:'Open Studio'}).click();
    await expect(page).toHaveURL(site+'/studio');
    await expect(page.locator(selector)).toHaveCount(1);
    for(const prefix of ['/studio/games','/c','/studio/c']){
      await page.goto(site+prefix+'/chess/'+hash+'/'+game);
      await page.locator('[data-clock="white"]').waitFor();
      await inspect('board'+prefix.replaceAll('/','-'),'[data-covenant-details="chess"]');
    }
    await page.route(site+'/api/covenants/'+game,r=>r.fulfill({json:{covenant:{
      tx_id:game,name:'Field trip',covenant_type:'P2SH',creator_addr:'fixture',
      current_balance_kas:1.12345678,funding_state:'funded',balance_checked_at:1900000000,timestamp:1900000000,
    }}}));
    await page.route(site+'/api/terminal-config/'+game,r=>r.fulfill({json:{success:true,config:{},revision:0}}));
    await page.goto(site+'/covenant/'+game);
    await page.locator('[data-covenant-audit="banner"]').waitFor();
    await page.locator('#covex-explore-return').waitFor();
    await inspect('legacy');
  });
}
