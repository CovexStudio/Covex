# Host Covex on a new machine (Azure or anywhere)

This is the runbook for standing up **the live covex.studio stack** from GitHub `main` after the original Hetzner box is gone. It is host-agnostic. Azure is one VM provider.

The visitor SPA on `main` is the overlay that was live on 23 Oct 2026 (`index-DYYFEmT9.js`). The backend pin in that overlay’s `build-info.json` is `d094fee8a69245633575d2eba3273053e85e21f0`. Box git `main` at recovery time was `2808351` (already an ancestor of GitHub `main`).

Do not copy secrets out of `/etc/covex`. Recreate them.

## 1. What you must run

| Process | Role | Source in this repo |
|---|---|---|
| `kaspad` 2.1.0 | Mainnet node, `--utxoindex`, Borsh wRPC `127.0.0.1:17110` | Install from Kaspa releases; unit: `deploy/live-box/covex-kaspad.service` |
| PostgreSQL 18 | `covex_app` (required), plus `covex_history` / `covex_wallets` if you restore backups | Schema: `backend/schema/covex_app.schema.sql`; roles: `deploy/pg-roles.sql` |
| `covex-backend` | Indexer + HTTP API on `127.0.0.1:3006` | `backend/` (`cargo build --release --locked`) |
| nginx | TLS, `/` static, `/api` strip-prefix proxy, `/_wallet` | `deploy/nginx-covex-site.conf`, `nginx-covex-api.conf`, `nginx-covex-wallet.conf` |
| Node 20+ | Hosted wallet build; PRO license server optional | `wallet/` |
| `silverc` | `/api/compile` | `/usr/local/bin/silverc` (Kaspa SilverScript). Live sha256 `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f` |
| `scripts/chess-table-store.py` | `/chess` lobby documents | Installed as `/srv/covex/app/scripts/chess-table-store.py`. Unit: `deploy/live-box/covex-chess-table.service` |

Optional: `covex-pro` (Wallet PRO licenses), console (SSH-tunnel only), backups, kaspad watchdog. Units live under `deploy/server/` and `deploy/live-box/`.

## 2. Azure VM size (one week to IBD)

Match the live box (Hetzner CX43): **8 vCPU, 16 GB RAM, 256 GB+ SSD**.

kaspad with `--utxoindex` needs disk and days of IBD. Budget:

- 16 GB RAM: kaspad MemoryMax about 8 to 10 GB, backend 4 GB, Postgres the rest
- 256 GB disk minimum; 500 GB if you keep archival history
- Public IPv4 (and IPv6 if you want it)
- NSG: 22 from your IP, 80/443 from the internet or from Cloudflare only

Ubuntu 24.04 or 26.04. Install: `nginx`, `postgresql-18`, `build-essential`, `pkg-config`, `libssl-dev`, `clang`, `protobuf-compiler`, Node 20 via nvm, Rust stable.

## 3. Build from this tree

```bash
git clone https://github.com/CovexStudio/covex.git
cd covex
git checkout main   # visitor SPA + backend source

# Backend
cd backend && cargo build --release --locked
install -m 0755 target/release/covex-backend /srv/covex/bin/covex-backend
install -m 0755 ../deploy/covex-backend-launch.sh /srv/covex/bin/covex-backend-launch.sh

# Frontend (visitor site)
cd ../frontend
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 20
# Stamp the same backend identity the live overlay used:
COVEX_COMMIT_SHA=d094fee8a69245633575d2eba3273053e85e21f0 npm run build
# generate-release.mjs overwrites frontend_git; restore the pin:
python3 - << 'PY'
import json
from pathlib import Path
pin="bd3f1e89731deb22117b014ea34cd6a5dee9f88c"
for p in [Path("public/release.json"), Path("dist/release.json")]:
    if p.exists():
        d=json.loads(p.read_text()); d["frontend_git"]=pin; p.write_text(json.dumps(d, indent=2)+"\n")
PY
rsync -a --delete dist/ /var/www/covex/

# Hosted wallet (PWA at /_wallet)
cd ../wallet/web
# follow wallet/web README; install to /opt/covex-wallet/web/dist
# nginx covex-wallet.conf points there
```

Live overlay install **excludes** `sw.js`, `_wallet`, `tools`, `event-photos`, and the kaspa wasm blob so those hashes stay stable. Copy them from a previous `/var/www/covex` backup, or rebuild wallet/tools and accept new hashes.

## 4. Database

Empty host (recrawl from kaspad, slow but honest):

```bash
sudo -u postgres psql -f deploy/pg-roles.sql
sudo -u postgres psql -d covex_app -f backend/schema/covex_app.schema.sql
```

Restore (keeps Explore, Studio pages, paid status): copy the box backups in `/srv/covex/backups` **off the machine before it is deleted**. Those files are not in git. Restore with `deploy/server/covex-backup.sh` / Postgres `pg_restore`. Live `covex_app` was about 2.4 GB on 29 Oct 2026.

Passwords: systemd-creds on the live box (`LoadCredentialEncrypted=covex-db-web`). On Azure, `systemd-creds encrypt` a new password or a `.env` with `DATABASE_URL` mode 0600. Never commit it.

## 5. kaspad

```text
kaspad --utxoindex --yes \
  --appdir=/srv/kaspa-data/kaspad-mainnet \
  --rpclisten=127.0.0.1:16110 \
  --rpclisten-borsh=127.0.0.1:17110 \
  --nologfiles --ram-scale=0.6
```

Wait until the node is at tip before expecting Explore balances. First IBD is the long pole (often several days).

## 6. nginx

Install the three site files from `deploy/`:

- `nginx-covex-api.conf`: `api.covex.studio` to `127.0.0.1:3006/` (trailing slash strips `/api`)
- `nginx-covex-site.conf`: `covex.studio` static, plus same-origin `/api/`
- `nginx-covex-wallet.conf`: `wallet.covex.studio` and `/_wallet`

`api` must sort before `site` in `sites-enabled` so it remains the unmatched-Host default. Point `ssl_certificate` at Let’s Encrypt or Azure-managed certs. `deploy/cloudflare-realip.conf` restores visitor IPs when Cloudflare proxies.

`/api/` `proxy_pass` **must** keep the trailing slash.

## 7. Environment (names only)

Copy `.env.example`. Live `EnvironmentFile` keys on 29 Oct 2026:

`BIND_ADDR`, `KASPA_NETWORK`, `RUST_LOG`, `KASPA_WRPC_URL`, `COVEX_BALANCE_REFRESH`, `COVEX_EXTERNAL_CROSSCHECK`, `COVEX_BACKFILL_ENABLED`, `KASPA_ZK_PRECOMPILE_ENABLED`, `SILVERC_PATH`, `COVEX_MARKET_FEE_XONLY`, `ATTESTOR_DISPLAY_NAME`, `ATTESTOR_PUBLIC_URL`, `ATTESTOR_OPERATOR_RELATIONSHIP`

Plus systemd drop-ins (see `deploy/live-box/covex-backend.service`):

- `KASPA_NETWORK=mainnet`
- `KASPA_WRPC_URL_MAINNET=ws://127.0.0.1:17110`
- `COVEX_MAINNET_COVENANTS_ENABLED=true`
- `COVEX_KIP10_BOUND_ENABLED=1`
- `COVENANT_TREASURY_ADDRESS=` (must match the storefront; live uses the KIP-22 P2SH in `frontend/src/config/mainnet-treasury.address`)
- `COVEX_COMPILE_CONCURRENCY=4`

Closed money paths stay closed unless you deliberately turn them on. Draw settlement, the zero-knowledge precompile, and market settlement stay off for a faithful copy.

### Optional event evidence

A fresh installation does not need an oracle account or provider endpoint. Leave `ATTESTOR_BASE_URL` unset for a standalone deployment. Existing markets may rely on a particular provider for the reveal of a committed secret. Preserve their original endpoint, network, authorization and operator disclosures. Check outstanding claims before any change. Never point an existing market at a different provider to make a status check pass.

The sample service sets `COVEX_PRICE_ARCHIVE_URL=off`. This stops requests to the signed price archive even from older clients. To use an independently maintained local archive, set an explicit HTTP loopback origin in a private drop-in. A remote archive needs HTTPS. Credentials, URL parameters, fragments and redirects are refused. Existing installations without this setting retain the legacy archive setting or local loopback default. A historical route name or a valid JSON response does not authenticate a price. The original covenant key, signed message and observation window determine which evidence the script accepts.

## 8. DNS / Cloudflare

A records (proxied) for `covex.studio`, `www.covex.studio`, `api.covex.studio` → the new public IPv4. `wallet.covex.studio` CNAME to the apex. After an origin IP change, update those A records the same day.

## 9. Proof it matches production

```bash
curl -sS https://YOUR_ORIGIN/api/health
curl -sS https://YOUR_ORIGIN/build-info.json
curl -sS https://YOUR_ORIGIN/release.json
```

Expect `git_commit_full` `d094fee8…` if you stamped the frontend build that way, `frontend_git` `bd3f1e89731deb22117b014ea34cd6a5dee9f88c`, and Explore cards once the indexer has recorded coins.

## 10. What git does not hold

| Missing from git | How to replace |
|---|---|
| Postgres data (2.4 GB) | Off-box backup, or recrawl |
| kaspad datadir | IBD |
| `/etc/covex/backend.env` values, telegram tokens, DB passwords | Recreate |
| Let’s Encrypt private keys | `certbot` on the new host |
| Live `sw.js` hash `6a17f2cb…` and wallet `shell_hash` `5a20e82298c5` | Restore from a `/var/www/covex` tarball, or rebuild and accept new hashes |
| `/usr/local/bin/silverc` and `kaspad` binaries | Reinstall; pin sha256 above for silverc |

Take a tarball of `/var/www/covex`, `/srv/covex/bin`, `/etc/nginx/sites-enabled`, `/etc/systemd/system/covex*.service*` **and** `/srv/covex/backups` off the live box while it is still up.
