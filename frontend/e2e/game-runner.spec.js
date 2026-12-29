import { test, site, expect } from './isolated.js';

for (const mode of ['unavailable','denied','granted']) {
  test('Reveal backup reports the actual clipboard result when '+mode, async ({page}) => {
    if (mode === 'unavailable') await page.setViewportSize({width:320,height:720});
    const id = 'ab'.repeat(32);
    const tx = 'cd'.repeat(32);
    const commit = 'aa'.repeat(32);
    await page.addInitScript(({commit,mode}) => {
      // Only a synthetic local fixture. No material is copied to the operating system.
      localStorage.setItem('covex.commit.secrets.v1', JSON.stringify([{commitHex:commit,secretHex:'11'.repeat(32)}]));
      Object.defineProperty(navigator,'clipboard',{value: mode === 'unavailable' ? undefined : {
        async writeText(value) {
          if (mode === 'denied') throw new Error('Clipboard access denied');
          if (value !== '11'.repeat(32)) throw new Error('Unexpected fixture');
        },
      }});
    },{commit,mode});
    await page.route(site+'/api/events/templates',route=>route.fulfill({json:{
      success:true,virtual_daa_score:1400,templates:[{kind:'tic_match',listed:false,instances:{
        waiting:[{covenant_id:id,genesis_tx_id:tx,redeem_hex:'00',
          current_coin:{tx_id:tx,index:0,value_sompi:100000000,unspent:true},
          state:{commit,phase:0,amount:100,join_deadline:2400,x_pk:'55'.repeat(32),o_pk:'00'.repeat(32)}}],
        active:[],finished:[],
      }}],
    }}));
    await page.goto(site+'/studio/c/tic_match/'+id);
    const region=page.getByRole('region',{name:'Reveal secret backup'});
    await region.getByRole('button',{name:'Copy secret'}).click();
    if (mode==='granted') {
      await expect(region.getByRole('button',{name:'Copied'})).toBeVisible();
      await expect(region.getByRole('status')).toHaveCount(0);
    } else {
      const notice = region.getByRole('status');
      await expect(notice).toContainText('Copy unavailable');
      const gap = await notice.evaluate(note => {
        const bottom = [...note.parentElement.querySelectorAll('button')].map(button => button.getBoundingClientRect().bottom);
        return note.getBoundingClientRect().top - Math.max(...bottom);
      });
      expect(gap).toBeGreaterThanOrEqual(6);
      await expect(region.getByRole('button',{name:'Copy secret'})).toBeEnabled();
      await expect(region.getByRole('button',{name:'Copied'})).toHaveCount(0);
    }
    const show = region.getByRole('button',{name:'Show secret'});
    await expect(show).toBeVisible();
    await expect(region.locator('.cg-mono')).toHaveCount(0);
    if (mode !== 'granted') {
      await show.click();
      await expect(region.locator('.cg-mono')).toHaveText('11'.repeat(32));
      await region.getByRole('button',{name:'Hide secret'}).click();
      await expect(region.locator('.cg-mono')).toHaveCount(0);
    }
  });
}

// Exercise the actual React hook with a synthetic owner identity and a local
// counter for its final callback. This entry is never part of site routing.
test.describe('Game action review', () => {
  let client;
  test.beforeAll(async () => {
    const { build } = await import('vite');
    const result = await build({
      configFile:false, publicDir:false, envDir:false, logLevel:'error',
      define:{'process.env.NODE_ENV':JSON.stringify('production')},
      build:{write:false, target:'es2022', minify:false,lib:{
        entry:'e2e/fixtures/gameRunner.client.jsx',formats:['iife'],name:'GameRunnerFixture',
      }},
    });
    const output = Array.isArray(result) ? result[0].output : result.output;
    client = output.find(asset => asset.type === 'chunk' && asset.isEntry).code;
  });
  async function openFixture(page, options = '') {
    await page.route(site+'/fixture*', async route => route.fulfill({
      contentType:'text/html',body:'<!doctype html><main id="root"></main>',
    }));
    await page.goto(site+'/fixture'+options);
    await page.addScriptTag({content:client});
    await expect(page.locator('#root')).not.toBeEmpty();
  }
  test('Review is explicit by default, expires and never carries over a wallet change', async ({page}) => {
    await page.clock.install();
    await openFixture(page);
    const button = name => page.getByRole('button',{name,exact:true});
    const calls = page.getByLabel('Callback count');
    const stage = page.getByLabel('Stage');
    await button('Decline review').click();
    await expect(button('Retry')).toBeVisible();
    await button('Switch identity').click();
    await expect(button('Retry')).toHaveCount(0);
    await button('Switch identity').click();
    await expect(button('Retry')).toHaveCount(0);
    await button('Review').click();
    await expect(stage).toHaveText('ready');
    await expect(calls).toHaveText('0');
    await button('Switch identity').click();
    await expect(button('Confirm')).toHaveCount(0);
    await button('Review').click();
    await expect(stage).toHaveText('ready');
    await page.clock.fastForward(181000);
    await expect(button('Confirm')).toHaveCount(0);
    await expect(calls).toHaveText('0');
    await button('Review').click();
    await button('Confirm').click();
    await expect(stage).toHaveText('sent');
    await expect(calls).toHaveText('1');
  });
  test('The existing automatic callback option still requires an affirmative engine verdict', async ({page}) => {
    await openFixture(page,'?automatic');
    await page.getByRole('button',{name:'Fail check'}).click();
    await expect(page.getByLabel('Stage')).toHaveText('error');
    await expect(page.getByLabel('Callback count')).toHaveText('0');
    await page.getByRole('button',{name:'Review',exact:true}).click();
    await expect(page.getByLabel('Stage')).toHaveText('sent');
    await expect(page.getByLabel('Callback count')).toHaveText('1');
  });
});
