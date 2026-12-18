#!/usr/bin/env node
// Offline by default. Optional HTTP checks are restricted to the local test server.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const backend = read('../../backend/src/main.rs');
const consoleSource = read('../src/lib/developerApi.js');
const paths = ['/health','/status','/openapi.json','/protocol-limits','/covenants','/covenants/:covenant_id','/covenants/:covenant_id/actions','/events'];
for (const path of paths) {
  assert.ok(backend.replace(/\s+/g,'').includes('.route("' + path + '",get('), 'Missing GET ' + path);
}
const schemaPaths = ['/covenants','/covenants/{covenant_id}','/events','/status','/protocol-limits'];
for (const path of schemaPaths) {
  assert.ok(backend.includes('"' + path + '": {"get":'), 'OpenAPI route missing ' + path);
  if (path !== '/protocol-limits') assert.ok(consoleSource.includes("id: 'GET " + path + "'"));
}
console.log('Public API inventory passed for 8 read routes');
if (process.argv.length > 2) {
  assert.equal(process.argv[2], '--loopback');
  const port = Number(process.argv[3]);
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  async function get(path) {
    const response = await fetch('http://127.0.0.1:' + port + path, { redirect:'error', signal:AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.ok(!data.error && !data.network_unsupported, 'Invalid API reply');
    return data;
  }
  const health = await get('/health');
  assert.equal(health.status, 'ok');
  assert.equal(health.network, 'mainnet');
  const status = await get('/status');
  assert.equal(status.network, health.network);
  assert.equal(typeof status.node_connected, 'boolean');
  const spec = await get('/openapi.json');
  for (const path of schemaPaths) assert.ok(spec.paths[path].get);
  assert.ok(Object.keys(await get('/protocol-limits')).length);
  const page = await get('/covenants?network=mainnet&limit=25');
  assert.equal(page.covenants.length, Math.min(25, page.total));
  const txid = page.covenants[0]?.tx_id;
  assert.match(txid, /^[0-9a-f]{64}(?::[0-9]+)?$/i);
  const path = '/covenants/' + encodeURIComponent(txid);
  assert.equal((await get(path)).covenant.tx_id, txid);
  const actions = await get(path + '/actions');
  assert.equal(actions.covenant_id, txid);
  assert.equal(actions.actions.length, actions.total);
  const events = await get('/events?network=mainnet&limit=25');
  assert.equal(events.events.length, Math.min(25, events.total));
  assert.equal(events.returned, events.events.length);
  console.log('All 8 read routes passed loopback HTTP checks');
}
