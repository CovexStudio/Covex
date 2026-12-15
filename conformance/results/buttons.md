# Button and Control Sweep (W3)

- Date (UTC): 2026-11-25
- Crawler: `/workspace/pw/buttons.mjs` (Playwright + Chrome 156.0.8078.47)
- Viewports: `390x844` (mobile, 2x DPR) and `1440x900` (desktop, 1x DPR)
- Safety guard: strictly read-only. Denylisted labels (`send`, `broadcast`, `submit`, `deploy`, `fund`, `publish`, `erase`, `remove`, `delete`, `replace`, `clear`, `reset`, `confirm`, `approve`, `sign`, `pay`, `buy`, `order`, `tip`, `withdraw`, `stake`, `mint`, `transfer`) were never clicked, and any non-GET request to transactional/backend write paths was aborted at the Playwright route layer. Nothing was spent, broadcast, or published.

## Targets Checked

1. **Live site (read-only)**: `https://covex.studio` (16 public routes x 2 widths = 32 checks) and `https://wallet.covex.studio` (setup create and restore screens x 2 widths = 4 checks).
2. **Local studio preview (`vite preview`, `/srv/covex/studio/frontend/dist`)**: 16 public routes (`/`, `/sandbox`, `/studio`, `/claim`, `/recover`, `/opcodes`, `/developers`, `/pricing`, `/about`, `/readme`, `/kaspa`, `/whitepaper`, `/treasury`, `/terms`, `/privacy`, `/risk`) x 2 widths = 32 checks.
3. **Local wallet preview (`/srv/covex/studio/wallet/web/dist`, `shell_hash` `993952a4162d`)**: 10 screens (`setup-create`, `setup-restore`, `reveal-masked`, `reveal-confirm`, `wallet-portfolio`, `wallet-receive`, `wallet-send`, `wallet-tools`, `wallet-logout-dialog`, `wallet-locked`, using an ephemeral throwaway key in an isolated context) x 2 widths = 20 checks.

## Summary of Fixes Applied in Studio Source

### Covex Wallet (`wallet/web/style.css`, rebuilt into `wallet/web/dist` `993952a4162d`)
Raised all mobile/interactive tap targets that had been overridden below `var(--tap)` (44px) in the W4/W5 layers:
- `.open-covex` (`#open-covex` toolbar link): `36px` -> `var(--tap)` (44px, matching `.lock-button`)
- `.setup-tabs button` (`#setup-tab-create`, `#setup-tab-restore`): `38px` -> `var(--tap)`
- `.chip-button` (`#import-toggle`, `#import-clear`, `#reveal-toggle`, `#reveal-copy`, `Receive KAS`, `View in explorer`): `36px`/`40px` -> `var(--tap)`
- `.password-toggle, .input-action-field button, .amount-field button` (`Show`, `Paste`, `Max`): `36px` -> `min-height: var(--tap); min-width: var(--tap)`
- `.seg button` (`12 words`, `24 words`): `36px` -> `var(--tap)`
- `.refresh-button` (`#quick-refresh`): `32px` -> `var(--tap)`
- `.copy-button` (`#copy-addr`): `32px` -> `min-height: var(--tap); min-width: var(--tap)`
- `.section-link` (`#history-explorer`): `32px` -> `var(--tap)`
- `.back-link` (`#resume-saved`): `40px` -> `var(--tap)`
- `.recovery-check-heading .ghost` (`#reveal-show-again`): `40px` -> `var(--tap)`

Post-fix local wallet sweep: **0 issues across all 20 wallet checks** (0 unlabeled, 0 clipped, 0 horizontal overflow, 0 `<44px` tap targets, 0 page errors).

### Idle Site Files (`frontend/src/App.jsx`, `OpcodeCookbook.jsx`, `Developers.jsx`, `Treasury.jsx`)
- `frontend/src/App.jsx`: added `aria-label="Covex home"` to `a.site-logo` (was unlabeled across all 16 routes at 390 and 1440); raised mobile footer links from `min-h-10` (40px) to `min-h-11 min-w-11 lg:min-h-9 lg:min-w-0` (`Build` 32.8px and `Terms` 41.3px now >= 44x44px on mobile).
- `frontend/src/pages/OpcodeCookbook.jsx`: added `min-w-11 justify-center` to filter chips (`All` 15.8px and `Flow` 29px now >= 44x44px on mobile).
- `frontend/src/pages/Developers.jsx`: passed `className="min-w-11 min-h-11"` to `<CopyButton value={LIVE_API_ORIGIN} label="Copy API origin" />` (21px -> 44x44px). Verified `Run` button executes live GET `/api/stats` cleanly when not disabled by a POST selection.
- `frontend/src/pages/Treasury.jsx`: added `min-w-11` to `CopyAddress` (`Copy` 33px -> 44x44px).

## Remaining Rows Handed to Studio / Covexbot (Not Edited Here)

| Route / File | Viewport | Control | Measurement / Note | Reason Left Untouched |
|---|---|---|---|---|
| All routes (`frontend/src/index.css:7368`) | 390 | `Pause`, `Connect`, `Open menu` | 40px height (`min-height: 40px` set under `covexbot 2026-11-23: Explore polish (owner t5u, t6u)`) | Active `index.css` intentional 40px mobile header policy; hand to studio/owner if 44px is preferred |
| `/` (`frontend/src/index.css`) | 390 | `Open`, `Spent` filter pills | 183x40 (`40px` height matching mobile header under `t5u, t6u`) | Same intentional 40px rule in `index.css` |
| `/sandbox` (`frontend/src/pages/Sandbox.jsx`) | 390 | `SilverScript`, `Opcodes`, `Clear`, `Compile` | `40px` height on editor toolbar pills | `Sandbox.jsx` is owned by `covexbot` (`SPLIT_PLAN.md`); hand row to `covexbot` / studio |
| Live `https://covex.studio` + `https://wallet.covex.studio` | 390 / 1440 | Pre-fix state | Still serving earlier `d094fee8a692` and `f212e85dbd8e` builds | Waiting on owner publish process (no live flip or wallet republish performed here) |

## Verification Counts (Local Post-Fix Preview)

- Wallet: 20/20 checks clean (0 issues, 0 page errors, 0 overflowX).
- Studio: 32/32 route checks with 0 `pageerror`, 0 `console.error`, 0 `unlabeled`, 0 `clipped`, 0 `click-error`, 0 `overflowX`. Remaining `no-change` clicks (9) are already-selected active tab/step buttons (`Open`, `Write`, `Compile`, `Review`, `Your key`, `curl`).
