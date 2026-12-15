# Ops decisions (recorded by grokbot3, CC-13)

## 2026-11-26 (11:09 UTC): payout sender may fail over to public Kaspa nodes
Owner decision. Supersedes the 2026-08-10 "no public node failover" rule for the payout sender ONLY.
covex-backend (and its crawler and /covenant/broadcast) stays pinned to our own covex-kaspad, as
backend/src/wrpc.rs says.

What runs: /srv/covex/payout-sender/failover.mjs, called from the live submit step of payout-sender.mjs.
- Own node first: each send checks covex-backend /status (node connected, not stalled, tip moving within
  300 s) and then submits through POST /covenant/broadcast as before.
- Fail over only on a health or timeout failure: status down, own submit timeout, HTTP 502, 503, 504, or
  "helper unavailable". A node rejection (HTTP 400) is final and never retried elsewhere.
- Public path: the same keyless transaction goes through /srv/covex/bin/covex-submit-tx (Kaspa 2.1 Borsh,
  keeps covenant bindings) with KASPA_WRPC_URL_MAINNET set to a public wRPC node from the public resolvers
  (*.kaspa.stream, *.kaspa.red, *.kaspa.green, *.kaspa.blue). api.kaspa.org REST is NOT used to submit
  (its submit model drops covenant fields); it is used to look transactions up.
- No double send: the transaction id is computed locally (covex-submit-tx --id-only) and looked up on
  api.kaspa.org before the first public send and before every resend; after an own-node timeout or 504 the
  sender waits 5 s first. "Already in mempool" counts as sent.
- Retries: up to 4 attempts, backoff 0, 2, 6, 15 s, rotating through up to 3 resolved public nodes.
- Fail back: automatic; every send checks our node first.
- Log lines in /srv/covex/run/payout-sender.log: FAILOVER, FAILBACK, PUBLIC_SUBMIT, ALREADY_ACCEPTED,
  FAILOVER_NO_NODE, FAILOVER_DRYRUN; SENT carries via. No node URL of ours is read or logged.
- Kill switch (/srv/covex/run/payout-sender.off) also stops the public path.
- Dry run: COVEX_PAYOUT_FAILOVER_DRYRUN=1 picks and logs the public node but sends nothing.
- Tests: failover.test.mjs (10 of 10). Live check failover-live-test.mjs (dry run, nothing broadcast):
  own health, local id, known and unknown id lookups, 3 public nodes resolved, websocket handshake,
  FAILOVER then FAILOVER_DRYRUN then FAILBACK, zero sends.
- Rollback: cp payout-sender.mjs.bak-gb3failover-20261126T111624Z payout-sender.mjs and
  systemctl restart covex-payout-sender (failover.mjs can stay, it is unused then).
- Note: the gate (check_only) and step planning still need covex-backend. If the backend itself is down,
  nothing is planned and nothing is sent, which is the safe side.

## 2026-11-26 (11:09 UTC): encrypted backup of the raffle draw secrets
Owner decision. The draw secrets in /srv/covex/payout-sender/raffle-secrets are backed up only as
ciphertext.
- /usr/local/sbin/covex-raffle-draw-backup.sh encrypts a tar of the directory with gpg to a public key
  (GNUPGHOME /root/.covex-raffle-gpg, public key only, no secret key on this server). Output:
  /srv/covex/backups/raffle-draw-enc/raffle-draw-<stamp>.tar.gpg plus a sha256 of the tar stream, root
  only, kept 60 days; a new file only when the secrets change.
- Runs hourly from covex-state-backup.sh, and the ciphertext directory is inside the hourly state archive.
- The private key lives only on the operator box (/home/box/.secrets/covex-raffle-gpg, mode 700, files
  600). An off-server copy of the ciphertext is on the box in /home/box/covex-raffle-backup; pull.sh
  there fetches new files and checks each decrypts to the server digest, printing only MATCH or MISMATCH.
- Round trip tested 2026-11-26: decrypt on the box matched the server digest; the server cannot decrypt.
- Rollback: restore /usr/local/sbin/covex-state-backup.sh.bak-gb3raffleenc-<stamp>, remove
  /usr/local/sbin/covex-raffle-draw-backup.sh and /root/.covex-raffle-gpg; the ciphertexts can stay.
- Restore: on the box, gpg --decrypt the newest file (GNUPGHOME above) and untar into
  /srv/covex/payout-sender/ as root, mode 700 directory, never printing the files.
