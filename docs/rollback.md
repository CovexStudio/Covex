# Restoring a compatible release

Keep the previous site and wallet directories together with their hashes, protected service binary and deploy metadata. This release adds one optional integer column. Keep the column and the data written since the switch when restoring the previous service.

The operator checkpoint names a root-only release-specific rollback script. Run it with `--check` to verify host, allowed target pair, archive checksum, prior release identities and executable digest without switching live traffic.

Stop promotion on a mismatch. A later release requires its own manifest. Never roll back past a concurrent deployment.

To revert this release, run the same script with `--restore` under the deployment lock. It restores the previous pointers and, if changed, replaces the backend and metadata from the verified snapshot. Only the affected backend is restarted. Never restore an older wallet database or change a signing identity.

Wait for open-file cache expiry. Compare both public build documents, cached route shells, API commit, node synchronization and a read-only wallet launch. Reconcile any uncertain submissions using their transaction IDs. Never retry a broadcast as a consequence of rollback.

Preserve the failed candidate, logs and checkpoint for diagnosis. Avoid permanent cache purges, node resets or a host reboot.

## Data compatibility during this upgrade

The backend applies [the exact deployment amount expansion](../backend/migrations/rolling/0033_deploy_amount_sompi.sql) in a transaction after the ordinary SQLx migrations. The previous binary rejects unknown versions in the SQLx ledger, so this rolling expansion runs separately. The backend checks the column type, nullability, absence of a default and nonnegative constraint. On a lock timeout or unexpected shape, stop promotion. Leave the existing service and backups intact. Do not edit checksums or remove migration records.

Before switching, verify that the previous binary uses schema version 32. Keep a restorable database snapshot, the two executable digests, the exact source revisions and the public content hashes together. Rehearse the pair in a disposable, unprivileged loopback-only environment with PostgreSQL tools installed and no credentials, mounted operator data or worker connections. Supply the actual paths to the two verified local binaries.

```sh
python3 scripts/restore-rehearsal.py --previous "$PREVIOUS_BINARY" --candidate "$CANDIDATE_BINARY"
```

Require the upgrade, rollback and second upgrade to preserve the original recovery value and all committed rows. Check a write made by the old service, the restored publication digest, rejection of a substituted file and the interrupted transaction. The tool creates its own isolated database. It cannot certify the production backup.

Use one writer version at a time. The old service ignores the new column and its inserts leave it null. Keep submission paused during rollback and reconcile any records touched by the old indexer against the accepted outpoint before enabling new claims. The exact API field `amount_sompi_at_deploy` is a decimal string or null. Unknown historical amounts require a new observation. Never backfill from `amount_kaspa` or from a current address balance.

The report writer keeps the existing column layout. It uses empty JSON in the old raw report column. Readers group dynamic document paths even for older rows. A pre-change server can resume retaining raw browser reports and returning old paths, so review that privacy difference before rollback. Prefer a compatible build with the same minimization or contain the report route during the incident. Do not purge production records as part of a switch.

Keep the prior working interpreter and release profile with the old binaries. Follow the [compatibility procedure](protocol-readiness.md) before reopening any suspended operation. Restore request lookup, local files and public recovery downloads first. An unavailable settlement service must never cause a second payment.

## Open wallet requests and cached clients

Pause new submissions at the service boundary before changing versions. Keep transaction lookup, local files and read-only recovery available. Record each unresolved transaction ID and its input outpoints privately. A missing reply or a failed lookup cannot establish that the transaction was rejected. Verify each outcome from independent node data and retain ambiguous entries.

The previous client releases its v1 reservation after five minutes and cannot interpret the newer indefinite v2 reservation. **Keep submissions paused on that version until every unresolved send has been reconciled.** If the old client cannot safely resume, retain read-only access and restore a compatible client. Never delete the journal, clear a wallet vault, restore older account data or repeat a submission to test a rollback.

With a disposable profile in isolation, use the historical and replacement builds with the same origin. Check that the update notice waits for deliberate reload, a missing chunk cannot trigger a loop, and the original draft and both versions of the pending record survive a downgrade and return. Reproduce the browser checks from the frontend directory with `COVEX_PREVIOUS_DIST` and `FRONTEND_DIST` set to the absolute paths of the verified site builds.

```sh
node scripts/check-client-rollback.mjs
```
