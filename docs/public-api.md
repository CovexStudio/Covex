# Covex public reads

The same-origin API base is [covex.studio/api](https://covex.studio/api). Public reads need no wallet connection or API token. See the [interactive developer console](https://covex.studio/developers), the [OpenAPI document](https://covex.studio/api/openapi.json) and the [integration notes](developers/README.md). The schema describes a subset of routes. The health and action-history handlers are also registered in [the backend router](../backend/src/main.rs).

## Read contracts and history

Run this example in a Covex page on the intended origin. It sends GET requests only. Keep the complete returned `tx_id`, including any output index. A successful response may still contain an application error.

```js
async function read(path) {
  const response = await fetch('/api' + path, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const data = await response.json();
  if (data.error || data.network_unsupported) throw new Error('Covex could not serve this request');
  return data;
}

const page = await read('/covenants?network=mainnet&limit=25');
const id = page.covenants[0]?.tx_id;
if (id) {
  const path = '/covenants/' + encodeURIComponent(id);
  const { covenant } = await read(path);
  const history = await read(path + '/actions');
  if (covenant?.tx_id !== id || history.covenant_id !== id) {
    throw new Error('The requested contract could not be matched');
  }
  console.log(history.total, history.actions.length);
}
const feed = await read('/events?network=mainnet&limit=25');
console.log(feed.returned, feed.total);
```

| GET path relative to the API base | Response and interpretation |
|---|---|
| `/covenants` | `covenants[]`, `total`, `limit`, `offset` and optional first-page `stats`. Use `network=mainnet`. Pages accept up to 200 rows. Ranking can change between requests. |
| `/covenants/{covenant_id}` | A successful detail lookup returns `covenant`. Verify its `tx_id` and network. Treat custom UI and script content as untrusted data. |
| `/covenants/{covenant_id}/actions` | `covenant_id`, `actions[]` and `total`. This is a best-effort list with deployment and tier information where available, plus up to 200 retained activity rows. The total counts returned actions. |
| `/events` | `events[]`, `returned`, `total` and `address`. This is recent index activity. Normal writes trim its history. Filtering by creator address returns a null platform total. |
| `/health` | Process status, build and configured network. Use `/status` for current connection and indexing signals. |
| `/status` | Check `network`, `node_connected` and `node_sync`. Compare the reported tip and scanned DAA scores before depending on recently indexed data. |
| `/protocol-limits` | Numeric protocol and product limits for the running release. |
| `/openapi.json` | API version, published paths and parameters. |

Activity, list ranking and cached details cannot establish current spendability, a finalized outcome or a valid oracle signature. Verify current outpoints and signed evidence at the time of use. Keep wallet secrets, request payloads and private project data out of URLs. Never retry a submission on the strength of a failed read. See [transaction recovery](transaction-lifecycle.md).

## Verification

Run the following checks from `frontend`. The first checks local source declarations and the second exercises the developer console's request builder, wallet consent and offline restrictions.

```sh
node scripts/check-public-api.mjs
npx --no-install vitest run developerApi
```

For a running, populated **isolated test backend** on the loopback interface, pass its direct HTTP port with `node scripts/check-public-api.mjs --loopback "$TEST_API_PORT"`. The checker accepts only a port and refuses redirects. All eight routes passed against a local release with the [synthetic capacity fixture](capacity.md). The test verifies HTTP status, response fields, record linkage and page sizes. It leaves network connectivity, production freshness, signing and broadcasting untested.
