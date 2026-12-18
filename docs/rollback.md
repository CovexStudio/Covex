# Restoring a compatible release

Keep the previous site and wallet directories together with their hashes, protected service binary and deploy metadata. This release has no schema change and needs no data restoration.

- The operator checkpoint names a root-only release-specific rollback script. Run it with `--check` to verify host, allowed target pair, archive checksum, prior release identities and executable digest without switching live traffic.
- Stop promotion on a mismatch. A later release requires its own manifest. Never roll back past a concurrent deployment.
- To revert this release, run the same script with `--restore` under the deployment lock. It restores the previous pointers and, if changed, replaces the backend and metadata from the verified snapshot. Only the affected backend is restarted. Never restore an older wallet database or change a signing identity.
- Wait for open-file cache expiry. Compare both public build documents, cached route shells, API commit, node synchronization and a read-only wallet launch. Reconcile any uncertain submissions using their transaction IDs. Never retry a broadcast as a consequence of rollback.
- Preserve the failed candidate, logs and checkpoint for diagnosis. Avoid permanent cache purges, node resets or a host reboot.
