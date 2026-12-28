import { hash, game, row, tip } from './chessFixture.js';

// A site's own Contract details action reports page.chrome via the real
// site kit. It may open the host sheet, but cannot take ownership of it.
export function registerEventInspection({test,expect,site,fixture,eventId,eventUrl,selector,controlIssues}) {
  const full=process.env.COVEX_VISUAL_ROUTES==='1';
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
      await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.screenshot({path:info.outputPath(label+'-scrolled.png')});
      expect(await controlIssues(page,{scrolled:true}),label+' scrolled').toEqual([]);
      expect(await measure()).toEqual(geometry);
      await trigger.click();
      await expect(panel).toBeVisible();
      if(content)await expect(panel.locator(content)).toBeVisible();
      await page.screenshot({path:info.outputPath(label+'-details.png')});
      if(label.startsWith('board-')){
        const owner=panel.locator('.cd-instance-line');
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
      {kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000,instances:{waiting:[],active:[row],finished:[]}},
    ]}});
    await page.route(site+'/api/events/templates',read);
    await page.route(site+'/api/events/templates/chess',read);
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[{...row,status:'live'}]}}));
    await page.goto(site+'/studio/games/chess');
    await page.locator('.chg-hall #sg-title').waitFor();
    await inspect('hall','[data-covenant-details="chess"]');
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
