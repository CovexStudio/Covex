# Verify retired bookmarks

`routes.py` holds the independent list of intended destinations. Update the policy only after reviewing a product change. The route inventory establishes that the bookmarks exist in source. The browser receives a list of input URLs without expected destinations. It checks a packaged site in new, wallet-free profiles on an isolated origin.

Run from the paired checkout in a loopback-only namespace with Playwright Chromium installed. Use a new private destination for each collection. Retain the printed scope digest separately.

```sh
python3 -B scripts/feature-evidence/routes.py frontend/dist "$PRIVATE/bookmarks"
python3 -B scripts/feature-evidence/routes_test.py "$PRIVATE/bookmarks" "$SCOPE_SHA256"
```

Each bookmark must replace the retired address and land on the intended screen. One Back action must return to the original guide. Representative malformed identifiers and stale references test the negative path. The probe checks the final address again after reload. It looks for the supplied identifiers in browser storage, history state, form values, rendered text and subsequent requests. It also checks for unexpected dialogs, writes and wallet requests. The two missing-page cases require an empty search field and keep the requested address.

| Destination | Required evidence |
| --- | --- |
| Home, Explore, Studio | Original headline and project entry points, listings directory or project picker |
| Build | Code view with funding unavailable, plus an empty lookup for legacy claim links |
| Recovery | Empty transaction input or standalone reader download links |
| About and opcode reference | The intended heading and corresponding document section |
| Development fixture and unknown path | Public missing-page state |

The [evidence format](README.md) applies here. Each packet retains the full inventory and only these measured contracts. The collector does not open a wallet, issue live observations, run a recovery file or test any claim transaction. An offline packet cannot satisfy release review. Recheck plain bookmarks separately on the promoted site with no provider or account. Keep malformed cases and all transaction scenarios isolated.
