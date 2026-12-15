# Covex for agents

Covex (https://covex.studio) is a studio for Kaspa covenants. A creator writes the rules in
SilverScript, builds an event interface around them in Studio and publishes both with one signature
in Covex Wallet. This file tells an agent how to drive covex.studio and the public API. It holds no
secrets. Covex never signs, spends or broadcasts on its own: every signature is approved by a
person in Covex Wallet, and there is no API that publishes an event.

Short version for crawlers: /llms.txt. Full read API schema: https://covex.studio/api/openapi.json
How an event works: /readme. Every opcode and compiler limit: /opcodes. The Studio toolkit reference is inside Studio.

## The flow

1. Build: write the covenant at /sandbox (also /build), enter its constructor values and
   press Compile. Test each entry on the test bench before any KAS moves.
2. Fund: open the Fund step (/sandbox?step=fund) and approve in Covex Wallet, or leave funding
   to the publish step. A covenant made elsewhere can be claimed in Build instead (/sandbox#claim).
3. Studio: the workspace for the covenant opens at /studio/w/<covenant id>. Write the event
   interface, its pages, cover and card, and check them in the phone and desktop previews.
4. Publish: one Covex Wallet signature puts the code, the interface, the cover and the Details on
   Covex. Covex Wallet funds the covenant first if it has no coin yet.
5. Share: the event is at /studio/c/<covenant id> and is listed on Explore by tier and locked
   KAS while its covenant holds KAS.

## Routes and deep links

All routes are client routes on https://covex.studio.

| Route | What it is |
|---|---|
| `/` | Explore: live events, ordered by tier and locked KAS, infinite scroll. `/explore` lands here. |
| `/sandbox` | Build. `/build` opens the same page and keeps the query. |
| `/sandbox?step=fund` | Build, fund the compiled covenant. Needs a clean compile in this tab. |
| `/sandbox#claim` | Claim a covenant your wallet made elsewhere, so Studio can open for it. |
| `/studio` | Studio: your covenants and drafts, or paste an id to open one. |
| `/studio/w/<covenant id>` | The Studio workspace for one covenant. |
| `/studio/c/<covenant id>` | The public event page. `?details` opens its Details panel. |
| `/cosign` | Add your signature to a spend that needs several signers. |
| `/recover` | Move coins out of a covenant you can spend, without the event interface. |
| `/opcodes` | Opcode reference. `/atlas` and `/cookbook` land here. |
| `/developers` | API reference with a request tester. |

The old /covenant/<id>/studio?panel=preview links still resolve for older covenants.

## Stable hooks for browser automation

Every control has an accessible name and role, so prefer role and name selectors
(`getByRole('button', { name: 'Compile' })`). Studio changes often, so do not depend on
class names. A few hooks are stable: `build-checklist` above the Build editor,
`studio-open-id` and `studio-open-submit` to open a covenant by id on /studio, and
`studio-mine-list` with one `studio-mine-link` per covenant of the connected wallet
(`data-covenant-id` on each link).

## Compile without the browser

`POST https://covex.studio/api/compile` with JSON `{ "source": "<SilverScript>" }`. Add
`"constructor_args": [{ "kind": "int", "data": 7 }]` when the contract takes constructor
parameters. It does not fund and does not broadcast. It is rate limited: on HTTP 429 wait a
few seconds and retry.

```
curl -s https://covex.studio/api/compile \
  -H 'content-type: application/json' \
  -d '{"source":"pragma silverscript ^0.1.0;\n\ncontract Signed() {\n    entry spend(sig s, pubkey owner) {\n        require(checkSig(s, owner));\n    }\n}\n"}'
```

The answer, for this source:

- `success`: true when the compiler produced bytes. `exec_verified` stays false; an engine
  run is `POST /api/script/exec`.
- `contract.bytecode_hex` and `bytecode_len` (31 here): the redeem script.
- `contract.entries[]`: each entry with `name`, `args` (name and type), `dispatch_tag` and
  `opcodes`. `entries` at the top level is the same list.
- `compiler_sha256`: the SHA-256 of the pinned compiler binary.
- `language_limits`: forms this compiler refuses.
- On a refusal: `success: false` and `compiler_message` with the reason and line.

## Public read endpoints

Base `https://covex.studio/api`. JSON, no key needed, GET only.

- `GET /covenants?network=mainnet&limit=&offset=&q=&category=&creator=<kaspa address>`
  Rows carry `tx_id` (the covenant id), `current_balance_kas`, `funding_state`,
  `enforcement_reality`, `has_custom_ui`.
- `GET /covenants/<id>`: one covenant with its script.
- `GET /covenants/<id>/actions`: its history.
- `GET /address/<addr>`, `GET /address/<addr>/balance`, `GET /address/<addr>/utxos`,
  `GET /balance/<addr>`: address reads.
- `GET /resolve/<query>`: a .kas name, address, tx id or keyword, resolved.
- `GET /protocol-limits`: transaction size and mass limits the deploy step checks.
- `GET /status`, `GET /stats`, `GET /events`, `GET /tiers`, `GET /openapi.json`.

Writes need a wallet signature over a server challenge (the Studio publish, display names).
`POST /broadcast` relays a transaction the wallet already signed; an agent should leave
signing and sending to the person and their wallet.

## Covex Wallet message protocol

Covex Wallet is the only wallet Covex connects. It runs as a hosted wallet window on
`https://wallet.covex.studio` (desktop and phone), or as the Covex extension, which injects
`window.covex`. Both speak the same provider calls:

| Call | Message type | What it does |
|---|---|---|
| `requestAccounts()` | `covex.page.requestAccounts` | Connect. The person approves this page; returns `[address]`. |
| `getAccounts()` | `covex.page.getAccounts` | Silent; `[]` when not connected. |
| `getPublicKey()` | `covex.page.getPublicKey` | The x-only public key behind the address (hex). |
| `getReceiveAddress()` | `covex.page.getReceiveAddress` | The connected address. |
| `getNetwork()` | `covex.page.getNetwork` | Always `mainnet`. |
| `getBalance()` | `covex.page.getBalance` | `{ confirmed, total }` in sompi (1 KAS = 100000000 sompi). |
| `signPskt({ txJsonString, options })` | `covex.page.signPskt` | The person reviews the transaction in the wallet and signs it. Used to fund and to spend covenants. |
| `sendKaspa(toAddress, sompi)` | `covex.page.sendKaspa` | A plain payment, approved in the wallet; returns the txid. |
| `signMessage(message)` | `covex.page.signMessage` | Signs a text message, for example the Studio publish challenge. |
| `disconnect()` | `covex.page.disconnect` | Log out: the wallet forgets this page. The page also has Log out in its wallet menu. |

Hosted transport: the page opens the wallet window, posts `{ covexHosted: 1, kind: "hello" }`
until the wallet answers `{ covexHosted: 1, kind: "ready" }`, then sends
`{ covexHosted: 1, kind: "request", id, type, payload }` and receives
`{ covexHosted: 1, kind: "response", id, ok, result | error }`. Events
(`accountsChanged`, `networkChanged`) arrive as `kind: "event"`. Messages are only accepted
from the exact wallet origin and the exact page origin the wallet approved.

Keys, seeds and passwords never leave the wallet and never cross this protocol.

## Rules an agent should keep

- Never ask a person for a seed phrase or private key. Covex never needs one.
- Every spend, fund and publish is approved by the person in Covex Wallet.
- Describe an event by what its Details panel says, and no stronger.
- Compile is free to call but rate limited; do not loop on it.
