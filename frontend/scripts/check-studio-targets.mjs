import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import { fixture, inspect, keep, origin, settle } from './inspect-browser.mjs';

async function check(browser,width,engine){
 const {ctx,page,events,prefix,capture}=await fixture(browser,width,engine,{studio:true,remembered:false});
 try {
   await page.goto(origin+'/studio',{waitUntil:'domcontentloaded'});
   const create=page.getByRole('button',{name:'Start blank',exact:true});await create.waitFor();
   await settle(page);
   // An editor can contain compact controls beside a neutral margin.
   // Isolate the application's delegation without wiring a real action.
   const point=await page.evaluate(()=>{
     const root=document.querySelector('.ide-root');if(!root)throw Error('Studio root not mounted');
     const outer=document.createElement('div');
     Object.assign(outer.style,{position:'fixed',left:'50px',top:'160px',width:'164px',height:'84px',zIndex:'10000',padding:'32px',backgroundColor:'#1f2937'});
     outer.setAttribute('data-native-target-test','');
     const button=document.createElement('button');button.type='button';button.textContent='x';button.setAttribute('aria-label','Fixture action');
     button.style.cssText='width:20px!important;height:20px!important;min-width:0!important;min-height:0!important;max-width:20px!important;max-height:20px!important;display:block!important;padding:0!important;position:relative;';
     window.invocations=[];button.addEventListener('click',ev=>window.invocations.push({trusted:ev.isTrusted,x:ev.clientX,y:ev.clientY}));
     outer.appendChild(button);root.appendChild(outer);
     const r=button.getBoundingClientRect();
     const pt=[r.right+8,r.top+r.height/2];
     return {rect:r.toJSON(),pt,hit:document.elementFromPoint(...pt)===outer};
   });
   assert(point.hit);events.point=point;
   await capture('synthetic-target');
   await page.mouse.click(...point.pt);
   events.unintended=await page.evaluate(()=>window.invocations.slice());
   if(width<640)await page.touchscreen.tap(...point.pt);
   events.afterTouch=await page.evaluate(()=>window.invocations.slice());
   if(width<640) {
     // Some engines expand real touches. Compare the same inert test control
     // outside the editor at the identical point, leaving the browser in charge.
     const previous=await page.evaluate(()=>{
       const outer=document.querySelector('[data-native-target-test]');
       document.body.appendChild(outer);
       window.invocations=[];
       return outer.firstChild.getBoundingClientRect().toJSON();
     });
     assert.deepEqual(previous,point.rect);
     await page.touchscreen.tap(...point.pt);
     events.browserDefault=await page.evaluate(()=>window.invocations.slice());
     await page.evaluate(()=>{
       document.querySelector('.ide-root').appendChild(document.querySelector('[data-native-target-test]'));
       window.invocations=[];
     });
   }else events.browserDefault=[];
   await page.getByRole('button',{name:'Fixture action'}).click();
   events.explicit=await page.evaluate(()=>window.invocations.slice());
   assert.deepEqual(events.unintended,[],'A click outside the control activated it');
   assert.deepEqual(events.afterTouch,events.browserDefault,'The editor altered native tap behavior');
   assert(events.afterTouch.every(entry=>entry.trusted));
   assert.equal(events.explicit.length,1);assert.equal(events.explicit[0].trusted,true);
   await page.locator('[data-native-target-test]').evaluate(el=>el.remove());
   for(const path of ['/studio','/build']){
     await page.goto(origin+path,{waitUntil:'domcontentloaded'});
     await page.locator('.ide-root').waitFor();
     const notice=page.locator('.ide-root [data-testid="ide-notice"]');
     await notice.waitFor(); await settle(page);
     const controls=notice.locator('a,button');
     await expect(controls).toHaveCount(3);
     await capture(path.slice(1)+'-notice');
     const bounds=await page.evaluate(()=>{
       const header=document.querySelector('nav.site-header');
       const editor=document.querySelector('.ide-root');
       const notice=editor.querySelector('[data-testid="ide-notice"]');
       const box=el=>el.getBoundingClientRect().toJSON();
       return {header:box(header),editor:box(editor),notice:box(notice),
         close:box(notice.querySelector('button')),height:getComputedStyle(editor).top};
     });
     (events.clearances??=[]).push({path,...bounds});
     assert(bounds.editor.top>=bounds.header.bottom-.02,path+' starts under the navigation '+JSON.stringify(bounds));
     assert(bounds.close.top>=bounds.notice.top && bounds.close.bottom<=bounds.notice.bottom,path+' close control extends beyond its row');
     assert(bounds.close.top>=bounds.header.bottom,path+' close control underneath navigation');
     for(const el of await controls.all()){
       await el.focus();
       // Use DOMRect dimensions directly. Firefox's remote boundingBox
       // subtracts two independently rounded coordinates.
       const rect=await el.evaluate(e=>e.getBoundingClientRect().toJSON());
       const name=await el.evaluate(e=>e.getAttribute('aria-label')||e.textContent);
       (events.geometry??=[]).push({path,name,rect});
       assert(rect && rect.width>=44 && rect.height>=44 && rect.x>=0 && rect.x+rect.width<=width,path+' '+name+' '+JSON.stringify(rect));
       assert(await el.evaluate(e=>{
         const r=e.getBoundingClientRect();
         return [[.5,.5],[.15,.5],[.85,.5],[.5,.15],[.5,.85]].every(([x,y])=>e.contains(document.elementFromPoint(r.x+x*r.width,r.y+y*r.height)));
       }),path+' '+name+' clipped');
     }
     const [terms,risk]=events.geometry.filter(item=>item.path===path);
     assert(Math.abs(terms.rect.y - risk.rect.y)<1,path+' legal links separated at '+width);
     assert(risk.rect.x>terms.rect.x+terms.rect.width);
     await expect(notice.getByRole('link',{name:'Terms'})).toHaveAttribute('href','/terms');
     await expect(notice.getByRole('link',{name:'Risk Disclosure'})).toHaveAttribute('href','/risk');
   }
   await page.getByRole('region',{name:'Terms notice'}).getByRole('button',{name:'Dismiss'}).click();
   await expect(page.getByRole('region',{name:'Terms notice'})).toHaveCount(0);
   assert.deepEqual(events.errors,[]);assert.deepEqual(events.writes,[]);
   events.ok=true;
 }finally{keep(prefix,events);await ctx.close();}
}
await inspect('Native Studio targets',check);
