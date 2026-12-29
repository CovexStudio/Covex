# Covex developer onboarding

Choose a [read-only card](../event-embed.md) for a third-party page or [public reads](../public-api.md) for your application. The [developer console](https://covex.studio/developers) and [OpenAPI document](https://covex.studio/api/openapi.json) cover part of the backend. The Studio catalog and event card routes have their own [integration example](../public-api.md#find-a-published-studio-event).

## Share an event

Use `https://covex.studio/covenant/e/EVENT_ID` for social links and `https://covex.studio/studio/c/EVENT_ID` for a direct visit. Replace `EVENT_ID` with the full 64-character hexadecimal Studio ID. An optional second 64-character covenant ID can follow the event ID. The preview describes the event as a whole. It does not verify the relationship of a supplied second ID to a covenant.

Supported social readers get a title, description, canonical URL and PNG for a currently public, reviewed listing. The preview excludes the request query. Human navigation can still forward route values through the app. Never include a private value in a shared URL. Fixed sitemap paths are independent of these dynamic links. A missing preview does not indicate whether a direct visitor can access a page.

The preview may show the observed sum of explicitly tracked unspent outputs. Child outputs outside that set are excluded. Incomplete reads omit the amount. Readers should inspect the event on Covex before making a decision. A social network can keep a previously received preview after a listing changes.

## Layers

1. **Authentication.** A wallet signature over a server-issued challenge proves control of one address.
2. **Organization authorization.** There is no organization or tenant role. A signature is not a grant to act for other addresses.
3. **Covenant permission.** Spend rights live in the redeem script. An integration cannot satisfy a covenant with an API token.

## Registration and scopes

Public reads need no key. For writes, follow the specific endpoint’s owner challenge, expiry and nonce requirements. Verify the proposed action and digest before authorizing it. Discarding a local copy cannot revoke a signature already sent.

Ordinary browser API origins follow the configured policy. The public Studio event card endpoint allows a credential-free cross-origin GET. This exception grants no access to wallet calls or write methods.

Rate limits are the backend per-IP limiter. Do not scrape around them.

## Wallet actions

The Covex Wallet extension exposes `window.covex`. In response to a user gesture, call `requestAccounts()` and handle refusal. Once connected, `getBalance()` and `getReceiveAddress()` read account data. Use the receiving address returned by the wallet.

Each `signMessage()`, `signPskt()` or `sendKaspa()` request requires separate wallet review. Pass amounts in sompi. A payment can be broadcast after approval. If the reply is lost, check the original transaction before retrying. See the [extension example](https://covex.studio/developers).

## Sandbox

Use `docs/developers/sandbox.json`, `tests/fixtures/`, and `frontend/src/lib/developerApi.js` offline. The sandbox fixture is mainnet-shaped and refuses `POST /broadcast`. Do not point a sandbox at live signing. Experimental endpoints: `GET /analytics`, `POST /compile`, `GET /csp-reports/summary`.

## Examples

For offline verification, run `node scripts/check-public-api.mjs` and `node scripts/check-event-embed.mjs` from `frontend`. The first checks local declarations. The second uses intercepted responses and Playwright.
