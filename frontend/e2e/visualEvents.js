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
        await expect(page.locator('.chg-hall .cg-fee-line')).toContainText('No listed fee');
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
      {kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000,instances:{waiting:[],active:[row],finished:[]}},
    ]}});
    await page.route(site+'/api/events/templates',read);
    await page.route(site+'/api/events/templates/chess',read);
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[{...row,status:'live'}]}}));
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
