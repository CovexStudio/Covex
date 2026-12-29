# Offline research

Build from the same commit as the site. Keep this output outside all public deployment directories. Use a disconnected development environment and a clean, extension-free browser. No wallet, relay, credentials or public transactions are needed.

Run from the frontend directory after installing locked dependencies.

```sh
npm run build:research
node_modules/.bin/vite preview --config research/vite.config.js --host 127.0.0.1
```

Open the loopback address in the console. The local library offers a blank project, an example, a grant comparison, a settlement rehearsal and an independent file reader. A matching simulation says nothing about network acceptance. Save a copy before closing a temporary profile.

## Recover a previous file

In the original browser profile, visit the [Bigger picture section](https://covex.studio/roadmap#bigger-picture). Older local drafts and the previous rehearsal record have individual download controls when present. Store these files privately. The page reads the original storage values without executing or uploading them. Existing downloaded files can be inspected without visiting the site.

In the disconnected library, open the blank project and use the import control for a draft. Use the recovery reader for a rehearsal record. Check the original file and export an unchanged copy if a newer format is unrecognized. An incomplete history cannot prove receipt or settlement.

## Verify the separation

From the frontend directory in the isolated test environment, run the following after building both targets.

```sh
npm run check:research
node --test scripts/check-public-boundary.test.mjs
node_modules/.bin/playwright test --project=offline-research --project=research-boundary
node scripts/check-treasury-rehearsal.mjs chromium firefox webkit
```

Only `dist` is site output. The site build rejects imports from this directory and the private workspace. Its final scan checks route shells, resources, examples, metadata and worker source. The offline output goes to `offline-dist`. It must never enter a public package or a service-worker cache.
