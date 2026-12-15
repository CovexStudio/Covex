# Covex developer onboarding

This path matches the public API that `GET /api/openapi.json` advertises. It does not widen CORS or hosted-wallet origins.

## Layers

1. **Authentication.** A wallet signature over a server-issued challenge proves control of one address.
2. **Organization authorization.** There is no organization or tenant role. A signature is not a grant to act for other addresses.
3. **Covenant permission.** Spend rights live in the redeem script. An integration cannot satisfy a covenant with an API token.

## Registration and scopes

Public reads need no key. Write actions that change a page, name, or market roster require the indexed owner signature for that exact digest, revision, and nonce. Least privilege is that challenge: it binds one action. Revoke by discarding the nonce after use; a used nonce cannot be replayed.

Origin verification is the compiled CORS list in `backend/src/site_config.rs`. Allowed origins are exact URLs. Wildcards are refused.

Rate limits are the backend per-IP limiter. Do not scrape around them.

## Wallet actions

Every wallet method an integration requests (`kaspa_requestAccounts`, `kaspa_signMessage`, `kaspa_sendTransaction`, `kaspa_signPskt`) must be shown for explicit user review in Covex Wallet before signing.

## Sandbox

Use `docs/developers/sandbox.json`, `tests/fixtures/`, and `frontend/src/lib/developerApi.js` offline. The sandbox fixture is mainnet-shaped and refuses `POST /broadcast`. Do not point a sandbox at live signing. Experimental endpoints: `GET /analytics`, `POST /compile`, `GET /csp-reports/summary`.

## Examples

Examples are generated from the OpenAPI paths listed in `frontend/src/lib/developerApi.js`. Fetch the live schema from `https://covex.studio/api/openapi.json` and keep this inventory in step with it.
