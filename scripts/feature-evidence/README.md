# Verify observable feature outcomes

The execution inventory checks which tests ran. This additional check asks whether a separate observer saw the expected result for each reviewed promise. It never submits requests, opens a wallet or promotes a release.

## Capture the review scope

Run from the root of a clean Covex checkout with its paired Covex-Wallet sibling.

```sh
python3 -B scripts/feature-evidence/check.py inventory > "$PRIVATE/declarations.json"
```

This command reads the existing route and service inventory, contract branches, templates, documented API and wallet methods, adapter table, bridge methods, Studio actions and project entry links. Inclusion means the item needs a decision. A retired action can require inspection and refusal evidence. An operator action needs private testing and a public absence check.

Manually reconcile reachable screens, controls, configuration, advertised paths and release artifacts. Add any additional promises under stable `claim:` IDs. The static inventory is a lower bound. Keep the approved catalog and observations outside public assets. Never generate the expected result from the test output.

## Evidence contract

The reviewed JSON catalog contains two objects. `declarations` must exactly equal the inventory. `features` maps every declaration and additional claim ID to a contract.

| Contract field | Meaning |
| --- | --- |
| `owner`, `expectedSource` | Responsible role and independent source of the expected result |
| `implementation`, `entry` | File binding and a specific implementation entry present in that file |
| `boundary`, `liveMode` | Safe observation limit and one of `read-only`, `browser-local`, `absence` |
| `cases` | Objects named `positive`, `negative`, `live`. Each holds a `test` file binding, `observer` and nonempty `expected` JSON object |

A file binding has the checkout-relative `path` and lowercase `sha256` of the exact file bytes. Observers are `storage`, `reopen`, `file`, `read-back`, `native`, `ledger`, `render` or `policy`. Reserve render observations for actual display requirements. A toast cannot establish persistence, dispatch or settlement.

For each pass the receipt index maps each feature ID to a map of case name to receipt SHA-256. Store each receipt as `<sha256>.json` beside the index. A receipt contains exactly the following fields.

| Field | Value |
| --- | --- |
| `candidate`, `stage`, `feature`, `case` | Reviewed manifest digest, exact pass, feature ID and case name |
| `mode` | `isolated` for both positive and negative replays. Only the live observation uses the reviewed live mode |
| `test`, `observer` | Test SHA-256 and observer from the case |
| `contract` | SHA-256 of the full feature contract serialized by `check.encode` |
| `status`, `observed` | `passed` and the observer's actual structured result |

Use decimal strings or exact integers for currency. Keep original commands, timings, builds, environments, raw logs and reviewer approvals in the independent release record. Receipt pins protect the reviewed bytes. They cannot establish that an observer is trustworthy or that a human approved a release.

## Check a pass

Supply pins from the separately retained review record. Run each local pass with two fresh isolated receipts per feature. Each live pass additionally requires a fresh live observation under the approved boundary, including for destructive scenarios replayed in isolation.

```sh
python3 -B scripts/feature-evidence/check.py check "$CATALOG" "$RECEIPTS" \
  --catalog-sha256 "$EXPECTED_CATALOG" --receipts-sha256 "$EXPECTED_INDEX" \
  --candidate "$MANIFEST_SHA256" --stage "$PASS"
```

Allowed passes are `FINAL1`, `FINAL2`, `LIVE1` and `LIVE2`. Any failure holds the affected pass. A positive comparison is only one part of release review.

## Collect and check the two Studio journeys offline

Use a fresh private destination outside the checkout and the build. Run both commands from the paired checkout in a disposable network namespace with only loopback, installed Playwright Chromium and a packaged frontend.

```sh
python3 -B scripts/feature-evidence/studio.py frontend/dist "$PRIVATE/studio-observations"
python3 -B scripts/feature-evidence/test_gate.py frontend/dist
```

The versioned contracts in `studio.py` cover the two Studio entry links on Explore. Each case runs in a separate clean browser profile. After a successful action, the editor must reopen on reload. After closing the tab, a script-free page independently reads IndexedDB. It compares the gallery index, saved snapshot, prior revision count, project name, file digests, source program and workspace path.

| Entry | Positive evidence | Negative evidence |
| --- | --- | --- |
| Start blank | A new project named Pine studio has all three reviewed starter files at revision 1 | Cancel returns to the picker and leaves the stores empty |
| Import project | A local copy of the [Nightwalk sample](../../docs/showcase/README.md) contains the original four files at revision 1 | A changed file with its original checksum leaves the stores empty and shows a retryable checksum error |

For either safe live observation, use only its positive action in a new disposable profile without a wallet. Close the original tab and use the exported `readStudioState(page, path)` observer with a blank same-origin page and the recorded workspace pathname. Discard the profile afterward. Keep the negative cases and injected no-op entirely isolated. The collector performs no live action.

The collector starts Chromium itself and accepts no precomputed outcome file. It checks the static build manifest before and after the probe. It requires the complete result set, compares observations with independent expectations and passes each receipt through the same action verifier as the release gate. Retain the printed scope digest separately. The output directory contains the full declaration inventory and two contracts in `catalog.json`, the artifact manifest, raw observations, four content-addressed receipts, their index and `scope.json` listing all missing contracts. Only a successful run emits this final scope record. These scoped receipts use the `OFFLINE` stage and cannot satisfy a release pass.

The disposable controls remove and alter receipts, swap actions, substitute false results and replace one submit handler with a success message that saves nothing. They must fail their corresponding checks even when the changed receipt bytes have a new digest. The full catalog check must continue to reject incomplete coverage.
