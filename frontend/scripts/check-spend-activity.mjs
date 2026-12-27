// Reopen a real browser journal in the built Activity page. The receiver
// keeps only a synthetic ID and spent outpoints, never the wallet response.
import assert from 'node:assert/strict';
import { realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';

export async function checkActivityReceipt(page, dist, accepted, issues) {
  const root = realpathSync(dist);
  const { address, signer, id, inputs } = accepted;
  const origin = new URL(page.url()).origin;
  const lookup = 'https://api.kaspa.org/transactions/' + id + '?inputs=true&outputs=true';
  let reads = 0;
  const key = 'covex.mainnet.outpoints.v2';
  const journal = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const prior = await journal();
  assert.equal(prior.length, 1);
  assert.equal(prior[0].id, id);
  assert.equal(prior[0].until, null);
  assert.deepEqual(prior[0].spent.toSorted(), inputs.map(x => x.previous_outpoint_hash + ':' + x.previous_outpoint_index).sort());

  // Open the same account with a new document and an inert provider. Only
  // public state reads are available. Never seed or edit the receipt journal.
  await page.addInitScript({ content:`(() => {
    if (location.origin !== ${JSON.stringify(origin)} || top !== window) return;
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)}, PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    window.covex=(${createCovexProvider.toString()})(async type => {
      switch (type) {
        case PAGE_MESSAGES.GET_ACCOUNTS: return [${JSON.stringify(address)}];
        case PAGE_MESSAGES.GET_NETWORK: return 'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY: return ${JSON.stringify(signer)};
        case PAGE_MESSAGES.GET_BALANCE: return {available:'0'};
        default: await window.unexpectedWalletAction(); throw Error('Read-only test wallet');
      }
    });
    localStorage.setItem('covex_connected_wallet_at', String(Date.now()));
    localStorage.setItem('covex_connected_wallet','Covex');
    localStorage.setItem('covex_terms_accepted','1');
  })();` });
  await page.exposeFunction('unexpectedWalletAction', () => issues.push('Unexpected approval after reload'));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (!['GET','HEAD','OPTIONS'].includes(req.method())) {
      issues.push('Unexpected write after reload');
      return route.abort();
    }
    if (req.url() === lookup && req.method() === 'GET') {
      const headers = await req.allHeaders();
      if (headers.cookie || headers.authorization || headers.referer) issues.push('Non-private lookup');
      reads++;
      return route.fulfill({ json:{transaction_id:id, is_accepted:true, inputs} });
    }
    if (url.pathname.startsWith('/transactions/')) issues.push('Unexpected transaction lookup');
    if (url.origin !== origin || /^\/(?:api|ws|dag)(?:\/|$)/.test(url.pathname)) {
      return route.fulfill({status:503, json:{error:'No external services'}});
    }
    let file;
    try {
      file = realpathSync(resolve(root, req.isNavigationRequest() ? 'activity/index.html' : '.'+url.pathname));
    } catch { return route.fulfill({status:404}); }
    if (!file.startsWith(root+sep) || !statSync(file).isFile()) return route.abort();
    return route.fulfill({path:file});
  });
  const click = name => page.getByRole('button',{name,exact:true}).click();
  await page.goto(origin+'/activity');
  await click('Show account receipts');
  await page.getByText(id,{exact:true}).waitFor();
  await page.reload();
  await click('Show account receipts');
  await page.getByText(id,{exact:true}).waitFor();
  assert.deepEqual(await journal(),prior);
  assert.equal(reads,0);
  await click('Check transaction');
  await page.getByText(/Indexed as accepted/).waitFor();
  assert.equal(reads,1);
  assert.equal((await journal())[0].id,id);
  assert.ok((await journal())[0].until > Date.now());
  await page.reload();
  await click('Show account receipts');
  await page.locator('#ac-personal-history').getByText(/No unresolved receipts/).waitFor();
  assert.equal(reads,1);
  assert.deepEqual(issues,[]);
  console.log('A5b · one accepted attempt, lost reply, reload and explicit read-only Activity reconciliation');
}
