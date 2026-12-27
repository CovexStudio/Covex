// Deterministic non-spendable local records for the browser asset census.
// A missing fixture produces an explicit unavailable result. Never fall
// through from this handler to an external provider.
export const STUB_COVENANT = Object.freeze({
  tx_id: '7'.repeat(64), network: 'mainnet', address: 'fixture-address',
  name: 'Local lock', covenant_type: 'P2SH', creator_addr: 'local-creator',
  timestamp: 1800000000, funding_state: 'funded', current_balance_kas: 1.12345678,
  balance_checked_at: 1800000000, amount_kaspa: 1.12345678, spendable: false, is_active: true,
});
export const STUB_CUSTOM_UI_COVENANT = Object.freeze({
  ...STUB_COVENANT, tx_id: '8'.repeat(64), custom_ui_enabled: true, custom_ui_source: 'creator',
  custom_ui_config: {surface:'code'},
  custom_ui_html: '<!doctype html><html><body><main>Local example</main><script>document.body.dataset.creatorScript="ran"</script></body></html>',
});
const fixtures = [STUB_COVENANT, STUB_CUSTOM_UI_COVENANT];

export async function stubBackend(page, origin) {
  const local = new URL(origin);
  if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1') throw Error('Loopback fixture only');
  await page.route('**/api/**', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== local.origin || req.method() !== 'GET' || url.pathname.includes('challenge')) return route.fallback();
    const path = url.pathname.slice(5);
    for (const record of fixtures) {
      if (path === 'covenants/' + record.tx_id) return route.fulfill({json:{covenant:record,success:true}});
      if (path === 'covenants/' + record.tx_id + '/actions') return route.fulfill({json:{covenant_id:record.tx_id, actions:[],total:0,truncated:false}});
      if (path === 'terminal-config/' + record.tx_id) return route.fulfill({json:{success:true,config:record.custom_ui_config || {},revision:0}});
    }
    const records = new Map([
      ['covenants',{covenants:fixtures,total:fixtures.length}],
      ['explore/removed-pages',{removed:[],pages:[]}],
      ['events',{events:[],total:0}],
      ['tiers',{tiers:[],on_sale:false}],
    ]);
    if (records.has(path)) return route.fulfill({json:records.get(path)});
    return route.fulfill({status:503,json:{error:'No external services during asset measurement'}});
  });
}
