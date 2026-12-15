# Live box snapshot (29 Oct 2026)

Taken from `MainCovexBackend` after the origin IPv4 moved to `2.31.64.195`.

These unit files are `systemctl cat` output (drop-ins inlined). `EnvironmentFile=` paths are redacted. They are the exact production process list:

- `covex-backend.service`
- `covex-kaspad.service`
- `covex-chess-table.service`
- `covex-console.service` (loopback + SSH tunnel only)
- `covex-pro.service` (Wallet PRO licenses; optional)
- `nginx.service` (vendor unit)

Matching nginx site files are the copies in `deploy/nginx-covex-*.conf` (refreshed from the box the same day).

Overlay that was serving:

- `/var/www/covex-releases/d094fee8a692-20261023T160451Z`
- Vite entry `assets/index-DYYFEmT9.js`
- `build-info.json` commit `d094fee8a69245633575d2eba3273053e85e21f0`
- `release.json` `frontend_git` `bd3f1e89731deb22117b014ea34cd6a5dee9f88c`
- `sw.js` sha256 prefix `6a17f2cb119479a7`
- wallet `shell_hash` `5a20e82298c5`

Host git at `/srv/covex/app` was `2808351` (`Put live signed price and attestor time on open Studio events.`), an ancestor of GitHub `main`.
