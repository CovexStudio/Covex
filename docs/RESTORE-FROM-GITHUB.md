# Rebuild covex.studio from GitHub

This tree is the public source of the site, the hosted wallet, the nginx samples and the install scripts. Secrets are not in git: the backend environment file, wallet keys and TLS stay on the host. Postgres dumps are off-site backups, not part of this tree.

```mermaid
flowchart LR
  G["git clone Covex"] --> F["frontend/<br/>npm ci, npm run build"]
  G --> WW["npm run build:webwallet<br/>wallet/web/dist/"]
  G --> BE["backend/<br/>cargo build --release"]
  F --> IF["deploy/install-frontend.sh"]
  WW --> PW["deploy/publish-wallet.sh"]
  BE --> IB["deploy/install-binary.sh"]
  IF --> S["covex.studio"]
  PW --> W["wallet.covex.studio"]
  IB --> A["api.covex.studio"]
```

## Before you start

- The running site is built from the operator tree on the host, not from GitHub alone. Do not publish a GitHub-only build over the running site.
- `backend/` is the source of the running API, all 184 routes. A binary built from GitHub is not the same file as the running binary, because the published comments and the build path differ. Install one only as a planned backend release with a rollback copy.
- The wallet has its own origin. `covex.studio/_wallet` answers 404 on purpose (`deploy/nginx-covex-site.conf`), so a vault is never created on the site origin.

## Frontend and wallet

```bash
git clone https://github.com/CovexStudio/Covex.git
cd Covex/frontend
npm ci
npm run build
npm run build:webwallet
```

The site is `frontend/dist/`. The hosted wallet is `wallet/web/dist/`. `npm run build` also writes the cold recovery file into `frontend/public/tools/cold-recovery/`. Compare its sha256 with `SHA256SUMS` in [covex-recovery](https://github.com/CovexStudio/covex-recovery) before you serve it.

`deploy/install-frontend.sh` installs a built bundle on the host and checks that the origin serves it with its security headers. `deploy/publish-wallet.sh` puts the built wallet where the wallet host serves from and must sit next to `install-frontend.sh`. Read the header of each script for its arguments.

## Nginx

`deploy/nginx-covex-site.conf`, `nginx-covex-wallet.conf` and `nginx-covex-api.conf` are the three server blocks. TLS stays on the host.

## Backend

```bash
cd backend
cargo build --release --locked
sudo bash ../deploy/install-binary.sh <binary> <sha256> <commit>
```

The environment file is not in git. Kaspad and Postgres are host services. The service refuses any network other than mainnet.

## Check

`GET /api/health` with a browser User-Agent answers `status ok` and `network mainnet`. Open Explore, Build, Studio and the wallet and check that the site and the wallet are still two origins.
