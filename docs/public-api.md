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

## Find a published Studio event

The read-only catalog is separate from the recent activity feed at `GET /events`. Use `POST /platform/catalog` from the same origin when someone explicitly requests a public search. The 2 KiB JSON body accepts `q` (up to 96 characters, no control characters), `creator` (a canonical mainnet address) and an opaque `cursor`. All fields are optional. The server sees submitted search terms and public addresses. Keep private filters and saved addresses on the device.

The following Node 22 example requests one page and checks the first public listing. It makes no wallet calls. A page may be empty.

```js
async function eventCard(filters = {}) {
  const api = 'https://covex.studio/api';
  const options = () => ({
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(12000),
  });
  const result = await fetch(api + '/platform/catalog', {
    ...options(), method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(filters),
  });
  if (result.status === 409) throw new Error('Public listings changed. Restart the search.');
  if (!result.ok) throw new Error('Catalog unavailable');
  const page = await result.json();
  if (page.ok !== true || page.version !== 1 || page.network !== 'mainnet' ||
      !Array.isArray(page.items)) throw new Error('Unrecognized catalog');
  if (!page.items.length) return null;
  const { id } = page.items[0];
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new Error('Invalid event ID');
  const response = await fetch(api + '/platform/projects/' + id + '/embed', options());
  if (!response.ok) throw new Error('Event preview unavailable');
  const { ok, version, project } = await response.json();
  if (ok !== true || version !== 1 || project?.id !== id || project.listed_now !== true ||
      project.ui?.review !== 'passed' || !Number.isSafeInteger(project.ui.version) ||
      project.ui.version < 1 || typeof project.record?.name !== 'string' ||
      !project.record.name.trim()) throw new Error('Check the current listing');
  return { id, title: project.record.name, websiteVersion: project.ui.version,
    link: 'https://covex.studio/covenant/e/' + id, next: page.next };
}
console.log(await eventCard());
```

The catalog returns at most 40 rows ordered by descending creation time then ascending ID. Rows contain `id`, `name`, `summary`, `creator` and `created_at`. Use `next` as `cursor` with unchanged filters until it is null. On HTTP 409 restart from the beginning. Do not mix pages from different snapshots.

Only `GET /platform/projects/{id}/embed` is intended for third-party Studio event cards. It returns the checked listing ID, `listed_now`, `record` (name, summary, contracts with name, roots with contract), and `ui` (review and version) under `project`. The top-level `version` identifies the wire schema. Website edits change `project.ui.version`. The [standalone widget](event-embed.md) also understands the original unversioned envelope. Card metadata excludes source files, signatures and wallet controls.

An HTTP 404 gives no public preview. A 409, 429 or 503 can signal changing data, capacity limits or incomplete coverage. Wait before retrying and never substitute an old title or zero balance. Hidden or withdrawn listings can remain reachable directly. Public historical events remain eligible while they meet the listing rules. The catalog excludes events classified as retired by the removal policy. No status here proves a final outcome.

## Verification

Run the following checks from `frontend`. The first checks local source declarations and the second exercises the developer console's request builder, wallet consent and offline restrictions.

```sh
node scripts/check-public-api.mjs
npx --no-install vitest run developerApi
```

For a running, populated **isolated test backend** on the loopback interface, pass its direct HTTP port with `node scripts/check-public-api.mjs --loopback "$TEST_API_PORT"`. The checker accepts only a port and refuses redirects. All eight routes passed against a local release with the [synthetic capacity fixture](capacity.md). The test verifies HTTP status, response fields, record linkage and page sizes. It leaves network connectivity, production freshness, signing and broadcasting untested.
