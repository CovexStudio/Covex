# Deploy

How a host is stood up, and the nginx samples for the four vhosts.

| File | Role |
|---|---|
| [HOSTING.md](HOSTING.md) | Move onto a host. |
| `nginx-covex-site.conf` | covex.studio. |
| `nginx-covex-api.conf` | api.covex.studio. |
| `nginx-covex-wallet.conf` | wallet.covex.studio. `/api/` goes to the license service on `127.0.0.1:8790`, except `/api/address/` and `/api/addresses/`, which go to the public Kaspa API. |
| `nginx-covex-staging.conf` | The staging vhost. |
| `install-binary.sh`, `install-frontend.sh`, `ship-backend.sh`, `ship-frontend.sh` | Install and ship. Each installer has a self-test beside it. |
| `security-headers.mjs` | The header set the vhosts are checked against. |
| `live-box/` | The vhost files as they were copied off a running host. |

Secrets are not in this tree. Database passwords, TLS keys, and the production env file stay on the machine that runs Covex.
