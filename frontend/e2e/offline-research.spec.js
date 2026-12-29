import { readFile } from 'node:fs/promises';
import { test, expect, site } from './isolated.js';

test.use({offlineResearch:true});
const action=(page,name)=>page.getByRole('button',{name,exact:true});

async function download(page) {
  const [file]=await Promise.all([page.waitForEvent('download'),action(page,'Export').click()]);
  return JSON.parse(await readFile(await file.path(),'utf8'));
}

test('VP1a VP2a VP3b · local grant state survives reload and a replaced branch has one effect', async ({page}) => {
  await page.goto(site+'/studio?vprog=treasury');
  const studio=page.getByTestId('vprog-workspace');
  await studio.getByLabel('Project name').fill('Review from scratch');
  await action(studio,'Try a request').click();
  await studio.getByLabel('Mira',{exact:true}).check();
  await studio.getByLabel('Leo',{exact:true}).check();
  await action(studio,'Run request').click();
  await expect(studio.locator('.vp-outcome')).toHaveText(/Approved locally.*750 available and 250 reserved/);
  await action(studio,'Save draft').click();
  await expect(page).toHaveURL(/studio\?vprog=[a-f0-9]{32}$/);
  await page.reload();
  await expect(studio.getByLabel('Project name')).toHaveValue('Review from scratch');
  await action(studio,'Run request').click();
  await expect(studio.locator('.vp-outcome')).toHaveText(/Replay blocked.*750 available and 250 reserved/);
  await studio.getByLabel('Request ID').fill('043');
  await expect(studio.getByLabel('Mira',{exact:true})).not.toBeChecked();
  await studio.getByLabel('Mira',{exact:true}).check();
  await studio.getByLabel('Kai',{exact:true}).check();
  await action(studio,'Replace last request').click();
  await expect(studio.locator('.vp-outcome')).toHaveText(/500 available and 500 reserved/);
  const updated=await download(page);
  expect(updated.checkpoint.state.processed).toEqual(['042','043']);
  expect(updated.recovery.proof).toEqual({native:false,verified:false,settled:false});
  await action(studio,'Undo last request').click();
  expect((await download(page)).checkpoint.state.processed).toEqual(['042']);
});

test('VP1b · an unfamiliar local project remains inert and exports byte-for-byte', async({page})=>{
  await page.goto(site+'/studio?vprog=blank');
  const studio=page.getByTestId('vprog-workspace');
  await studio.getByLabel('Project name').fill('Keep this');
  const raw=' {"kind":"vprog","schema":"future","intent":"send","custom":"globalThis.run=true"}\r\n';
  await studio.getByLabel('Import vProg project').setInputFiles({name:'future.json',mimeType:'application/json',buffer:Buffer.from(raw)});
  await expect(studio.getByText(/version is unsupported/)).toBeVisible();
  expect(await page.evaluate(()=>globalThis.run)).toBeUndefined();
  await expect(studio.locator('iframe,script,form')).toHaveCount(0);
  await expect(action(studio,'Simulator')).toHaveCount(0);
  const [file]=await Promise.all([page.waitForEvent('download'),action(studio,'Export').click()]);
  expect(await readFile(await file.path(),'utf8')).toBe(raw);
  await action(studio,'Return to previous').click();
  await expect(studio.getByLabel('Project name')).toHaveValue('Keep this');
});

test('VP1b · unsupported and unrecognized legacy projects preserve every UTF-8 byte', async ({page})=>{
  await page.goto(site+'/studio?vprog=blank');
  const studio=page.getByTestId('vprog-workspace');
  for(const schema of ['future','covex.vprog.project.v0']) {
    const raw=Buffer.concat([Buffer.from([239,187,191]),Buffer.from(' {"kind":"vprog","schema":"'+schema+'","custom":"冬 ☃"}\r\n')]);
    await studio.getByLabel('Import vProg project').setInputFiles({name:'project.json',mimeType:'application/json',buffer:raw});
    await expect(studio.getByText(/version is unsupported|Unrecognized legacy/)).toBeVisible();
    await expect(action(studio,'Save draft')).toHaveCount(0);
    const [file]=await Promise.all([page.waitForEvent('download'),action(studio,'Export').click()]);
    expect(await readFile(await file.path())).toEqual(raw);
    await action(studio,'Return to previous').click();
  }
});

test('VP1a · saving an import pins the copy and retains the unsaved original only in memory', async({page})=>{
  await page.goto(site+'/studio?vprog=treasury');
  const studio=page.getByTestId('vprog-workspace');
  const name=studio.getByLabel('Project name');
  const save=()=>action(studio,'Save draft').click();
  const snapshots=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('covex:studio-vprog:'))));
  const saved=await download(page);
  await name.fill('Original');
  await save();
  await expect(page).toHaveURL(/studio\?vprog=[a-f0-9]{32}$/);
  const original=page.url(), first=await snapshots();
  expect(Object.keys(first)).toHaveLength(1);
  await name.fill('Unstored local edit');
  const importCopy=async()=>{
    await studio.getByLabel('Import vProg project').setInputFiles({
      name:'copy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(saved)),
    });
    await expect(name).toHaveValue(saved.project.title);
    await save();
    await expect(page).not.toHaveURL(original);
    await expect(page).toHaveURL(/studio\?vprog=[a-f0-9]{32}$/);
    return page.url();
  };
  const imported=await importCopy();
  const both=await snapshots();
  expect(Object.keys(both)).toHaveLength(2);
  expect(both).toMatchObject(first);
  const persisted=()=>page.evaluate(()=>JSON.stringify([history.state,localStorage,sessionStorage]));
  expect(await persisted()).not.toContain('Unstored local edit');
  await action(studio,'Return to previous').click();
  await expect(page).toHaveURL(original);
  await expect(name).toHaveValue('Unstored local edit');
  await name.fill('Second unsaved edit');
  await page.goForward();
  await expect(page).toHaveURL(imported);
  expect(await download(page)).toEqual(saved);
  await page.goBack();
  await expect(name).toHaveValue('Second unsaved edit');
  expect(await persisted()).not.toContain('Second unsaved edit');
  await page.goForward();
  await expect(page).toHaveURL(imported);
  await page.reload();
  await expect(name).toHaveValue(saved.project.title);
  expect(await download(page)).toEqual(saved);
  await page.goBack();
  await expect(page).toHaveURL(original);
  await expect(name).toHaveValue('Original');
  expect(await snapshots()).toEqual(both);
});

test('VP3a · restoring a history recovers its request but never revives votes after a program edit', async({page})=>{
  await page.goto(site+'/studio?vprog=treasury');
  const studio=page.getByTestId('vprog-workspace');
  const click=name=>action(studio,name).click();
  await click('Try a request');
  await studio.getByLabel('Request ID').fill('Review2');
  await studio.getByLabel('Mira',{exact:true}).check();
  await click('Run request');
  const pending=await download(page);
  expect(pending.project.scenario).toEqual({grantId:'Review2',votes:['Mira']});
  await click('Start over');
  await click('Restore history');
  expect(await download(page)).toEqual(pending);
  await click('Start over');
  await click('Visual Builder');
  await studio.getByLabel('Credits per grant').fill('300');
  await studio.getByLabel('Credits per grant').fill('250');
  await click('Restore history');
  const revised=await download(page);
  expect(revised.project.records).toEqual(pending.project.records);
  expect(revised.project.scenario.votes).toEqual([]);
});

test('VP1a · a queued panel heading never steals focus from the next edit',async({page})=>{
  await page.goto(site+'/studio?vprog=treasury');
  const studio=page.getByTestId('vprog-workspace');
  await action(studio,'Simulator').click();
  await expect(studio.getByRole('heading',{name:'Simulator'})).toBeFocused();
  const request=studio.getByLabel('Request ID');
  // Select the current panel and advance focus before its animation frame.
  // Both actions must share one frame for this race to be deterministic.
  await request.evaluate(input=>{
    const button=input.closest('.vp-work').querySelector('.vp-panels [aria-pressed="true"]');
    button.focus();
    button.click();
    input.focus();
    return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
  await expect(request).toBeFocused({timeout:1000});
  await request.press('ControlOrMeta+a');
  await page.keyboard.type('Next');
  await expect(request).toHaveValue('Next');
});

test('VP4a · Proof Inspector opens execution requirements and Back returns to Studio',async({page})=>{
  const workspace=site+'/studio?vprog=treasury';
  await page.goto(workspace);
  const studio=page.getByTestId('vprog-workspace');
  await action(studio,'Proof Inspector').click();
  const link=studio.getByRole('link',{name:'Review the protocol requirements'});
  await expect(link).toHaveAttribute('href','/roadmap?area=execution#review');
  await link.click();
  await expect(page).toHaveURL(site+'/roadmap?area=execution#review');
  const review=page.getByTestId('covex-roadmap').locator('details');
  await expect(review.locator('summary')).toBeFocused();
  await expect(review.locator('summary')).toBeInViewport();
  await expect(review.locator('select')).toHaveValue('execution');
  await expect(review.locator('[data-work-area="execution"]')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(workspace);
  await expect(studio).toBeVisible();
});

test('VP4a · proof inspector rechecks the imported record after a program edit', async({page})=>{
  await page.goto(site+'/studio?vprog=treasury');
  const studio=page.getByTestId('vprog-workspace');
  const proof=studio.getByTestId('vprog-proof');
  await action(studio,'Proof Inspector').click();
  const [file]=await Promise.all([page.waitForEvent('download'),proof.getByText('Save local comparison').click()]);
  const raw=await readFile(await file.path(),'utf8');
  const upload=buffer=>proof.getByLabel('Inspect a record').setInputFiles({
    name:'review.json',mimeType:'application/json',buffer:Buffer.from(buffer),
  });
  await upload(raw);
  await expect(proof.getByText('Local history matches.')).toBeVisible();
  await expect(proof.getByText(/Independent verification is unavailable. No settlement./)).toBeVisible();
  await action(studio,'Visual Builder').click();
  await studio.getByLabel('Budget in credits').fill('1400');
  await action(studio,'Proof Inspector').click();
  await expect(proof.getByText('The record differs from this project at program.')).toBeVisible();
  await upload(JSON.stringify({...JSON.parse(raw),providerClaim:'success',format:'development'}));
  await expect(proof.getByText(/Development receipts cannot establish verification/)).toBeVisible();
  await expect(proof.getByText(/Provider claim is success. Independent verification is unavailable/)).toBeVisible();
  await action(proof,'Clear imported record').click();
  expect(await readFile(await file.path(),'utf8')).toBe(raw);
});

test('VP4b · a disconnected provider cannot leave a previous claim on a new local comparison', async({page})=>{
  // The only provider boundary in this release is a user-supplied record.
  // Exercise an interrupted response and a complete unavailable record offline.
  await page.goto(site+'/studio?vprog=treasury');
  const studio=page.getByTestId('vprog-workspace');
  const proof=studio.getByTestId('vprog-proof');
  const status=proof.getByRole('status');
  await action(studio,'Proof Inspector').click();
  const [file]=await Promise.all([page.waitForEvent('download'),proof.getByText('Save local comparison').click()]);
  const raw=await readFile(await file.path(),'utf8');
  const record=providerClaim=>JSON.stringify({...JSON.parse(raw),providerClaim});
  const read=body=>proof.getByLabel('Inspect a record').setInputFiles({
    name:'comparison.json',mimeType:'application/json',buffer:Buffer.from(body),
  });

  await read(record('success'));
  await expect(status).toContainText('Local history matches.');
  await expect(status).toContainText('Provider claim is success. Independent verification is unavailable. No settlement.');

  await read(record('unavailable').slice(0,-1));
  await expect(status).toContainText('Invalid or oversized record. Keep the original file.');
  await expect(status).toContainText('Provider claim is unknown. Independent verification is unavailable. No settlement.');
  await expect(status).not.toContainText('Local history matches.');

  await read(record('unavailable'));
  await expect(status).toContainText('Local history matches.');
  await expect(status).toContainText('Provider claim is unavailable. Independent verification is unavailable. No settlement.');
  await expect(status).not.toContainText('Provider claim is success.');

  await action(studio,'Simulator').click();
  await studio.getByLabel('Mira',{exact:true}).check();
  await studio.getByLabel('Leo',{exact:true}).check();
  await action(studio,'Run request').click();
  await expect(studio.locator('.vp-outcome')).toHaveText(/Approved locally.*750 available and 250 reserved/);
  await action(studio,'Proof Inspector').click();
  await expect(status).toContainText('The record differs from this project at position.');
  await expect(status).toContainText('Provider claim is unavailable. Independent verification is unavailable. No settlement.');
  await expect(status).not.toContainText('Local history matches.');
  expect(await readFile(await file.path(),'utf8')).toBe(raw);
});

for (const width of [320,390,1440]) {
  test('VP2a · all reviewer masks and replay states remain available offline at '+width,async({page})=>{
    await page.setViewportSize({width,height:844});
    await page.goto(site+'/grant');
    const votes=page.getByRole('checkbox');
    await expect(votes).toHaveCount(4);
    for(let i=0;i<16;i++){
      for(let j=0;j<4;j++) await votes.nth(j).setChecked(!!(i&(1<<j)));
      const text=i>=8?'Replay blocked':[3,5,6,7].includes(i)?'Approved locally':'Approval pending';
      const status=page.getByRole('status');
      await expect(status).toContainText(text);
      await expect(status).toContainText(text==='Approval pending'?'1000 credits available and 0 reserved':'750 credits available and 250 reserved');
    }
    await page.getByText('Open the grant example in Studio').click();
    await expect(page.getByTestId('vprog-workspace')).toBeVisible();
    await page.goBack();
    await expect(votes.nth(3)).toBeChecked();
    await expect(page.getByRole('status')).toContainText('Replay blocked');
  });
}
