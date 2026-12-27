# Returning to a hosted wallet review

## If the app or wallet was interrupted

Keep the wallet tab open. Return to the original Covex tab, contract and account. If the review is still active, complete it once in the wallet or choose **Decline**. On a blocked popup, use **Open Covex Wallet** to provide a fresh browser gesture.

After reloading Covex, start the same action again only if no signature or submission has completed. The hosted provider can reattach to a surviving review for an identical request. A changed fee, input, account, route, query string or fragment makes it a different request. An application that rebuilds a transaction differently must start a fresh review.

If the wallet itself reloaded or the operating system discarded it, the old card is gone. Check the original transaction state before reviewing again. If a submission might have begun, look up its transaction ID and check the wallet's transaction recovery view first. Closing a tab cannot recall a signature already issued or a payment already submitted.

## What can interrupt approval

A signing request belongs to the provider, account and exact page that started it, including its query and fragment. The app checks for changes on focus, page restoration, history and visibility events. It rechecks immediately before a prepared request reaches the signer and before returning success. An inactive page can miss events. A fresh request from that page must still pass the network and session checks.

For an injected Covex provider with a silent account reader, the app checks that the original account is still available. If the wallet locked or the provider changed, reconnect from the original page. A different wallet cannot take over an outstanding review. A browser without an immediate history-change event may detect a changed URL only on the next handoff, reply or resume.

## How recovery works

The site presents its local preview. The hosted wallet performs independent review and approval in a top-level window or tab. This keeps the app outside the wallet's signing boundary. A cross-origin iframe cannot approve. The default mobile signing path uses messages addressed to the exact wallet origin. It puts neither transaction nor signature in the URL. Existing same-tab connection return and compatibility handling for older fragment clients are separate paths.

1. The provider sends a greeting. A wallet advertising `reviewVersion: 1` accepts a bounded review with the message or PSKT. The wallet verifies the browser-reported origin and keeps the original sending window.
2. With a remembered account and available session storage, the site records only an ID, a BLAKE2b digest and an absolute deadline under `covex.review.v1`. The digest covers method, full page URL, wallet origin, account, network and serialized payload. This marker grants no permission.
3. While a request waits, the wallet sends the original window an ID-only reminder every 750 ms. A reloaded site can use this to recover its wallet handle during an explicit retry. The site waits at most 3.5 seconds for that handle. The wallet checks the exact original window, origin, ID and digest. A duplicated tab with copied session storage cannot take over.
4. Approval requires a user click. The wallet then checks that the original site still has the matching active request using a one-time challenge. There is an eight-second limit for this check. On failure the wallet refuses the request. The keyring revalidates the account and authorization while holding its vault lock. A liveness response alone cannot initiate signing.
5. The provider checks wall-clock expiry on receipt, focus, page restoration and visibility changes. The wallet checks again after suspension and before key use. The normal wallet approval window is 120 seconds and the site reply budget is 130 seconds. Resuming a card preserves its original deadline. Timeouts cannot interrupt code while the operating system has suspended it.
6. Cancellation targets the matching review. A delayed or duplicate reply has no matching live request after settlement. Completed signatures are never stored for this recovery path. The app still has to verify any returned signature before assembly.

If storage is unavailable, an ordinary live review can still work. Reload recovery requires the original wallet, origin and surviving tab identity. If the requesting page stays frozen through the challenge, approval fails closed. Older wallets without the negotiated capability require a fresh review. Site drafts, native transports, browser extensions and payment journal recovery have their own lifecycles.

## Reproduce the checks

From `Covex/frontend` with frontend dependencies and the three Playwright browsers installed, run

```sh
npm run build:webwallet
npm test -- --maxWorkers=4 src/wallet/hosted/
node src/wallet/hosted/__tests__/resume.browser.mjs chromium firefox webkit
node scripts/check-wallet-review.mjs chromium firefox webkit
node scripts/check-app-wallet-lifecycle.mjs chromium firefox webkit
```

The [reload test](../frontend/src/wallet/hosted/__tests__/resume.browser.mjs) intercepts both origins, uses the built wallet with a test keyring, and returns a marker in place of a signature. It emulates standalone display mode, detaches the opener, duplicates the requesting tab, reloads both documents separately and advances the clock. It exercises review, cancellation, refusal and route invalidation. The [approval test](../frontend/scripts/check-wallet-review.mjs) covers transaction review, locked or changed accounts, network mismatch and explicit custom-script consent. Neither test signs or broadcasts a transaction. These checks do not establish behavior on a physical phone, an installed PWA or a browser that discards both tabs.

The [app lifecycle check](../frontend/scripts/check-app-wallet-lifecycle.mjs) mounts the React wallet context in an isolated 390 px touch viewport. It builds the fixture in memory. All requests are intercepted. A simulated injected provider delays responses and changes account, network and identity. The real hosted approval UI uses a marker-only keyring on a separate local origin. The test blocks the first popup, requires a new gesture, reloads the requesting page, checks that only one card is pending and exercises approval, refusal and cancellation.

See [wallet signing](wallet-signing.md) and [the transaction lifecycle](transaction-lifecycle.md).

## Local reminders

My activity shows expiring requests after verifying the current account and its missing signing slots. Set a lead time and choose **Enable browser alerts for this view** if you want a generic prompt while it stays visible. Permission alone does not start alerts on a later visit. Declining keeps the reminder on the page. A dismissed reminder leaves the underlying review and its original deadline intact.

There is no background delivery guarantee. Refresh after changing wallets, returning from sleep or restoring a tab. Check the original input, recipient and fee again. An alert cannot approve a request or establish that a payment completed.

See [data and recovery controls](local-data.md) before clearing a browser or removing a project.
