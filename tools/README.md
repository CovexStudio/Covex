# Tools

Two small programs. The cold-recovery builder is not here. It lives at `frontend/tools/cold-recovery/`, because it inlines the frontend signing library.

`design-scan.mjs` reads `frontend/src` and fails on a low-contrast text utility or on motion that overshoots. A finding is a text match, so a green run means zero matches. `design-scan.selftest.sh` proves the scan can fail.

`recover-covenant.mjs` rebuilds a redeem script from a deploy payload you already have, or from a transaction you fetch at a Kaspa API you name. It does not talk to Covex. The payload starts `aa 20`, then the 32-byte blake2b of the redeem script, then the redeem script. The tool hashes the script and checks it against those 32 bytes. A mismatch stops. The script is not a secret. Spending still needs the key or the preimage the script demands, and a node you choose.
