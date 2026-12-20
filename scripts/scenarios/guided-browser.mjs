import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export async function guidedChecks({p,pw,origin,exercises,load,importProject,network,receipts,browserName,width,error,stage}){
  const button=(area,name)=>area.getByRole('button',{name,exact:true});
  const fits=async page=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const capture=async (page,area)=>{
    if(process.env.STUDIO_CAPTURE_DIR)await page.screenshot({path:join(process.env.STUDIO_CAPTURE_DIR,browserName+'-'+width+'-'+area+'.png')});
  };
  const file=async (page,btn,name)=>{
    const [download]=await Promise.all([page.waitForEvent('download'),btn.click()]);
    const text=readFileSync(await download.path(),'utf8');
    assert.deepEqual(importProject(text,network),load(name));
    await download.delete();
  };
  stage('library','open picker');
  await p.goto(origin+'/studio?pick=1');
  const studio=p.getByTestId('logic-studio');
  await studio.waitFor({timeout:30000});
  if(!await p.getByTestId('ide-picker').isVisible())await button(studio,'Projects').first().click();
  const open=button(p,'Browse all 9 examples');
  await pw.expect(open).toBeVisible();
  await capture(p,'start');
  await open.click();
  const dialog=p.getByTestId('exercise-picker');
  await pw.expect(dialog).toBeVisible();
  await p.keyboard.press('Escape');
  await pw.expect(dialog).toBeHidden();
  await pw.expect(open).toBeFocused();
  await open.click();
  for(const [i,x] of exercises.entries()){
    const step=name=>stage(x.id,name);
    step('select example');
    const select=dialog.getByRole('combobox');
    if(await select.isVisible())await select.selectOption(String(i));
    else await button(dialog,x.title).click();
    await pw.expect(dialog.locator('article h3')).toHaveText(x.title);
    for(const tab of ['Code','Logic','Design','Test']){
      const link=dialog.getByRole('link',{name:tab,exact:true});
      await pw.expect(link).toHaveAttribute('target','_blank');
      await pw.expect(link).toHaveAttribute('href','/design?start=exercise-v1-'+x.id+'&view='+tab.toLowerCase());
    }
    await fits(p);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(i===1)await capture(p,'picker');
    if(x.id==='05-successor'){
      step('save both programs');
      await file(p,button(dialog,'Original project'),x.id);
      await file(p,button(dialog,'Next script file'),'05b-next-state');
    }
    step('open separate Test');
    const count=receipts.length;
    const [page]=await Promise.all([p.context().waitForEvent('page'),dialog.getByRole('link',{name:'Test',exact:true}).click()]);
    page.setDefaultTimeout(12000);
    page.on('pageerror',error);
    try{
      const editor=page.getByTestId('logic-studio');
      const btn=name=>button(editor,name);
      const project=load(x.id);
      const guide=page.getByTestId('exercise-guide');
      await guide.waitFor({timeout:30000});
      await pw.expect(editor.getByLabel('Project name',{exact:true})).toHaveValue(project.name);
      await guide.locator('summary').click();
      await pw.expect(guide.getByText('What to back up',{exact:true})).toBeVisible();
      await fits(page);
      await guide.locator('summary').click();
      step('review public inputs');
      assert.equal(receipts.length,count);
      const run=btn('Run '+x.rows.length+' cases');
      if(project.raw){
        await pw.expect(run).toBeDisabled();
        await editor.getByRole('checkbox',{name:/My script and encoded/}).check();
      }
      step('run comparison');
      await run.click();
      await pw.expect(editor.locator('.sb-table .sb-result[data-match="true"]')).toHaveCount(x.rows.length);
      assert.deepEqual(receipts.slice(count),x.rows.map((r,j)=>j===0||r[3]?'accepted':'rejected'));
      await fits(page);
      if(i===1)await capture(page,'results');
      step('export the loaded project');
      const menu=btn('File');
      if(await menu.isVisible())await menu.click();
      await file(page,btn('Export'),x.id);
      if(await menu.isVisible())await menu.click();
      step('edit copy');
      await btn(project.raw?'Code':'Logic').click();
      await editor.getByLabel('Project name',{exact:true}).fill('Practice copy');
      await pw.expect(guide).toHaveCount(0);
      await btn('Test').click();
      await pw.expect(btn('Run 1 case')).toBeVisible();
      assert.equal(receipts.length,count+x.rows.length);
    }finally{await page.close();}
    await pw.expect(dialog).toBeVisible();
  }
}
