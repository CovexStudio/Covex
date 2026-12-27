import { test, expect, site } from './isolated.js';

test('P1a · a visitor can start a local design or import a project without connecting', async ({page}) => {
  await page.setViewportSize({width:320,height:844});
  await page.goto(site);
  const links = page.getByRole('navigation', {name:'Project shortcuts'});
  for (const [label, url] of [['Start blank','/studio?new=1'],['Import project','/studio?import=1'],['Explore events','/explore']]) {
    const action = links.getByRole('link',{name:label});
    await expect(action).toHaveAttribute('href',url);
    await expect(action).toBeInViewport();
    await action.click();
    await expect(page).toHaveURL(site+url);
    if (url === '/explore') await expect(page.getByRole('searchbox').first()).toBeVisible();
    else await expect(page.getByRole('dialog',{name:url.includes('new=')?'New project':'Import project'})).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(site+'/');
  }
});

test('A6a · opening the editor from the legacy entry needs no wallet', async ({page}) => {
  await page.goto(site+'/sandbox');
  await expect(page.getByTestId('build-editor-input').first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/build');
  await expect(page.locator('nav.site-header a[href="/studio"]').first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('A5b · check an old receipt after reload without another dispatch', async ({page}) => {
  const id = 'b'.repeat(64), parent = 'a'.repeat(64);
  const key = 'covex.mainnet.outpoints.v2';
  const receipt = {id, spent:[parent+':0'], createdAt:Date.now()-86401000, until:null};
  const calls = [];
  await page.route('https://api.kaspa.org/transactions/**', async route => {
    const req = route.request();
    const headers=await req.allHeaders();
    calls.push([req.method(),req.url(),headers.referer,headers.cookie,headers.authorization]);
    if (calls.length === 1) return route.abort();
    const body=JSON.stringify({ transaction_id:id, is_accepted:true,
      inputs:[{previous_outpoint_hash:parent, previous_outpoint_index:calls.length === 2 ? 1 : 0}] });
    if (calls.length === 3) return route.fulfill({ contentType:'application/json',
      body:body.replace('{','{"is_accepted":false,') });
    if (calls.length === 4) return route.fulfill({ contentType:'application/json',
      body:body.replace('{','{"txId":"'+parent+'",') });
    return route.fulfill({ contentType:'application/json',status:calls.length === 5 ? 206 : 200,
      body:body.replace('"previous_outpoint_index":','"sequence":18446744073709551615,"previous_outpoint_index":') });
  });
  await page.goto(site+'/activity');
  await page.evaluate(({key,receipt})=>localStorage.setItem(key,JSON.stringify([receipt])),{key,receipt});
  await page.reload();
  await page.setViewportSize({width:320,height:780});
  const show = page.getByRole('button',{name:'Show device receipts'});
  await expect(show).toBeVisible();
  await expect(page.getByText(id,{exact:true})).toHaveCount(0);
  await show.click();
  await expect(page.getByText(id,{exact:true})).toBeVisible();
  await expect(page.getByText(/api.kaspa.org/)).toBeVisible();
  expect(calls).toHaveLength(0);
  const saved = page.getByRole('link',{name:'Save ID'});
  const data = await saved.getAttribute('href');
  expect(JSON.parse(decodeURIComponent(data.split(',')[1]))).toEqual({network:'mainnet',transactionId:id,recordedAt:receipt.createdAt});
  const check = page.getByRole('button',{name:'Check transaction',exact:true});
  for (let i=0; i<5; i++) {
    await check.click();
    await expect(page.getByText(/Still unresolved/)).toBeVisible();
    expect(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key)).toEqual([receipt]);
    expect(calls).toHaveLength(i+1);
    await page.reload();
    await show.click();
  }
  await check.click();
  await expect(page.getByText(/Indexed as accepted/)).toBeVisible();
  await expect(check).toHaveCount(0);
  expect(await page.evaluate(k=>JSON.parse(localStorage.getItem(k))[0].until,key)).toBeGreaterThan(Date.now());
  expect(calls).toEqual(Array(6).fill(['GET','https://api.kaspa.org/transactions/'+id+'?inputs=true&outputs=true',undefined,undefined,undefined]));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.reload();
  await show.click();
  await expect(page.getByText(/No unresolved receipts/)).toBeVisible();
});

test('D2 · corrupt local history is never presented as empty', async ({page}) => {
  await page.goto(site+'/activity');
  await page.evaluate(()=>localStorage.setItem('covex.mainnet.outpoints.v2','['));
  await page.getByRole('button',{name:'Show device receipts'}).click();
  await expect(page.getByText(/Cannot verify the payment journal/)).toBeVisible();
  await expect(page.getByText(/No unresolved receipts/)).toHaveCount(0);
});
