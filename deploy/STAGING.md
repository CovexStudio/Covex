# The staging site

A second copy of the frontend, on the same box, that cannot disturb production.

It exists because the only way to see a change in its real setting was to put it in front of
paying customers first. The production deploy is deliberately a human step (the argument is in
the header of [ship-frontend.sh](ship-frontend.sh)), and a human step with nowhere to rehearse is
a human step people start skipping.

---

## What it is

| | production | staging |
|---|---|---|
| hostname | `covex.studio` | `staging.covex.studio` |
| nginx site | `covex-site.conf` | `covex-staging.conf` |
| document root | `/var/www/covex` | `/var/www/covex-staging` |
| releases | `/var/www/covex-releases` | `/var/www/covex-staging-releases` |
| release history | its own | its own |
| deploy status file | `covex-releases/last-deploy.txt` | `covex-staging-releases/last-deploy.txt` |
| TLS | `/etc/nginx/tls/covex.studio` | `/etc/nginx/tls/staging.covex.studio` |
| rate-limit zone | `covex_site_api` | `covex_staging_api` |
| `/api/` | full | **GET, HEAD, OPTIONS only** |
| indexable | yes | **no**, two independent ways |
| deployed by | a human, one command | a timer on the box, from green CI |

They share no path, no symlink, no release history and no nginx shared-memory zone. A staging
deploy cannot reach a production path because it never computes one:
[install-frontend.sh](install-frontend.sh) derives every path it writes from
`COVEX_DEPLOY_TARGET`, and refuses any value other than `production` or `staging`.

### One installer, not two

Staging reuses [install-frontend.sh](install-frontend.sh) rather than getting a copy. A second
installer would start identical and stop being identical the first time only one of them was
fixed, and the stale one would be the staging one. Worse: the point of staging is to rehearse the
production deploy, and rehearsing it with a different script rehearses nothing. Everything that
makes a deploy safe is therefore shared: the checksum, the archive-safety scan, the provenance
match, the atomic symlink swap, the HTTP assertions, and the rollback that restores the config and
the content together.

### Why `/api/` is read-only

Staging serves the real frontend, and a frontend against no data is not much of a rehearsal. So
`/api/` proxies to the same backend production uses, and `limit_except GET HEAD OPTIONS` refuses
every other method at the edge. Staging may look at production and cannot change it. Without that
one directive, "staging" would be a second front door into the live covenant registry and the
live payment path. If staging ever needs to write, it needs its own backend and its own database
first, not a relaxed `limit_except`.

Proven on the live box, 2026-08-08:

```
GET    /api/status -> 200      (staging)
POST   /api/status -> 403      (staging, refused at the edge)
PUT    /api/status -> 403
DELETE /api/status -> 403
POST   /api/status -> 405      (production, unchanged: the edge does not block it)
```

### Why it cannot be indexed

Two independent mechanisms, because one of them will eventually be lost to an edit and a single
mechanism fails silently:

1. `X-Robots-Tag: noindex, nofollow, noarchive` on every response, in every location block;
2. a `robots.txt` served by nginx (not from the bundle) that disallows everything.

Both are asserted over real HTTP after every staging deploy, and a deploy that fails either one
rolls back. Proven by removing them and watching it go red:

```
FAILED ASSERTION: / is missing X-Robots-Tag: noindex, so staging is indexable
FAILED ASSERTION: /explorer is missing X-Robots-Tag: noindex, so staging is indexable
FAILED ASSERTION: /embed/covenant/abc is missing X-Robots-Tag: noindex, so staging is indexable
FAILED ASSERTION: /build-info.json is missing X-Robots-Tag: noindex, so staging is indexable
FAILED ASSERTION: robots.txt does not disallow crawling
ROLLING BACK
rollback succeeded - origin healthy on the PREVIOUS release
```

The installer also asserts the negative on production: if `covex.studio` ever starts sending
`X-Robots-Tag: noindex`, the staging config has been installed over the live site, and a
production deploy refuses. That branch is asserted in code and has deliberately **not** been
demonstrated by de-indexing the live site.

---

## How it is reached, and the two steps only the owner can take

`staging.covex.studio`, proxied through Cloudflare, exactly like `covex.studio` and
`api.covex.studio`.

That is not a preference. ufw on this box admits ports 80 and 443 **from Cloudflare's published
ranges only**, so a hostname pointed straight at the box's address would be unreachable from
anywhere on the internet. A Cloudflare-proxied subdomain is the only shape that works with the
firewall as it stands, and it is the shape the other two names already use.

An agent cannot do either of these steps: one is a DNS change in the project's Cloudflare account,
the other issues a real certificate. Both are owner actions.

**Step 1 - DNS.** In this project's own Cloudflare account, on the `covex.studio` zone, add a
proxied (orange cloud) `A` record for `staging` pointing at the same origin address as
`covex.studio`.

**Step 2 - certificate.** Once DNS resolves, on the box:

```
sudo certbot certonly --webroot -w /var/www/html -d staging.covex.studio
sudo mkdir -p /etc/nginx/tls/staging.covex.studio
sudo ln -sfn /etc/letsencrypt/live/staging.covex.studio/fullchain.pem /etc/nginx/tls/staging.covex.studio/fullchain.pem
sudo ln -sfn /etc/letsencrypt/live/staging.covex.studio/privkey.pem   /etc/nginx/tls/staging.covex.studio/privkey.pem
sudo nginx -t && sudo nginx -s reload
```

The HTTP-01 challenge reaches the box through Cloudflare, which is how `covex.studio` and
`api.covex.studio` were issued behind this same firewall.

**Until step 2 is done**, the installer generates a self-signed placeholder so nginx loads and the
whole configuration can be proven with a `Host` header over loopback. That is the same bootstrap
the production cutover used, and it is why everything in this document could be proven on the real
box before any DNS existed. Browsers will refuse the placeholder, by design.

**Consider Cloudflare Access on the subdomain.** `noindex` keeps staging out of search results; it
does not stop somebody who knows the name. If staging should not be reachable by strangers at all,
put a Cloudflare Access policy in front of it. That is an owner decision and is not assumed here.

---

## Deploying to staging

### By hand, one command

```
bash deploy/ship-frontend.sh --staging              # newest green build
bash deploy/ship-frontend.sh --staging <commit>     # a specific one
bash deploy/ship-frontend.sh --staging --check-only # prove it would install, switch nothing
```

Same script, same artifact, same installer as production. Only `--staging` differs.

### Automatically, from a green CI build

A timer on the box asks GitHub every fifteen minutes whether a newer green bundle exists, and
installs it to staging if so. See [server/covex-staging-autodeploy.sh](server/covex-staging-autodeploy.sh).

```
sudo deploy/server/covex-staging-install.sh
printf %s '<read-only token>' | sudo deploy/server/covex-staging-install.sh --with-ci-token
```

The timer is enabled **only** once a token exists. A timer that fails every fifteen minutes for a
reason that is not a failure is a unit the operator stops reading, and that is how the next
genuinely red unit gets missed.

**Production is not automated and must not be.** `covex-staging-autodeploy.sh` refuses to run with
any target other than `staging`, as its first statement, before it reads a token or downloads a
byte.

### Why the box pulls instead of CI pushing

The obvious design is an SSH key in repository secrets and a workflow that connects to the box.
[ship-frontend.sh](ship-frontend.sh) argues at length why that is refused for production, and the
argument does not weaken because the target is staging: the box that would receive the key runs
the mainnet node, Postgres and the service that confirms payments, and anyone who can land a
workflow file (plus every third-party action any workflow pulls in) can reach a repository secret.
Scoping the key with a forced command is a real mitigation and is still refused, because the
scoping lives on the box and **nothing in CI can prove it is still in place**.

So the direction is inverted. Nothing is granted access to the box; the box asks GitHub what the
newest green build is. What that costs is a credential on the box, and here that trade is worth
taking:

- the box **already** holds a GitHub token of exactly this kind, sealed with `systemd-creds`, for
  `covex-alert.sh`. This is a second sealed credential of an accepted kind, not a new class of
  secret;
- it is read-only and scoped to Actions artifacts. Stolen, it downloads a public static bundle
  this repository can rebuild. An SSH key, stolen, is the box;
- the blast radius is staging, enforced by the guard above;
- this box power-cycles without warning (an automatic RAM rescale stops services, powers off,
  resizes and reboots). A CI push-deploy aimed at a box that is off simply never lands. A timer
  with `Persistent=true` catches up on the next boot.

**Correction to an older claim.** The header of [install-frontend.sh](install-frontend.sh) says no
credential is added to this box. That sentence predates the alerting work and is no longer true:
`/etc/covex/covex-alert-token.cred` has been there since the alerting went in. It is corrected
here rather than quietly left standing.

### What "green" means

**Stale since 2026-08-10: hosted CI is retired, and the deploy workflow that published
`covex-frontend-<sha>` artifacts was deleted with it.** No new artifact appears for any commit,
so the staging auto-deploy finds nothing newer than the last pre-retirement artifact and staging
is effectively frozen there until `covex-staging-autodeploy.sh` is re-plumbed to the same
source-build path production uses (deploy/server/AUTODEPLOY.md).

As designed, the flow was: the artifact was published on `workflow_run` after CI completed, and
only for a `success` conclusion on a push to `main`. The existence of the artifact **was** the
gate. The auto-deploy did not re-judge it; it verified the bytes against the sha256 CI published
beside them, and the installer then refused the bundle again on its own terms.

---

## Proof that a staging deploy leaves production alone

Taken on the live box on 2026-08-08, before and after a real staging deploy of a real bundle.

Recorded before:

```
PROD_SYMLINK=/var/www/covex-releases/63c2a56e1bd3-20260808T021431Z
PROD_TREE_SHA=0aaf2dc5d607530d5343dd3bbd9d932fda6fe83e4cb8bca551ad3f10d3fcf535
PROD_LASTDEPLOY_SHA=ac5c886770b5db088b1a40995b7f1a4ff0be2e67fff2708d7fe4a3eb92e95ef5
PROD_RELEASES=5909de7cb066f0744733d8d3d15e9388d583da5c9cb23e51d7788807a502ba18
PROD_SITECONF_SHA=445e354a105b39dd1113a421ddc6b8613a7f3450e8994e705741f398e94dc74c
PROD_HTTP=200
PROD_COMMIT="commit":"63c2a56e1bd34954f833b46ec612d39195ec770c"
```

After deploying commit `f514a8a0` to staging, the only difference in the entire recorded state was
the appearance of the new site:

```
6c6
< SITES_ENABLED=covex-api.conf covex-site.conf
---
> SITES_ENABLED=covex-api.conf covex-site.conf covex-staging.conf
```

The production symlink, the hash of every file in the production bundle, the production release
history, the production deploy status file, the production nginx config, the HTTP response and
the commit being served were all byte-identical. Staging was serving `f514a8a0` while production
served `63c2a56e` from a different directory at the same moment.

### And the guards can fail

Every refusal below was produced by breaking the thing it tests on the live box:

| broken | result |
|---|---|
| one byte appended to the bundle | `FATAL: sha256 mismatch ... Refusing to install.` |
| genuine bundle, wrong commit claimed | `FATAL: build-info.json says commit 'f514a8a0...' but this deploy is for 'deadbeef...'` |
| `X-Robots-Tag` and `Disallow` removed from the config | five failed assertions, rolled back to the previous release |
| a syntactically invalid staging config | `nginx -t FAILED`, config and content both restored |

In every case the staging symlink was still pointing at the last good release afterwards, and
production never moved.

---

## A dry run now really is a dry run

`--check-only` used to restore the sites-**enabled** symlink and leave the new file in
sites-**available** under the live name. On any box where the site is already enabled, which is
every box after the first deploy, that meant a dry run silently replaced the config production was
serving from, and the next unrelated `nginx -s reload` (a certbot renewal will do it) would have
started serving it. The script's own comment warns about exactly this hazard one directory over.

It now restores both, and until its 2026-08-10 retirement the hosted deploy workflow asserted
that a check-only run leaves no residue in either directory; the assertion itself lives on in
`install-frontend.sh`, which any check-only invocation exercises.

---

## Removing staging

```
sudo systemctl disable --now covex-staging-autodeploy.timer
sudo rm -f /etc/nginx/sites-enabled/covex-staging.conf
sudo rm -f /etc/nginx/sites-available/covex-staging.conf*
sudo rm -rf /var/www/covex-staging /var/www/covex-staging-releases
sudo rm -rf /etc/nginx/tls/staging.covex.studio
sudo nginx -t && sudo nginx -s reload
```

Then confirm production is exactly where it was:

```
readlink /var/www/covex
cat /var/www/covex-releases/last-deploy.txt
```

This is the sequence that was used to return the box to its prior state after the proofs above,
and the recorded production state afterwards was byte-identical to the baseline taken before any
of the work started.

---

## Related

- [FRONTEND-ON-A-BOX.md](FRONTEND-ON-A-BOX.md) - how the production site came to be served here
- [server/ALERTING.md](server/ALERTING.md) - the watchdog, the notifier, and what gets told to whom
- [EGRESS.md](EGRESS.md) - every destination this box talks to, including the auto-deploy
