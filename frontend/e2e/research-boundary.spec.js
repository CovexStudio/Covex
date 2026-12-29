import { readFile } from 'node:fs/promises';
import { test, expect, site } from './isolated.js';

const tools='[data-testid=vprog-workspace], .treasury-rehearsal, .vp-choices';
const project='covex:studio-vprog:v1:'+'d'.repeat(32);
const record='covex.local.grant-042.v1';
const legacy='\uFEFF {"title":"雪","schema":"future","code":"globalThis.injected=true"}\r\n';

test('Q3a · old bookmarks replace in place without carrying project data to the article', async ({page})=>{
  for (const link of ['/studio?vprog=blank','/studio?vprog=treasury','/studio?vprog=secret&source=secret',
    '/activity?rehearsal=treasury','/recover?rehearsal=treasury']) {
    await page.goto(site+'/readme');
    await page.goto(site+link);
    await expect(page).toHaveURL(site+'/roadmap#bigger-picture');
    await expect(page.locator('#bigger-picture')).toBeInViewport();
    await expect(page.locator(tools)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(site+'/readme');
  }
  await page.goto(site+'/studio?vprog=blank&import=1&theme=dark');
  await expect(page).toHaveURL(site+'/studio?import=1&theme=dark');
  await expect(page.getByRole('dialog',{name:'Import project'})).toBeVisible();
  await page.goto(site+'/roadmap#treasury');
  await expect(page.locator('#treasury')).toBeInViewport();
  await expect(page.getByTestId('covex-roadmap').getByRole('checkbox')).toHaveCount(0);
});

test('Q3b · export previous local files exactly without running, changing or publishing them',async({page})=>{
  await page.goto(site+'/roadmap');
  await page.evaluate(({project,record,legacy})=>{
    localStorage.setItem(project,legacy);
    localStorage.setItem(record,' \t{"a":1}\r\n');
    localStorage.setItem('covex:studio-vprog:v1:bad','invalid key');
    localStorage.setItem('ordinary draft sentinel','unsaved');
  },{project,record,legacy});
  await page.reload();
  const article=page.getByTestId('covex-roadmap');
  const section=article.locator('section[aria-labelledby="bigger-picture"]');
  await expect(section.locator('#review')).toHaveCount(1);
  const reference='a[href*="github.com/kaspanet/vprogs/"]';
  const count=await section.locator(reference).count();
  expect(count).toBeGreaterThan(0);
  await expect(page.locator(reference)).toHaveCount(count);
  for(const [name,bytes] of [['Download previous project 1',legacy],['Download previous rehearsal record',' \t{"a":1}\r\n']]){
    const [download]=await Promise.all([page.waitForEvent('download'),article.getByRole('button',{name,exact:true}).click()]);
    expect(await readFile(await download.path())).toEqual(Buffer.from(bytes));
  }
  await expect(article.getByRole('button')).toHaveCount(2);
  expect(await page.evaluate(({project,record})=>[localStorage.getItem(project),localStorage.getItem(record),
    localStorage.getItem('ordinary draft sentinel'),Boolean(globalThis.injected)],{project,record})).toEqual([legacy,' \t{"a":1}\r\n','unsaved',false]);
});
