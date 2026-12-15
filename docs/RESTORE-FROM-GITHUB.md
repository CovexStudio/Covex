# Restore covex.studio from GitHub main

This commit is the visitor product: frontend, hosted wallet source, nginx, and
install scripts. If the box is gone, clone this repo and rebuild. Secrets are
not in git (`/etc/covex/backend.env`, wallet keys, TLS). Postgres dumps are
off-site backups, not this tree.

## What this tree rebuilds

- `frontend/` → covex.studio (Vite SPA)
- `wallet/web/` → wallet.covex.studio
- `deploy/nginx-covex-site.conf`, `nginx-covex-wallet.conf`, `nginx-covex-api.conf`
- `deploy/install-frontend.sh`, `deploy/publish-wallet.sh`, `deploy/install-binary.sh`
- `backend/` → API binary (live production was still the d094fee8 binary;
  this tree also carries overlay backend sources)

## Frontend + wallet (the site you see)

Node **20.20.0**. Do not run `npm run build` if you need to skip prebuild
atlas/cold-tool gates; production overlay builds with Vite directly.

```bash
git clone https://github.com/CovexStudio/Covex.git
cd Covex/frontend
nvm use 20.20.0
npm ci
COVEX_COMMIT_SHA=<this-commit-or-live-backend-sha> npx vite build
# wallet
cd ../wallet/web && node build.mjs
# copy wallet/web/dist into frontend/dist/_wallet
# compact frontend/dist/build-info.json to {"commit":"...","protocol_version":1,...}
# restore live sw.js + tools/cold-recovery or rebuild the cold tool
tar -C frontend/dist -czf /tmp/covex-frontend.tar.gz .
sudo bash deploy/install-frontend.sh /tmp/covex-frontend.tar.gz <sha256> <commit>
```

`deploy/publish-wallet.sh` must sit next to `install-frontend.sh`.
Site and wallet `build-info.json` must share `commit` and `protocol_version` 1.
Wallet `shell_hash` is 12 hex.

## Nginx

Install the three files under `deploy/nginx-covex-*.conf` into
`/etc/nginx/sites-enabled/` as `covex-site.conf`, `covex-wallet.conf`,
`covex-api.conf`. Reload nginx. TLS stays in Let’s Encrypt on the box.

## Backend

```bash
sudo bash deploy/install-binary.sh <backend.tar> <sha256> <commit>
```

Environment is `/etc/covex/backend.env` (not in git). Kaspad and Postgres are
box services. Do not invent a second network.

## Proof

`GET https://covex.studio/build-info.json` and `/api/health` with a browser
User-Agent. Protocol version 1. The chess hall is `/chess`. Explore, Studio,
and Wallet must open from the same origin rules as before.
