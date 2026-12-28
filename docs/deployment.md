# Releasing Covex and Covex-Wallet

The previous single-repository timer cannot establish the wallet pin or validate a reviewed release set. Keep the paired release manual unless verified automation already owns the promotion. Never run two deployment paths for one release.

The legacy timer refuses to build or promote a checkout that requires the paired release verifier. It also refuses an installed browser stamp with a wallet source pin, an incomplete stamp or a development build. Keep that timer inactive on paired systems. Its dry run cannot establish deployment readiness for this workflow.

## Prepare and inspect the release

1. Compare clean checkout heads with the intended GitHub revisions for Covex, Covex-Wallet and covex-recovery. Preserve existing work and the previous release pointers. Verify the local [test gates](testing.md), independent review, required workflow conclusions, branch protections and exact merged heads. Repeat verification if a merge changes any tested source.
2. Match host identity and the running service inventory to the private operator record. Check node sync, public and local health, free space, restart side effects and job dependencies. Stop if a switch could trigger payments, change keys or affect unrelated services.
3. Take a restricted backup of the application trees, service and proxy configuration, deploy metadata and backend executable. Verify the archive and extracted binary digests. Check database compatibility in both directions and rehearse the [rollback](rollback.md). Keep this material outside public directories.
4. Stage new immutable directories under the intended unprivileged build account. Export the recorded full `COVEX_COMMIT_SHA`, `COVEX_WALLET_COMMIT_SHA` and `SOURCE_DATE_EPOCH`. In `frontend/`, run `npm ci`, `node scripts/check-wallet-parity.mjs --candidate --build`, `npm run build:webwallet`, then `npm run build`. Confirm release flags, exact site and wallet pins, worker digest and protocol. Use the reviewed paired wallet mirror if the host serves one. Build the locked backend with its reviewed `GIT_COMMIT` and compare the executable with the reviewed build.
5. Compare the release inventory below with independently reviewed bytes. Preserve older immutable assets for cached clients. Check both versions across the switch, including the updated wallet with the previous site. The previous shell must either obtain compatible data or stop approval safely.

## Check the canonical source after integration

For each CovexStudio repository, use an isolated complete clone with the target and reviewed changes available. Record the full main revision immediately before integration and the exact reviewed head. Inspect the proposed workflow changes, including every push, pull request and deployment trigger. Hold the release if the target changes during review.

```sh
python3 -B deploy/test_source_integration.py
python3 -B deploy/check_source_integration.py "$REPO" "$CLONE" "$BASE" inventory "$REVIEWED_HEAD" > "$REVIEW_FILE"
sha256sum "$REVIEW_FILE"
```

Keep the record private. Have the reviewer verify the changed paths and modes against the intended work, the complete tree and the workflow files. Save the approved digest separately. After a protected merge, obtain the new main revision directly from GitHub, fetch its objects into the clone and repeat the comparison against the same recorded base.

```sh
python3 -B deploy/check_source_integration.py "$REPO" "$CLONE" "$BASE" compare "$CANONICAL" "$REVIEW_FILE" "$APPROVED_DIGEST"
```

The check compares the entire tree, including deletions, executable bits and workflow changes. A squash can preserve the reviewed tree without preserving the feature commit in its ancestry. The output always leaves release eligibility false. Bind the independent GitHub review, CI results, reproducible builds and the release inventory below to the actual canonical revision. A different effective source or artifact needs fresh review and both verification passes. This local comparison cannot authenticate the origin, the remote branch or any approval.

## Build and review the meter

Build the non-signing meter in its separate engine workspace from the same reviewed Covex checkout. Keep its own lockfile and the locked compiler toolchain.

```sh
(cd backend/toccata-engine && cargo build --locked --release --bin toccata-meter)
```

Before staging, run the following check in the isolated Linux build job against the trusted local build. Use the digest from the separate build record. Never execute an unreviewed staged file. The check runs two synthetic v0 inputs through the same resource limits as the backend and requires eight clean refusals.

```sh
python3 -B deploy/test_meter_binary.py "$PWD/backend/toccata-engine/target/release/toccata-meter" "${METER_SHA256:?verified build digest required}"
```

Verify that the target service account can execute `/usr/bin/prlimit` with the address-space, CPU, core, file-size and file-descriptor limits used in the test. Include this in the preflight on an isolated replica with the production service restrictions. A matching digest alone cannot establish that the launcher works. If the launcher or meter fails, a completed compiled input cannot receive a verified cost. Keep promotion on hold.

Stage the executable from the release target directory as `bin/toccata-meter` beside `toccata-exec`, `toccata-joined` and `toccata-replay2`. The default build output is `backend/toccata-engine/target/release/toccata-meter`. Keep the staged files immutable. If the service uses `COVEX_TOCCATA_METER`, configure the absolute path to the same reviewed executable.

## Review the multi-input and replay engines

Build the native tools from one reviewed revision in a clean workspace. From the repository root run `cargo build --manifest-path backend/toccata-engine/Cargo.toml --locked --release --bins --example toccata-inspect`. Retain the source revision, locked dependency graph, toolchain, build log and independently verified digest of each result. The inspector lives under `target/release/examples/`. Do not reuse a binary from a previous installation on the strength of its filename.

The backend writes private frames to standard input. It uses `joined-sighash-stdin` and `joined-spend-stdin` for multi-input checks, `replay2-stdin` for version 1 and `genesis-deploy` for the genesis operation. The version 0 authoring lab uses a separate `author-v0-stdin` format. A successful unsigned example alone cannot establish compatibility. Run the [isolated engine tests](testing.md) with the actual candidate binaries. Stop on missing provenance, skipped required tests, unsupported modes, inconsistent costs or differing verdicts. Never retry a private request with positional arguments.

Stage the reviewed files as `bin/toccata-joined` and `bin/toccata-replay2`. Use absolute service paths in `COVEX_TOCCATA_JOINED` and `COVEX_TOCCATA_REPLAY2` or leave both unset for discovery beside the reviewed `COVEX_TOCCATA_EXEC`.

Require a fresh independent runtime review before this release. Compare the meter build and its isolated measurements with the reviewed fixtures. Record the approved executable digests in `builds.meter_sha256`, `builds.joined_sha256` and `builds.replay_sha256` alongside the other required pins. Retain the independent digest of the complete profile. A previous profile missing any pin cannot authorize the new build. After restart compare each `runtime_pair.observed` field with the reviewed pin and apply every other [runtime gate](runtime-pair.md). For rollback restore the complete previous set, its matching verifier and its own unexpired review.

## Compare the staged files

Use Python 3.11 or later. A private staging directory contains `site/` and `wallet/` for the two complete web roots, `recovery/` for the corresponding independently verified ZIP files, and `bin/` for the executables named `covex-backend`, `toccata-exec`, `toccata-replay2`, `toccata-joined`, `toccata-meter`, `covex-submit-tx`, `silverc` and `argentc`. Include any other required helper executables in `bin/`. Record the helper version and verify its response format separately. Put the pins, checks and output manifest outside the staged tree.

Stage the browser’s [current download](../frontend/src/lib/recoveryReleases.js) and its single-line `.zip.sha256` file from the site build under `site/tools/`. Copy the same named ZIP from the independently verified recovery release to `recovery/`. Compare the first line of that release’s `SHA256SUMS` against the [frontend checksums](../frontend/tools/checksums/) and the [deployment registry](../deploy/recovery-archives.sha256). The final registry line selects the current release. If publishing a new kit, append its reviewed ZIP digest and filename in browser release order. Preserve existing lines. Keep this registry and the contract archive pins alongside the release verifier.

Retained historical site ZIPs need their matching reviewed copies under `recovery/`. Historical checksum files may be omitted. Any supplied checksum must match the pinned ZIP and filename exactly. An older valid ZIP cannot replace the current download. During [rollback](rollback.md), use the previous release’s protected checkpoint, verifier and original pins. Keep that target intact and never edit a newer registry to make a previous release pass.

Build the site in a fresh checkout without a mounted registry or generated covenant folders. Use the reviewed, offline copy of the published `covenant-src/` and `covenant-spec/` folders as the only contents of `$PUBLIC_ARCHIVE`. Stage them once before inventory. The release includes the exact published bytes, including historical mismatches. A checksum proves continuity of the file, never that a historical program recompiled correctly. Review compiler outputs, archived sources and outstanding warnings separately before changing [the pinned file list](../deploy/contract-archive.sha256). If an earlier build produced either folder, stop and investigate the difference. If staging is interrupted, discard the incomplete offline copy and start from a fresh build. Keep the prior archive with the rollback release.

The pins JSON maps each exact repository name to its full commit hash. The checks JSON maps each name to its verified `head`, boolean `protected_checks_satisfied` and `reviews_satisfied`, a list of `required` workflow names, and a `checks` object keyed by workflow name. Each check needs a numeric GitHub run `id`, a matching `sha` and the actual `conclusion`. Authenticate the run details independently. Keep the approved inventory digest in a separate review record.

Before staging a switch, run the [paired read comparison](capacity.md#compare-release-reads) on the reviewed API binaries. Stop on any nonzero exit. Preserve the reports, their digests and the comparison in the private release record.

Record the independently reviewed workflow requirements in a private JSON file outside staging. For each of the same three repository names include exactly `head` and `required`. Use the full reviewed SHA and the distinct workflow names from branch protections and rulesets. Verify job-level requirements in GitHub as well. Use an empty list only after confirming that no workflow is required. The built-in authoring and wallet workflow checks still apply. Use one result per workflow. Multiple jobs of a single run belong to that workflow.

Set `COVEX_CI_POLICY_FILE` to the absolute path and `COVEX_CI_POLICY_SHA256` to the digest from the separate review record. Authenticate this export independently of the results. Recheck protections under the lock. A changed head or requirement needs a fresh review. Never infer the required workflow list from the runs that happened to finish.

Supply the [reviewed runtime profile](runtime-pair.md) in `COVEX_RUNTIME_PAIR_FILE` and the digest from the independent review record in `COVEX_RUNTIME_PAIR_SHA256`. Keep the absolute profile path outside the staged tree. Protect both inputs from writes by the service. Missing or expired evidence stops verification.

```sh
python3 deploy/test_release_set.py
python3 deploy/test_running_release.py
python3 deploy/test_release_rehearsal.py
python3 -B deploy/test_rollout_observations.py
python3 -B deploy/test_public_roadmap.py
python3 -B deploy/test_dependency_inventory.py
python3 -B deploy/test_source_integration.py
# In the isolated build job, only for the trusted, locally compiled binary
python3 deploy/test_release_binary.py "$LOCAL_BACKEND" "$COVEX_COMMIT_SHA"
python3 deploy/stage_contract_archive.py "$PUBLIC_ARCHIVE" "$STAGE/site"
python3 deploy/release_set.py "$STAGE" inventory "$PINS" > "$INVENTORY"
sha256sum "$INVENTORY"
export COVEX_RUNTIME_PAIR_FILE COVEX_RUNTIME_PAIR_SHA256 COVEX_CI_POLICY_FILE COVEX_CI_POLICY_SHA256
python3 deploy/release_set.py "$STAGE" verify "$INVENTORY" "$REVIEWED_SHA256" "$CHECKS"
```

The verifier reads files only. It cannot grant an approval or establish the authenticity of supplied CI data. The rehearsal uses a temporary filesystem replica. Verify the specific host rollback procedure against the actual protected backup as a separate step.

## Switch and verify

1. Acquire the deployment lock **before the first switch**. Recompare all previous pointers, active process bytes, host state, branch heads and the approved release inventory under that lock. Repeat the release verification command under the lock. Compare the direct node version and API identity with the reviewed profile and check node sync and UTXO indexing. Verify the Nginx configuration and the rollback target again. Stop on any drift. Start a [new observation generation](#keep-both-observation-passes-on-one-rollout) before changing any active target.
2. Switch the staged wallet atomically and confirm the hosted identity, worker and clean disconnected setup with the old site. If the backend changed, install only its verified binary, restart only that service and verify local and public health. Wait for fresh advancing observations and confirm the measured builds, `runtime_pair.matched` and `submit_ready` on `/status`. Move the site pointer only once its API and wallet are healthy. Keep the lock through immediate validation or rollback.
3. Allow for Nginx and public cache expiry. Verify [health](production-health.md), fresh and cached application shells, all build revisions, asset hashes, service workers, recovery downloads and the running executable. Run two read-only verification passes on the same release. Replay writes, failures, recovery and load only on a disconnected copy. Correct defects in source, requalify the release and repeat the checks. Extension store publication is separate.

## Compare the active pair

Use the protected staging directory and the original review digests. Keep the runtime pair environment from the staging check. Under the deployment lock, supply the two **active** web roots from the effective Nginx configuration. Do this after the switch, before unlocking, and repeat under the lock after any restore using the restored release's evidence.

```sh
python3 -B deploy/check_running_release.py --stage "$STAGE" --manifest "$INVENTORY" \
  --digest "$REVIEWED_SHA256" --checks "$CHECKS" --site "$SITE_ROOT" --wallet "$WALLET_ROOT"
```

The check compares every file in both roots, including retained chunks, to the reviewed inventory. It hashes the active process image via the service PID, checks the local status and measured node and helper identities against the reviewed profile, then checks the service and both pointers again. The old timer must be disabled or masked and both the timer and its service inactive. The command only reads systemd and the local status endpoint. It never follows redirects. A failure stops verification. Check the original records and current host state before deciding whether to roll back.

This comparison cannot prove what a remote browser received. Verify the public origins, cache behavior, direct node state and operational alerts independently. The older timer self-check expects a single-source install and requires an active timer. Do not enable that timer to clear its alarm on a paired deployment.

## Check the public roadmap

From an independent client with the reviewed staging directory, run the following command after public cache settlement and during each live pass. Save the successful JSON output alongside that pass. Preserve a failure separately and investigate any difference before continuing.

```sh
python3 -B deploy/check_public_roadmap.py --stage "$STAGE" \
  --manifest "$INVENTORY" --digest "$REVIEWED_SHA256"
```

The check compares the entire local stage to the reviewed inventory before contacting the site. It uses direct HTTPS GET requests to covex.studio and follows no redirects. It checks the public roadmap at both ends of the run and compares the home shell, build identities, sitemap, social image, module entry, public content, scripts and styles by digest. A successful response proves only the observed bytes from this client at these times.

In a fresh browser, open [the public roadmap](https://covex.studio/roadmap) directly. Check it again by following the header, Docs, Developers and footer links. Verify the research selections, history navigation, keyboard return, narrow layout and local fictional grant example. Repeat with a returning browser. Keep wallet connections, signatures, paid actions and broadcasts out of both live passes. Use the paired offline artifacts for financial and destructive cases.

## Keep both observation passes on one rollout

A rollback can restore the exact candidate bytes. A matching manifest alone cannot tell whether two observations belong to the current deployment. Keep `manifest.json`, the reviewed inventory and all source pins immutable. Use one protected, durable `ROLLOUT_DIR` per environment, owned by the operator with mode 0700, outside the served trees, evidence, backups and rollback set. Keep the **current generation** in an independent protected operator record that survives host restores. Every deployment path must participate.

Under the deployment lock, set `CANDIDATE_DIR` to the frozen candidate directory and `CANDIDATE_SHA256` to its independently recorded manifest digest. Confirm the candidate covers this exact reviewed inventory. Use the same verified inputs and active roots as above. Read `GENERATION` from the independent record. Use `initial` only on first installation with an empty state directory.

```bash
set -euo pipefail
umask 077
rollout() {
  python3 -B deploy/rollout_observations.py --state-dir "$ROLLOUT_DIR" \
    --generation "$GENERATION" --candidate "$CANDIDATE_SHA256" \
    --digest "$REVIEWED_SHA256" "$@"
}
observe_rollout() {
  local comparison
  comparison=$(python3 -B deploy/check_running_release.py --stage "$STAGE" \
    --manifest "$INVENTORY" --digest "$REVIEWED_SHA256" --checks "$CHECKS" \
    --site "$SITE_ROOT" --wallet "$WALLET_ROOT") || return 1
  printf '%s\n' "$comparison" | rollout "$1" --inventory "$INVENTORY" \
    --ledger "$CANDIDATE_DIR/ledger.json"
}
GENERATION=$(rollout begin)
printf '%s\n' "$GENERATION"
```

**Before moving any pointer**, record the new generation independently with the target digests and read it back. Stop on failure. Archive prior reports and ledger history privately. Reopen both LIVE rows with status `OPEN` and empty proof and hash fields and reopen dependent decisions. Leave the manifest unchanged. A new `begin` invalidates both passes immediately. Repeat it with the verified target inputs before *every* switch, rollback or interrupted restore, even when restoring identical bytes. Never resume a partial switch as a completed rollout or restore observation state from backup.

After the complete switch, immediate health checks and cache settlement, run the following steps separately. Hold the deployment lock for each comparison and transition. At both ends of each pass compare the independently recorded generation with the one retained for the pass. Stop on any intervening release, restart, failed check or uncertainty. Reconcile ownership and health before starting over with a new generation.

1. Run `(set -C; observe_rollout open1 > "$CANDIDATE_DIR/evidence/$GENERATION-LIVE1.txt")`. Keep the generated header intact. Perform the complete clean-profile public and isolated pass. Append the actual observations and full case matrix to this file.
2. Record the exact report SHA-256, relative `evidence/…` path and frozen candidate digest in the LIVE1 ledger row. Run `observe_rollout seal1` and compare its output with the file digest. A seal accepts the current row as `RUNNING` or `PASS` and only captures bytes. Record `PASS` only after a genuine successful outcome.
3. After successful LIVE1, repeat with `open2`, a new `$GENERATION-LIVE2.txt` and `seal2` for LIVE2. Opening and sealing LIVE2 require LIVE1 to remain `PASS`. The second header binds the first report digest. Use independent clean and returning profiles and collect fresh observations.
4. With both outcomes independently recorded as `PASS`, under the lock run `observe_rollout check` and the unchanged `python3 -B "$KIT/verify_coverage.py" --stage live "$CANDIDATE_DIR/ledger.json"` using the original verification kit. Require both checks on the same frozen files. Repeat the rollout check before final closure alongside the required coverage and review gates.

The helper only writes local observation state. It cannot authenticate supplied comparisons, detect an unrecorded switch or a simultaneous restore of both state and the independent record, judge observation quality, approve ledger statuses or authorize deployment. Keep the operator environment and all inputs protected. A missing or inconsistent record blocks reuse of either pass. Preserve incident evidence and follow the locked rollback procedure.

## Protocol changes

Use the [versioned review procedure](protocol-readiness.md) to compare both interpreters, exercise the disabled operations and bind the results to the frozen candidate before promotion.
