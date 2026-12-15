# Serving covex.studio from our own box

> **STATUS 2026-08-10: the pipeline this document narrates is GONE.** Hosted CI was retired by
> owner decision: `deploy.yml`, `deploy-backend.yml` and `ops-watch.yml` were deleted that day,
> and the last workflow file, `ci.yml`, on 2026-09-06, so no workflow file remains and nothing on
> GitHub builds, grades or publishes anything. The ship path is now the box building
> `gate-pass`-tagged source on its own timer ([server/AUTODEPLOY.md](server/AUTODEPLOY.md)).
> Sections below that describe autodeploy/CI behaviour are HISTORY, kept for the reasoning;
> do not follow them as instructions.


Covex belongs on a machine we control. The third-party static host is for development and preview
deployments only.

This document is the runbook for that move. **It is deliberately host-agnostic.** It was first
written for one specific server, and every fact that turned out to be about *that* server rather
than about *serving the site* has been pulled out into a variable. Anything you must supply for a
given machine is named in [§2, The target host contract](#2-the-target-host-contract), and the
values in use at the time of writing are given as examples, clearly marked as examples.

**Status (updated 2026-08-10): the move is DONE, and this document is the record of it.** The
site and the API are both served from the box behind Cloudflare. Since the same date, hosted CI
is retired by owner decision: the deploy workflows this document cites (`deploy.yml`,
`deploy-backend.yml`, `ops-watch.yml`) were deleted, and the ship path is the box building from
`gate-pass`-tagged source on its own timer ([server/AUTODEPLOY.md](server/AUTODEPLOY.md)), with
the freshness and public-surface watchdogs on the box in
[server/covex-selfcheck.sh](server/covex-selfcheck.sh). References to those workflows below
describe the world as it was during the move and are left as written; read them as history, not
procedure.

## Contents

1. [What is running where, right now](#1-what-is-running-where-right-now)
2. [The target host contract](#2-the-target-host-contract)
3. [What was built](#3-what-was-built)
4. [The proof, without touching DNS](#4-the-proof-without-touching-dns)
5. [Header by header against the current production origin](#5-header-by-header-against-the-current-production-origin)
6. [Deliberate differences, each one named](#6-deliberate-differences-each-one-named)
7. [The cutover runbook](#7-the-cutover-runbook)
8. [Moving to a new host: the checklist](#8-moving-to-a-new-host-the-checklist)
9. [Rolling back](#9-rolling-back)
10. [Why CI does not hold a key to this box](#10-why-ci-does-not-hold-a-key-to-this-box)
11. [Day to day: shipping a frontend change after cutover](#11-day-to-day-shipping-a-frontend-change-after-cutover)

---

## 1. What is running where, right now

Read `$BOX_IP` throughout as "the public address of the origin box". See §2.

| | serves | how it is deployed |
|---|---|---|
| `covex.studio` | static host (A record `76.76.21.21`, **not** Cloudflare-proxied), DNS on Cloudflare | `.github/workflows/deploy.yml`, job `publish-static-host`, on every green `main` |
| `www.covex.studio` | static host (CNAME to the platform's DNS name, not proxied); it 308-redirects to the apex | as above |
| `api.covex.studio` | the box, `$BOX_IP`, **Cloudflare-proxied**, nginx `covex-api.conf` to `127.0.0.1:3006` | `deploy/ship-backend.sh` by hand, with a staleness alarm |
| `covex.studio` **on the box** | nginx `covex-site.conf`, root `/var/www/covex`, installed and serving | `deploy/ship-frontend.sh` by hand, reachable only with a `Host` header until DNS moves |

`covex-api.conf` was **not modified**. Two of its properties are load-bearing and were preserved by
not touching it:

* the trailing slash on `proxy_pass http://127.0.0.1:3006/;` strips the `/api` prefix the backend
  does not register. Removing it 404s every call;
* it is the first `listen 443 ssl` block nginx loads, because `sites-enabled` is read in name order
  and `covex-api.conf` sorts before `covex-site.conf`. That makes it the **default server** for an
  unmatched `Host`, which is what it is today. `covex-site.conf` therefore never declares
  `default_server`. Verified after installation: a request for an unknown host still lands on the
  API edge.

**If you rename either file on a new host, you can silently change which one is the default
server.** The ordering is a property of the filenames, not of anything written inside them.

## 2. The target host contract

This is the whole list of what a machine must provide to serve this site. Nothing here is specific
to a hosting company, a region, or an image. Values marked *(example)* are what was in use when this
was written and are expected to change.

| what | why it is needed | example value |
|---|---|---|
| `$BOX_IP` - a stable public IPv4 | the DNS A record points here | `167.233.196.66` *(example: the original box)* |
| Linux with systemd | the backend, node and database run as units | Ubuntu 26.04 *(example)* |
| nginx, **1.25.1 or newer** | serves the SPA, terminates TLS, proxies `/api`. The version floor is real: `nginx-covex-site.conf` uses the standalone `http2 on;` directive, which did not exist before 1.25.1. See the blocker below. | 1.28.3 *(example: the original box)* |
| the Rust backend listening on **`127.0.0.1:3006`** | `location /api/` proxies to it; the port is written into the config | fixed |
| `/var/www/covex` | symlink to the live release; the SPA document root | fixed |
| `/var/www/covex-releases/` | where releases are unpacked; 5 are kept | fixed |
| `/var/www/html` | ACME webroot for an HTTP-01 fallback | fixed |
| `/etc/nginx/tls/covex.studio/{fullchain,privkey}.pem` | **symlinks**, repointed at cutover; see §4 | fixed |
| `/etc/nginx/conf.d/cloudflare-realip.conf` | restores the real client IP behind the proxy | must exist before `nginx -t` passes |
| certbot + the `dns-cloudflare` plugin | issues the certificate over DNS-01 | `certbot`, `python3-certbot-dns-cloudflare` |
| a Cloudflare API token with **DNS:Edit** on the zone | DNS-01 issuance and renewal | read by name, never committed |
| firewall admitting **80/443 from Cloudflare ranges only** | see the warning below | ufw *(example)* |
| SSH for a deploy user with passwordless sudo | `ship-frontend.sh` runs the installer as root | `COVEX_HOST`, `COVEX_SSH_KEY` |

> ### The firewall and the orange cloud are one decision, not two
>
> The box admits ports 80 and 443 **only from Cloudflare's published ranges**. That is a deliberate
> and good posture: the origin cannot be reached directly from the open internet, so it cannot be
> scanned, flooded, or found by IP.
>
> It also means **the DNS record must be Cloudflare-proxied (orange cloud)**. A DNS-only (grey
> cloud) record pointing at `$BOX_IP` would send visitors straight at a firewall that drops them.
> The site would be down and the cause would not be visible in nginx logs, because the packets never
> arrive.
>
> `api.covex.studio` is already proxied for exactly this reason. **The apex `covex.studio` record is
> currently `proxied=false`, because it points at the static host, which does not want a proxy in
> front of it. Turning the orange cloud on is part of the cutover, not an afterthought.**
>
> Two consequences follow and are easy to trip over:
>
> * **The zone must be on SSL/TLS mode Full (strict).** Cloudflare then requires a valid,
>   name-matching certificate at the origin. A self-signed or mismatched cert produces a **526** and
>   the site is down. Confirm the mode *before* flipping the record; it was `strict` when this was
>   written, because `api.covex.studio` already depends on it.
> * **Do not use Flexible mode.** The nginx config force-redirects HTTP to HTTPS. With Flexible,
>   Cloudflare talks to the origin over plain HTTP, gets the redirect, and loops forever.
> * Once proxied, an outside `curl` is talking to Cloudflare's edge, not to nginx. When something
>   looks wrong, check the origin separately over loopback (§4) so you can tell "nginx is wrong"
>   apart from "Cloudflare is caching or erroring".

> ### KNOWN BLOCKER: the bundle job is red on `main`, so no bundle is published
>
> **Status 2026-08-08: `deploy/ship-frontend.sh` cannot ship anything, because CI has never
> published a bundle.**
>
> `.github/workflows/deploy.yml` job **"build the bundle and prove it installs"** fails at its
> `nginx -t` step:
>
> ```
> [emerg] unknown directive "http2" in /etc/nginx/sites-enabled/covex-site.conf:66
> nginx: configuration file /etc/nginx/nginx.conf test failed
> ```
>
> The cause is a version split, not a config error:
>
> * the production box runs **nginx 1.28.3**, where `http2 on;` is correct - `nginx -t` passes there
>   and the site serves normally;
> * the GitHub Actions runner installs the **Ubuntu 24.04 distro nginx, 1.24**, where the standalone
>   `http2` directive does not exist yet. It arrived in **1.25.1**.
>
> Every earlier `deploy` run was `skipped`, so `48d8bfc` is the first commit on which this job has
> ever actually executed - and it failed on the first try. The gate did its job; it caught a genuine
> portability defect. But the consequence is that no `covex-frontend-<sha>` artifact exists for any
> commit, and `ship-frontend.sh` exits with "CI published no frontend bundle".
>
> **Three ways out, none of them applied here** - this is an owner decision, not a silent fix:
>
> 1. **Make CI match production.** Install nginx ≥ 1.25 on the runner instead of the distro build.
>    Most faithful: the gate then proves the config against the version production actually runs.
>    Costs a third-party apt repo in CI.
> 2. **Use the portable spelling.** Replace `http2 on;` with `listen 443 ssl http2;`. Verified on the
>    box: nginx 1.28.3 accepts it and warns `the "listen ... http2" directive is deprecated`, and
>    1.24 accepts it silently. Works everywhere today, but leaves a deprecated directive in
>    production and will break again when nginx removes it.
> 3. **Drop origin HTTP/2 entirely.** Behind Cloudflare the edge-to-origin hop is HTTP/1.1 unless
>    origin h2 is explicitly enabled, so this costs close to nothing in practice and removes the
>    version floor from §2 completely.
>
> Whichever is chosen, it must land on `main` before a bundle can be published, because the artifact
> is only built by a push to the default branch.

## 3. What was built

| file | what it is |
|---|---|
| `deploy/nginx-covex-site.conf` | the site: `covex.studio` and `www.covex.studio`, SPA from `/var/www/covex`, same-origin `/api/` on **both** hostnames (never a redirect - see step 3), the `/embed/` CSP carve-out, an ACME location. Installed on every deploy from the commit being deployed: `deploy/ship-frontend.sh` scp's it to `/tmp/covex-nginx-site.conf` on the manual path, and `covex-autodeploy.sh` passes `COVEX_SITE_CONF` pointing at its verified checkout. Until 2026-08-14 the autodeploy did neither, so an edge-config change reviewed and merged here reached the box only if someone ran the manual script. |
| `deploy/install-frontend.sh` | runs **on the box** as root: verifies, unpacks to a new release directory, swaps a symlink atomically, reloads nginx, then proves over HTTP that the origin serves the expected commit with every header, and rolls back if it does not |
| `deploy/ship-frontend.sh` | runs on the operator's machine: fetches the bundle CI published for a commit, verifies the checksum, copies bundle, installer and config to the box, runs the installer, checks the public origin |
| `.github/workflows/deploy.yml` | builds and checksums the bundle for every green `main`, proves it installs using the real installer and the real nginx config, publishes it, and keeps one tracked issue open while a deploy is pending |

Releases live at `/var/www/covex-releases/<short-sha>-<timestamp>/` and `/var/www/covex` is a
symlink to the current one. The last verdict is at `/var/www/covex-releases/last-deploy.txt`.

**Nothing in these three files names a hosting provider.** They are ordinary nginx and POSIX shell
and they run unchanged on any host meeting §2.

## 4. The proof, without touching DNS

`covex.studio` does not resolve to the box, so the configuration is proven with a `Host` header
instead of with real traffic.

**The obvious command does not work, and the reason matters.** Because the firewall admits only
Cloudflare (§2), a probe from anywhere else is dropped:

```
$ curl -sk -H "Host: covex.studio" https://$BOX_IP/ --resolve covex.studio:443:$BOX_IP
curl exit=28   (timed out)
```

That is the firewall working as designed and it is not something to switch off for a test. The same
request is therefore made **from the box, over loopback**, which exercises the identical TLS
listener, `server_name` selection and location matching:

```bash
curl -sk -D - -o /dev/null --resolve covex.studio:443:127.0.0.1 https://covex.studio/
```

`-k` is needed only while the certificate is still the self-signed placeholder. **Once a real
certificate is installed, drop `-k`** - and check `%{ssl_verify_result}` is `0`, which is what
proves the chain actually validates rather than merely being present:

```bash
curl -sS -o /dev/null -w 'status=%{http_code} tls_verify=%{ssl_verify_result}\n' \
  --resolve covex.studio:443:127.0.0.1 https://covex.studio/
```

### Why the certificate paths are symlinks

`nginx-covex-site.conf` names `/etc/nginx/tls/covex.studio/fullchain.pem`, never the
`/etc/letsencrypt/live/...` path directly. That indirection is deliberate: naming the letsencrypt
path would make `nginx -t` fail until the certificate exists, which would leave the whole config
unprovable before the DNS change and force the riskiest step to be taken blind. The symlinks start
out pointing at a self-signed pair and are repointed with one `ln -sfn` each once the real
certificate is issued.

`deploy/install-frontend.sh` runs these assertions itself on every deploy and refuses to leave a
release serving if any of them fails.

## 5. Header by header against the current production origin

Read off both origins on 2026-08-08. The four security headers are byte identical on every path.

### `/` (and `/index.html`, `/explorer`, `/sw.js`, `/robots.txt`, `/tools/cold-recovery/`)

| header | static host | the box | |
|---|---|---|---|
| `strict-transport-security` | `max-age=63072000; includeSubDomains` | `max-age=63072000; includeSubDomains` | same |
| `x-content-type-options` | `nosniff` | `nosniff` | same |
| `referrer-policy` | `no-referrer` | `no-referrer` | same |
| `content-security-policy` | `object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'` | identical | same |
| `cache-control` | `public, max-age=0, must-revalidate` | `public, max-age=0, must-revalidate` | same |
| `access-control-allow-origin` | `*` | absent | **difference, see 6.1** |
| `content-disposition` | `inline` | absent | difference, cosmetic |
| `server` | the platform's name | `nginx` | difference, cosmetic |

### `/embed/covenant/:id` (the carve-out)

| header | static host | the box | |
|---|---|---|---|
| `content-security-policy` | `... frame-ancestors *; form-action 'self'` | `... frame-ancestors *; form-action 'self'` | same |
| the other three | present | present | same |

### `/assets/<hashed>.js`

| header | static host | the box | |
|---|---|---|---|
| all four security headers | present, identical | present, identical | same |
| `cache-control` | `public, max-age=0, must-revalidate` | `public, max-age=31536000, immutable` | **difference, see 6.2** |
| a **missing** asset | `HTTP 200` serving `index.html` as `text/html` | `HTTP 404` | **difference, see 6.3** |

### `/build-info.json`

| | static host | the box |
|---|---|---|
| `commit` | `"unknown"` | the real commit sha |
| `cache-control` | `public, max-age=0, must-revalidate` | `no-store` |

**No security header is lost in the move.** Every difference is listed below with a reason.

## 6. Deliberate differences, each one named

**6.1 `Access-Control-Allow-Origin: *` is not reproduced.** The static host adds it to every static
response by default. It is a loosening, not a security header, and the box does not send it. Nothing
in the app needs it: the widget is framed rather than fetched, the fonts are same-origin, and
the backend sets its own CORS. If some third party is cross-origin `fetch`ing
`/build-info.json` or `/llms.txt` today, that call starts failing at cutover. This is the only
difference with any chance of being observed by an outside consumer.

**6.2 Hashed assets get a long immutable cache.** Content-addressed filenames cannot go stale, and
`must-revalidate` on every chunk costs a round trip per chunk per page load. Only `/assets/` is
affected. The app shell, `sw.js`, `robots.txt` and `sitemap.xml` keep `must-revalidate`, which matters most for the service worker: caching that hard would pin clients to
an old bundle by their own browser.

**6.3 A missing hashed asset now 404s instead of returning HTML with a 200.** On the static host the
catch-all rewrite applies to `/assets/` too, so a client asking for a chunk that no longer exists is
handed `index.html` under a `200`, which the browser then tries to parse as JavaScript. That is the
`Unexpected token '<'` class of bug and it hides the real cause. `location ^~ /assets/` uses
`try_files $uri =404`, so a missing chunk fails honestly.

**6.4 WebSockets work same-origin now.** `frontend/src/lib/apiBase.js` documents that the static
host's rewrite cannot proxy a WebSocket upgrade, and works around it by pointing the socket at the
absolute API origin whenever `VITE_API_BASE` is set, which is what production does. nginx has no
such limitation and `location /api/ws` proxies the upgrade. **Nothing was changed in the frontend to
depend on this.** After cutover the app could drop `VITE_API_BASE` entirely and become genuinely
single-origin; that is a separate change with its own review, not a condition of this one.

**6.5 `preload` is absent from HSTS on the apex, as it is today.** `api.covex.studio` advertises
`preload` and the apex does not. This move reproduces the apex exactly rather than quietly changing
it. Worth knowing: HSTS preloading is registered for the whole registrable domain and is submitted
from the apex, so the `preload` token on a subdomain alone does nothing. Changing it is a decision
about the preload list, not about this migration.

## 7. The cutover runbook

Steps 1 to 3 are safe to do at any time and change nothing that the public can see. The site moves
at step 4.

**Prerequisite:** a Cloudflare API token for the Covex zone with `Zone.DNS:Edit`. It is needed for
step 3 and step 4. Read it by name from the environment; it must never land in a committed file or
a log.

---

**1. Put the current `main` on the box and watch it prove itself.**

```bash
bash deploy/ship-frontend.sh --check-only   # refuses nothing that should serve; switches nothing
bash deploy/ship-frontend.sh                # installs, asserts over HTTP, rolls back on any failure
```

The final external check will say the public origin is still on the old commit. Before cutover that
is correct and expected.

**2. Obtain the real certificate, before moving any traffic.** Use the DNS-01 challenge. It needs no
DNS change, no firewall change and no inbound reachability, which means the certificate exists
*before* the name points anywhere near the box and the riskiest step is never taken blind.

DNS-01 is also what makes this portable: it does not care which machine the record points at, so the
certificate can be issued on a new host while the old one is still serving.

```bash
# on the box
sudo apt-get install -y python3-certbot-dns-cloudflare
sudo install -d -m 700 /root/.secrets
# write the token WITHOUT it appearing in argv or shell history - pipe it in over ssh stdin:
#   printf 'dns_cloudflare_api_token = %s\n' "$TOKEN" | ssh "$COVEX_HOST" \
#     'sudo tee /root/.secrets/cloudflare.ini >/dev/null && sudo chmod 600 /root/.secrets/cloudflare.ini'

sudo certbot certonly \
  --dns-cloudflare --dns-cloudflare-credentials /root/.secrets/cloudflare.ini \
  --dns-cloudflare-propagation-seconds 30 \
  --cert-name covex.studio -d covex.studio -d www.covex.studio \
  --key-type ecdsa --agree-tos --non-interactive
```

> **Rate limit, worth respecting.** Let's Encrypt allows 5 identical certificates (same exact set of
> names) per week. Do not burn an issuance on a machine you are about to leave. If the destination
> host is not settled, stop here and issue the certificate on the final host at cutover.

> **Installing packages can restart services.** On Ubuntu 24.04 and later, `needrestart` restarts
> affected services automatically by default. On a box also running the node, the database and the
> payment verifier that is not acceptable collateral. Simulate first (`apt-get install -s`) and
> confirm the line reads `0 upgraded` - new packages alone restart nothing - and pass
> `NEEDRESTART_MODE=l` to keep it in list-only mode regardless. Record service `MainPID`s before and
> after and confirm they are unchanged.

Then repoint the two symlinks the site config names, and reload:

```bash
sudo ln -sfn /etc/letsencrypt/live/covex.studio/fullchain.pem /etc/nginx/tls/covex.studio/fullchain.pem
sudo ln -sfn /etc/letsencrypt/live/covex.studio/privkey.pem   /etc/nginx/tls/covex.studio/privkey.pem
sudo nginx -t && sudo nginx -s reload
```

Confirm it is the real certificate and not the placeholder, **without** `-k`, and confirm the chain
validates:

```bash
curl -sS -o /dev/null -w 'status=%{http_code} tls_verify=%{ssl_verify_result}\n' \
  --resolve covex.studio:443:127.0.0.1 https://covex.studio/
```

Add a renewal hook so a future renewal actually reaches nginx, and **prove it**:

```bash
printf '%s\n' '#!/bin/sh' 'nginx -s reload' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
sudo certbot renew --dry-run --cert-name covex.studio
```

> **If DNS-01 is not possible**, the HTTP-01 fallback is worse and should be treated as a last
> resort. The firewall admits 80 and 443 only from Cloudflare ranges, so a direct challenge from
> Let's Encrypt is dropped; making it work means setting the record to DNS-only (grey cloud) and
> opening port 80 to the whole internet on the money box for the duration, then closing it again
> and re-proxying. That is a real exposure window on the machine that runs the node, the database
> and the payment verifier, taken to save a token. Get the token.

**3. Point `www` at the box.** `www.covex.studio` exists today as a CNAME to the static host's DNS
name, **not proxied**, and it 308-redirects to the apex. Change it to a CNAME to `covex.studio`,
**proxied** (orange cloud). The `www` block in the nginx config is ready for it: it **proxies
`/api/` and `/api/ws` to the backend exactly as the apex does**, and redirects only documents,
with `308` to `https://covex.studio$request_uri`.

> **Why `www` is not a plain redirect.** It was one - a server-level `return 301` - from the
> cutover until 2026-08-14, and it broke **every POST endpoint** for anyone who arrived on `www`,
> the money path included. A client may reissue a redirected POST as a bodiless GET on a 301, and
> every client does, so the backend received an empty body and answered `400 Failed to parse the
> request body as JSON: EOF while parsing a value at line 1 column 0`. It was invisible because
> `frontend/src/lib/apiBase.js` defaults to the same-origin `/api` prefix: the bundle is
> byte-identical on both hostnames and only the `Host` header decides whether it works. GET
> traffic has no body to lose and was fine, which is most of what anyone probes.
> `scripts/check-www-api-no-redirect.sh` (in `ci-local.sh`) now grades the config and
> `deploy/postdeploy-check.sh` POSTs a real body at the running `www` edge.

Do this *after* the apex is proven (step 4), not before: while the apex still resolves to the static
host, pointing `www` at `covex.studio` just sends it back to the static host anyway, and doing it
second keeps `www` working untouched if the apex has to be rolled back.

**4. Move the name.** In Cloudflare, change the apex `A` record for `covex.studio` from
`76.76.21.21` to `$BOX_IP` and **turn the orange cloud on**. This is not a judgement call: the
firewall only admits Cloudflare, so a DNS-only record would make the site unreachable. See the boxed
warning in §2.

Check the zone's SSL mode is **Full (strict)** *before* flipping. Read it, do not assume:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/settings/ssl"     # expect "value":"strict"
```

Note on propagation: the apex is currently **unproxied**, so the public answer changes from
`76.76.21.21` to Cloudflare's anycast addresses and resolvers may hold the old answer for a few
minutes. That is a graceful window, not an outage - stale resolvers simply keep reaching the static
host, which is still serving. Once the record *is* proxied, later origin changes take effect almost
immediately, because the public DNS answer stops changing at all.

Then verify from outside, no `Host` header tricks:

```bash
curl -sI https://covex.studio/            | grep -iE 'strict-transport|x-content-type|referrer-policy|content-security'
curl -sI https://covex.studio/embed/covenant/probe | grep -i 'content-security-policy'   # must say frame-ancestors *
curl -s  https://covex.studio/build-info.json                                            # must name a real commit
curl -s -o /dev/null -w '%{http_code}\n' https://covex.studio/explorer                   # 200, SPA fallback
curl -s -o /dev/null -w '%{http_code}\n' https://covex.studio/assets/nope.js             # 404, not 200
curl -s -o /dev/null -w '%{http_code}\n' https://covex.studio/api/status                 # 200, same-origin API
curl -s -o /dev/null -w '%{http_code}\n' https://api.covex.studio/status                 # 200, still unbroken
```

**5. Retire the automatic deploy to the static host.** Set the repository variable
`COVEX_PRODUCTION_ORIGIN` (Settings, Secrets and variables, Actions, Variables) to the value
`.github/workflows/deploy.yml` tests for. From the next green `main`, `deploy.yml` stops deploying to
the static host and starts raising the tracked issue `[ops] a frontend deploy is pending` until the
box is serving that commit.

> The value that workflow currently compares against is the literal string `hetzner`, which is a
> leftover from the first intended destination. **Read it as "our own box, whichever one that is"**
> - it is a switch, not a hostname, and it selects between "deploy to the static host" and "alarm if
> the box is stale". If you change the literal, change it in all four places in `deploy.yml` at once.

Do this **after** step 4, not before. Doing it first would leave the live site with no deploy path
at all, which is the exact ten-day-stale bug this whole arrangement exists to prevent.

**6. Do not decommission the static host.** Keep the project and its production deployment. It is
the rollback in §9 and it stays useful for preview deployments. The agreed architecture is: **our
box is production, the static host is development.**

**7. Point the production smoke suite at the new origin and confirm it is green.** The scheduled
browser smoke run in `.github/workflows/ops-watch.yml` grades `covex.studio`, so it will start
grading the box automatically. Watch the first scheduled run rather than assuming it.

## 8. Moving to a new host: the checklist

Use this when the origin box changes - a new provider, a rebuild, or a region move. It is the same
runbook as §7 with the "which machine" questions pulled to the front. Nothing in
`nginx-covex-site.conf`, `install-frontend.sh` or `ship-frontend.sh` needs editing for a new host;
they only need the host to satisfy §2.

1. **Provision the host and satisfy §2.** systemd, nginx, the backend on `127.0.0.1:3006`,
   `/var/www/covex-releases/`, `/var/www/html`, and `/etc/nginx/conf.d/cloudflare-realip.conf`.
   `nginx -t` fails without that last file, so create it before installing the site.
2. **Reproduce the firewall posture: 80/443 admitted from Cloudflare ranges only**, everything else
   dropped. Keep SSH restricted as it is today. Verify by curling the new IP directly from
   somewhere that is not Cloudflare and confirming it times out. *A firewall you did not test is a
   firewall you do not have.*
3. **Set `COVEX_HOST` and `COVEX_SSH_KEY`** for the new machine. `COVEX_HOST` already includes the
   user; do not prepend one.
4. **Install the site config and a self-signed placeholder** at
   `/etc/nginx/tls/covex.studio/{fullchain,privkey}.pem`, so `nginx -t` passes before any real
   certificate exists. Confirm `covex-api.conf` still sorts first in `sites-enabled` (§1).
5. **Ship the frontend**: `bash deploy/ship-frontend.sh --check-only`, then
   `bash deploy/ship-frontend.sh`. Confirm `/build-info.json` reports the real commit over loopback.
   **Blocked until the nginx-version fix lands on `main`** (the blocker note in §2): with no
   published bundle this step exits with "CI published no frontend bundle". Resolve that first - 
   and note that a new host may well be on a distro nginx older than 1.25.1, which is precisely the
   defect the gate found.
6. **Issue the certificate on the new host over DNS-01** (§7 step 2). Do this on the machine that
   will actually serve, not on the one you are leaving - Let's Encrypt allows only 5 identical
   certificates per week. Install the renewal hook and prove it with `certbot renew --dry-run`.
7. **Confirm the zone is on Full (strict)** before touching the record. A mismatched origin
   certificate under Full (strict) is a 526, i.e. a hard outage.
8. **Change the apex `A` record to the new IP and set `proxied=true`.** The apex is `proxied=false`
   today because it points at the static host; it *must* become `true` for a firewalled origin.
9. **Point `www` at `covex.studio` as a proxied CNAME**, after the apex is verified.
10. **Verify from outside**, header by header, using the commands in §7 step 4 - including that
    `api.covex.studio` is still unbroken and that a missing asset 404s.
11. **Then, and only then**, set `COVEX_PRODUCTION_ORIGIN` (§7 step 5).
12. **Decommission the old box deliberately.** Remove `/root/.secrets/cloudflare.ini` and the
    `/etc/letsencrypt/` material before the machine is released or reimaged; a DNS-edit token left
    on a surrendered disk is a live credential. Rotate the token if there is any doubt about how the
    disk was disposed of.

**Rollback is unchanged and is still one DNS edit** (§9). Keep the static host's production
deployment alive throughout.

## 9. Rolling back

**A bad bundle** rolls itself back. `install-frontend.sh` restores the previous release *and* the
previous site config and reloads before it reports failure. Confirm with
`cat /var/www/covex-releases/last-deploy.txt`.

**A bad cutover** is one DNS change: set the `covex.studio` A record back to `76.76.21.21`. The
static host's production deployment is untouched and still serving, so this is a full rollback with
no rebuild.

Two ways to do it, and the difference matters under pressure:

* **Fastest:** leave the record proxied and change only the origin IP back to `76.76.21.21`.
  Cloudflare's edge keeps answering, the public DNS answer never changes, and there is no
  propagation wait at all.
* **Exactly as it was:** set the content back to `76.76.21.21` *and* `proxied=false`. This restores
  the original configuration but the public answer changes again, so allow a few minutes.

If `COVEX_PRODUCTION_ORIGIN` was already set, unset it so automatic deploys to the static host
resume.

**Manually, on the box**, to go back to any kept release:

```bash
ls -1dt /var/www/covex-releases/*/          # newest first, 5 are kept
sudo ln -sfn /var/www/covex-releases/<the-one-you-want> /var/www/covex.new
sudo mv -Tf /var/www/covex.new /var/www/covex
sudo nginx -t && sudo nginx -s reload
```

## 10. Why CI does not hold a key to this box

The old frontend deploy was automated because the credential it needed was a token for a static
host, and the worst that token could do was replace a static bundle this repository can rebuild.
Serving from the box changes the credential, not the payload. Automating it now means an SSH key for
the machine that runs the mainnet node, the database and the service that confirms payments, held in
repository secrets, reachable by anyone who can land a workflow file and by every third-party action
any workflow pulls in.

Scoping the key was considered rather than waved away: a dedicated user, a forced command, `sudo`
limited to reloading nginx. It was rejected for two reasons.

1. **The scoping lives on the box and nothing in CI can prove it is still there.** It would sit in
   `sshd_config`, `authorized_keys` and `sudoers`, edited by hand, graded by nobody. A gate no one
   can watch fail is not a gate.
2. **The forced command's whole job would be unpacking an attacker-supplied archive.** Its safety
   would rest on one hand-written extraction script staying free of a path traversal forever, on the
   money box, unverified.

`.github/workflows/deploy-backend.yml` made the same call for the backend and gave the same reason.
The frontend now matches it.

The cost of that choice is a human step, and a human step is what let the site sit ten days behind
`main` serving no security headers with nothing red. So the automation is replaced by an alarm and a
one-command ship:

* `deploy.yml` builds and checksums the bundle for every green `main` and **proves it installs using
  the real installer and the real nginx config**, so both of those are graded on every commit rather
  than only during a deploy;
* it raises one tracked issue while the box is not serving that commit, and closes it when the box
  catches up;
* `bash deploy/ship-frontend.sh` is the whole deploy.

## 11. Day to day: shipping a frontend change after cutover

```bash
git fetch origin && git checkout main && git pull      # or just fetch
bash deploy/ship-frontend.sh --verify-only             # optional: the artifact exists and matches
bash deploy/ship-frontend.sh                           # ship it
```

Needs `COVEX_GITHUB`, `COVEX_HOST` and `COVEX_SSH_KEY` in the shell. `COVEX_HOST` already includes
the user; do not prepend one.

The installer prints exactly what it asserted. If it says `DEPLOY OK`, the origin was asked over
HTTP for the commit, the SPA fallback, a missing asset, all four security headers on four paths and
the `/embed/` carve-out, and answered correctly. If any of that had failed it would have rolled back
and said so.

### The one assertion worth understanding

The `/embed/` carve-out is the only place two paths deliberately carry **different** CSPs, which
makes it the rule most likely to be flattened by a well-meaning refactor and noticed by nobody. The
specific trap is nginx's:

```nginx
try_files $uri /index.html;        # WRONG here: /index.html is the last argument, so it is a URI,
                                   # which triggers an INTERNAL REDIRECT that re-runs location
                                   # matching and hands the response to `location /`, quietly
                                   # replacing frame-ancestors * with 'self'
try_files $uri $uri/index.html /index.html =404;   # right: =404 makes /index.html a FILE candidate,
                                                   # served from the location that matched
```

This was not reasoned about and left. The broken form was installed on the box on purpose: it passes
`nginx -t` cleanly, and the origin then served `frame-ancestors 'self'` on `/embed/`. The installer
caught it, rolled the config and the release back, and the carve-out returned. That is the evidence
the assertion is real.
