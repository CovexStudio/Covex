# Site cohesion: phase 0 audit and phase 1 token system

Status: **phase 1 complete, stopped at the human gate.** No component has been changed and no
pixel on the live site has moved. Everything below defines and grades a system; phase 2 is what
re-skins components onto it, and it does not start until the owner approves the two anchors in
the direction memo at the end of this file.

---

## Phase 0: what the audit measured

The two themes were not two value sets of one design. They were two designs. Three measurements
say so, and all three are reproducible from the scripts in this directory.

| # | Finding | Measured | Budget | Verdict |
|---|---|---|---|---|
| 1 | **The neutral undertones sit on opposite sides of the hue wheel.** Dark surface `#05050A` is `oklch(0.1184 0.0137 284.1)`, a blue-violet near-black. Light surface `#ecece4` is `oklch(0.9409 0.0106 106.6)`, a warm cream. | **177.5 degrees apart** | +/-10 | FAIL |
| 2 | **The accent is not the same green in the two themes, as text and secondary UI.** Dark `#49EACB` is `oklch(0.8468 0.1389 177)`. Light `#0d9488` is `oklch(0.6002 0.1038 184.7)`. Scope matters and this row was too broad at first: the primary CTA fill is *already* `#49EACB` in both themes on the live site, so it is not part of this finding. See "What reading the LIVE site changed" below. | **7.7 degrees apart in hue, 0.247 apart in lightness** | +/-6 hue | FAIL |
| 3 | **Colour is written as literals, everywhere, in no single space.** Across `frontend/src`, excluding tests: 795 hex literals and 155 rgb/rgba literals. | **950 literals, 0 in oklch** | n/a | no token layer existed |

Two supporting facts the audit fixed the direction of:

- **`#49EACB` is inside `CovenantLogo`'s source** (`frontend/src/components/CovexLogo.jsx`). It is
  not a decorative choice, it is the brand mark. That is why the accent anchor below is **177**
  and not the 168 the brief proposed: moving to 168 would re-hue the logo's own green.
- **The warm paper of the light theme sits at 106.6 degrees** and the brief itself calls that warm
  paper the distinctive asset worth keeping. That is why the neutral anchor is **100** and not the
  brief's 85: 100 preserves the shipped warmth and still holds every ramp step inside +/-10.

Also located in phase 0, for phase 2's use: the bevel treatment at `index.css:739-754`, and the
secondary button's `glass` variant at `bg-white/[0.06]`.

---

## Phase 1: the token system

`tokens.mjs` holds one schema and two value sets, in OKLCH. 15 semantic tokens per theme, plus
radii, a two-mode elevation scale, and the backdrop distance band.

Three properties are asserted mechanically rather than intended editorially:

1. **Every accent-role token in both themes is within 6 degrees of hue 177.**
2. **Every neutral-role token in both themes is within 10 degrees of hue 100.**
3. **`accent` and `accent-ink` are byte-identical across the two themes.** Not close: identical.
   That identity is what a reader perceives when they flip the toggle and the primary button does
   not move.

### One value the gates rejected, and what happened

`border-strong` was first written as `oklch(0.8100 ...)` in light and `oklch(0.4000 ...)` in dark.
The contrast gate measured **1.65:1** and **2.07:1** against their own surfaces, both under the
3:1 that WCAG 1.4.11 requires of a UI component boundary, and this token is the visible edge of
the ghost button. The gate was not touched. The values moved to `0.6350` and `0.5100`, the first
steps that clear the threshold (3.08:1 and 3.20:1), and the reason is recorded at the value in
`tokens.mjs` so nobody rounds it back to a prettier number.

---

## The final token map

Regenerate this table with `node scripts/design/print-token-map.mjs`. It is printed from
`tokens.mjs`, not transcribed, so it cannot drift from what the gates read.

| Token | Role | Light (OKLCH) | Light sRGB | Dark (OKLCH) | Dark sRGB | Hue delta from anchor |
|---|---|---|---|---|---|---|
| `surface` | neutral | `oklch(0.9700 0.0100 100)` | `#f6f5ee` | `oklch(0.1700 0.0120 100)` | `#11100a` | L 0.0 / D 0.0 |
| `surface-raised` | neutral | `oklch(0.9900 0.0060 100)` | `#fdfcf7` | `oklch(0.2100 0.0130 100)` | `#1a1912` | L 0.0 / D 0.0 |
| `surface-overlay` | neutral | `oklch(1.0000 0.0000 100)` | `#ffffff` | `oklch(0.2450 0.0140 100)` | `#222119` | L n/a (grey) / D 0.0 |
| `border` | neutral | `oklch(0.8850 0.0110 100)` | `#dbd9d1` | `oklch(0.3100 0.0130 100)` | `#323129` | L 0.0 / D 0.0 |
| `border-strong` | neutral | `oklch(0.6350 0.0140 100)` | `#8c8b81` | `oklch(0.5100 0.0140 100)` | `#68665d` | L 0.0 / D 0.0 |
| `ink` | neutral | `oklch(0.2200 0.0150 100)` | `#1c1b13` | `oklch(0.9400 0.0060 100)` | `#ecebe7` | L 0.0 / D 0.0 |
| `ink-muted` | neutral | `oklch(0.4350 0.0130 100)` | `#535149` | `oklch(0.7650 0.0090 100)` | `#b4b3ac` | L 0.0 / D 0.0 |
| `ink-subtle` | neutral | `oklch(0.5550 0.0110 100)` | `#74736c` | `oklch(0.6350 0.0100 100)` | `#8c8b84` | L 0.0 / D 0.0 |
| `accent` **(theme-invariant)** | accent | `oklch(0.8468 0.1389 177)` | `#49eacb` | `oklch(0.8468 0.1389 177)` | `#49eacb` | L 0.0 / D 0.0 |
| `accent-ink` **(theme-invariant)** | neutral | `oklch(0.1900 0.0140 100)` | `#15140d` | `oklch(0.1900 0.0140 100)` | `#15140d` | L 0.0 / D 0.0 |
| `accent-hover` | accent | `oklch(0.8850 0.1330 177)` | `#63f6d7` | `oklch(0.8850 0.1330 177)` | `#63f6d7` | L 0.0 / D 0.0 |
| `accent-text` | accent | `oklch(0.4750 0.0950 177)` | `#006d5b` | `oklch(0.8200 0.1150 177)` | `#64ddc3` | L 0.0 / D 0.0 |
| `focus-ring` | accent | `oklch(0.5600 0.1150 177)` | `#008a73` | `oklch(0.8468 0.1389 177)` | `#49eacb` | L 0.0 / D 0.0 |
| `backdrop-node` | neutral | `oklch(0.9200 0.0110 100)` | `#e6e5dd` | `oklch(0.2300 0.0130 100)` | `#1e1d16` | L 0.0 / D 0.0 |
| `backdrop-edge` | neutral | `oklch(0.9350 0.0090 100)` | `#ebeae3` | `oklch(0.2050 0.0120 100)` | `#181711` | L 0.0 / D 0.0 |

**Measured contrast, both themes:**

| Pair | Minimum | Light | Dark |
|---|---|---|---|
| `ink` on `surface` | 4.5:1 | 15.81:1 | 15.97:1 |
| `ink` on `surface-raised` | 4.5:1 | 16.82:1 | 14.77:1 |
| `ink-muted` on `surface` | 4.5:1 | 7.28:1 | 9.06:1 |
| `ink-muted` on `surface-raised` | 4.5:1 | 7.74:1 | 8.38:1 |
| `ink-subtle` on `surface` | 3:1 | 4.36:1 | 5.57:1 |
| `accent-text` on `surface` | 4.5:1 | 5.76:1 | 11.50:1 |
| `accent-text` on `surface-raised` | 4.5:1 | 6.12:1 | 10.63:1 |
| `accent-ink` on `accent` | 4.5:1 | 12.23:1 | 12.23:1 |
| `border-strong` on `surface` | 3:1 | 3.14:1 | 3.31:1 |
| `focus-ring` on `surface` | 3:1 | 3.93:1 | 12.62:1 |
| `focus-ring` on `surface-raised` | 3:1 | 4.19:1 | 11.68:1 |

**Radii (shared, not per theme):** `radius-sm` 0.375rem, `radius-md` 0.625rem, `radius-lg` 0.875rem, `radius-xl` 1rem, `radius-2xl` 1.25rem, `radius-full` 9999px

**Elevation:** same four steps in both themes; light lifts with ambient shadow, dark with a top-edge highlight, because a shadow on a dark surface reads as nothing.

| Step | Light | Dark |
|---|---|---|
| `shadow-none` | `none` | `none` |
| `shadow-sm` | `0 1px 2px oklch(0.2200 0.0150 100 / 0.06)` | `inset 0 1px 0 oklch(0.9400 0.0060 100 / 0.05)` |
| `shadow-md` | `0 2px 6px oklch(0.2200 0.0150 100 / 0.08), 0 1px 2px oklch(0.2200 0.0150 100 / 0.05)` | `inset 0 1px 0 oklch(0.9400 0.0060 100 / 0.07), 0 2px 8px oklch(0.1000 0.0100 100 / 0.40)` |
| `shadow-lg` | `0 8px 24px -8px oklch(0.2200 0.0150 100 / 0.14), 0 2px 6px oklch(0.2200 0.0150 100 / 0.06)` | `inset 0 1px 0 oklch(0.9400 0.0060 100 / 0.09), 0 10px 30px -10px oklch(0.1000 0.0100 100 / 0.55)` |

### What reading the LIVE site changed about this table

The token values above are not the ones phase 1 first wrote, and the correction came from
measuring the running site rather than reasoning about it.

`accent` was first set to `oklch(0.7800 0.1300 177)`: the right hue, a lightness chosen to look
balanced. Then the live site's computed styles were read directly, in both themes:

```
dark  CTA  background-color: rgb(73, 234, 203)   color: rgb(0, 0, 0)
light CTA  background-color: rgb(73, 234, 203)   color: rgb(0, 0, 0)
```

`rgb(73, 234, 203)` is `#49EACB`. **The primary button is already theme-invariant in production.**
The property this whole system exists to create, the button that does not move when the toggle
flips, already holds for the CTA. A token at L 0.7800 would have shipped that button a visible
step darker in both themes: a regression wearing a design system's clothes.

So `accent` is now exactly `#49EACB` to four decimals of its OKLCH conversion, and `accent-ink` on
it measures **12.23:1**, so the invariance costs nothing in contrast. The audit's finding stands
unchanged, because it was about a different thing: the 7.7 degree split is between the accent as
TEXT and as secondary UI (`#0d9488` in light against `#49EACB` in dark), not the CTA fill. The
system now preserves what already worked and fixes what did not.

The lesson is the one the brief states in its own escalation list: never reason about aesthetics
without rendering. It applies to token values as much as to layouts.

---

---

## The four gates

All four exit `0` pass, `1` a real violation, `2` could not verify, per AGENTS.md rule 7.

| Gate | Asserts | Current verdict |
|---|---|---|
| `check-hue-lock.mjs` | accent within 6 degrees of 177 and neutral within 10 of 100, in both value sets; theme-invariant tokens byte-identical | OK, 30 token values across 2 themes |
| `check-contrast.mjs` | WCAG AA over 11 declared pairs, in both themes | OK, 22 pairs graded, every one at or above its minimum |
| `check-parity.mjs` | for every (selector, property), the non-colour part of what light gets equals what dark gets | OK, 485 rules read, 248 theme-scoped, 328 pairs resolved |
| `check-token-lint.mjs` | no file's colour-literal count rises above its recorded line; a file not in the baseline must have zero | OK, 172 files, 791 literals against a per-file baseline |

### Two gate designs that were wrong first, and how they were caught

**`check-parity` cried wolf on every well-written override.** Its first version compared
theme-scoped rules only to each other, and flagged `.light .poker-seat-avatar { border: 1.5px
solid <colour> }` as geometry drift. It is not drift: the unscoped base rule one line above
declares the same 1.5px, and the light rule restates the width while changing only the colour.
The gate now resolves what each theme actually gets, base rule included, and compares that.

It also learned the limit of what it can see. When a theme-scoped border has no base rule in
`index.css`, the counterpart width lives in a Tailwind utility on the element, outside this
stylesheet. Those 14 cases are counted as **UNRESOLVED in the pass line** rather than asserted
either way. A pure geometry property needs no such care: a theme-scoped `padding` stacks on top
of whatever both themes share, so one theme alone declaring it is a divergence whatever the base
is. That is the branch that catches the planted defect.

**`check-token-lint` had a hole its own selftest found.** It first held one grand total against
one baseline number. With 791 literals in the tree that catches a new hex only while nothing else
is being removed: the moment phase 2 clears five literals from one file, three can be added to
another and the total still falls. A net-negative total is not the same as no regression. It now
holds a **per-file** line, recorded in `token-lint-baseline.json`, so a new literal is caught on
its own file's line whatever is happening elsewhere. `gen-token-lint-baseline.mjs` banks progress
and refuses to raise any file's number.

---

## Verify the verifier

`gates.selftest.sh` plants each defect the brief named, in a sandbox copy, and demands red.
**13 of 13 cases pass.** Actual output:

```
=== baseline: every gate green on the unmutated tree ===
ok    token-lint clean   ok    hue-lock clean   ok    parity clean   ok    contrast clean

(a) raw hex #ff00ff in a NEW component        -> token-lint exited 1
      frontend/src/components/PlantedSwatch.jsx: 1 colour literal(s) in a file the
      baseline says has none (first: #ff00ff). Route it through a token.
(a2) raw hex added to App.jsx, which already carries literals -> token-lint exited 1
      frontend/src/App.jsx: 5 colour literal(s), above its baseline of 4.
(b) dark accent-text moved 177 -> 207         -> hue-lock exited 1
      dark.accent-text oklch(0.8200 0.1150 207.0) is 30.0deg from the accent anchor 177
(c) light-only padding: 3px on .intent-card   -> parity exited 1
      .intent-card | padding
(d) light ink-muted lifted to L 0.76          -> contrast exited 1
      light: ink-muted on surface is 1.97:1, below the 4.5:1 minimum

=== restored: every gate green again ===
DESIGN GATE SELFTEST: OK (13 cases; all four gates went red on their own planted
defect and green on the clean tree)
```

Case (a2) is not in the brief. It was added after the brief's own case (a) passed against a gate
that would have missed the harder half.

### The "before" record, and why it is measurements rather than screenshots

The brief asks for a before/after screenshot grid. At the phase 1 gate there is no "after" to
compare against, because nothing has been re-skinned. The "before" half was captured, and it was
captured as MEASUREMENTS rather than images for one practical reason and one better one.

The practical reason: this session's browser pane does not composite frames, so
`computer{action:"screenshot"}` times out. That is an environment limit and it is stated here
rather than papered over. The screenshot grid is therefore **outstanding**, and it belongs to
phase 2's gauntlet where a before/after pair actually means something.

The better reason: for the specific properties this system is meant to guarantee, a measured
value is checkable and a screenshot is not. Read live from `https://covex.studio` today, at
1280x800, by forcing each theme class on the document root:

| | dark | light |
|---|---|---|
| CTA background | `rgb(73, 234, 203)` | `rgb(73, 234, 203)` |
| CTA text | `rgb(0, 0, 0)` | `rgb(0, 0, 0)` |
| CTA radius | `12px` | `12px` |
| CTA padding | `0px 32px` | `0px 32px` |
| CTA shadow | `rgba(73, 234, 203, 0.65) 0 10px 34px -10px` | `rgba(73, 234, 203, 0.65) 0 10px 34px -10px` |
| Hero size / weight / leading | `64px / 900 / 67.2px` | `64px / 900 / 67.2px` |
| Hero colour | `rgb(255, 255, 255)` | `rgb(15, 23, 42)` |
| Body colour | `rgb(243, 244, 246)` | `rgb(71, 85, 105)` |
| Nav panel background | `rgba(10, 10, 13, 0.85)` | `rgba(250, 250, 245, 0.9)` |
| Nav panel radius | `16px` | `16px` |
| Nav panel shadow | inset highlight + `rgba(0,0,0,0.7) 0 12px 40px -20px` | `rgba(15,23,42,0.04) 0 1px 2px` + `rgba(15,23,42,0.03) 0 1px 1px` |

Three things this table settles that no screenshot would have settled as cleanly:

1. **The CTA is already theme-invariant**, which changed a token value (see the token map above).
2. **Geometry is already at parity** on the elements sampled: identical radius, padding, font
   size, weight and line-height in both themes. That is the property `check-parity` now defends,
   and the table is the evidence it was worth defending rather than establishing from scratch.
3. **The elevation system is already two modes of one idea**: dark lifts with an inset top-edge
   highlight, light lifts with ambient shadow. `SHADOW` in `tokens.mjs` formalises exactly that
   split rather than inventing one.

The one thing the table shows as clearly wrong: the CTA carries a **green glow** in both themes
(`rgba(73, 234, 203, 0.65)` at 34px blur). The brief's failure example calls that out by name
("nothing glows"). It is phase 2 work and is recorded here so it is not rediscovered later.

### Gate hashes at the human gate

SHA-256, so a later reader can tell whether a gate was edited after it was proved.

RECORD CORRECTED 2026-08-17. The block below first recorded the hashes at the original
verify-the-verifier run. The landed accent correction ("the accent is the shipped brand
green") then changed two of the hashed files WITHOUT refreshing this record: `tokens.mjs`
(the graded token data - the accent value moved to the shipped #49EACB) and
`print-token-map.mjs` (the table printer, which that commit extended). None of the four
GATE scripts, the selftest, the baseline, or the shared modules changed; their hashes
still match the original record byte for byte. Per the escalation rule that changing a
hashed file voids the gauntlet until re-verified, the selftest was re-run on 2026-08-17
over the current tree before this record was refreshed: all four gates green on the
unmutated tree, 13 of 13 planted-defect cases red then green, and the four gates
additionally re-verified green over the tree as it stands today (token-lint now grades
184 files against the same 791-literal per-file baseline; the tracks that landed since
phase 1 introduced zero new colour literals).

```
c14e687bb9dda3d7588bd09847c02bf0a38e9314230dbb516258b2989355216c  check-contrast.mjs
1dbfcc0be4b227a798443fe802fc7e68b106d3e1b03ebb9ba277068b5bee811c  check-hue-lock.mjs
edde3b056eabf41c7284e1ee8bd49fba1336456f4b061ea4c03104a3e20c291a  check-parity.mjs
6d2359bed0e1acebd22b0fac168cf1af29cd71d811df18d193b9e10742fa468c  check-token-lint.mjs
784d4165877178ac86fca23031e89e3704e15a9fef30e6f64c60da90afd4f2fc  gates.selftest.sh
40e6b27374eebd6f2e5d385562f9ae01e8facac47d14a6a48ed1eb0d2abcdd6c  gen-token-lint-baseline.mjs
c6d10e9147534f4769e7e3dc0e38d31b45c8505153431d2d12857df41d0e3e02  oklch.mjs
2dc28854ce0e71de278775284a26bc167c819c6d1c2c48d9e0119cbebac09077  print-token-map.mjs
256bd80c1d5bfff35799f479f56222d298a2c4519c0ac9527c4127bfd113c052  token-lint-baseline.json
d82ce0b1953f79d1c8ed4d9d5ab61e905482c109038b5ef8ee459b57d430cfb1  token-lint-shared.mjs
2a9a06dc1f1b1b35711fa2818aaafc92ab227e767f906bbe4adc2a0b493e06ec  tokens.mjs
```

Run everything with:

```
node scripts/design/check-hue-lock.mjs && node scripts/design/check-contrast.mjs && \
node scripts/design/check-parity.mjs  && node scripts/design/check-token-lint.mjs && \
bash scripts/design/gates.selftest.sh
```

---

## Direction memo: the two decisions that need the owner

Phase 2 changes what the site looks like. These two anchors decide how, and both are cheap to
change now and expensive to change after 45 files have been re-skinned.

### Decision 1: the neutral undertone goes warm, at hue 100

Today the dark theme is a **blue-violet** near-black (284 degrees) and the light theme is a **warm
cream** (107 degrees). One of them has to move, because 177 degrees apart is the single largest
reason the two themes read as different products.

**The recommendation is that dark moves to meet light.** The warm paper is the distinctive thing
the site already has; a cool grey dark theme is what every other crypto site looks like. So the
dark surfaces become a warm near-black at hue 100 rather than the light theme becoming cool.

What the owner will actually see: the dark background loses its blue cast and gains a faint
warmth, like charcoal rather than slate. Everything keeps its position and its weight.

The alternative, if this is the wrong call: anchor the neutral at 284 instead and re-tint the
light theme cool. That is one number in `tokens.mjs` and one rerun of the gates.

### Decision 2: the accent anchors on the logo's own green, hue 177

The brief proposed 168. The shipped brand mark is `#49EACB`, which is 177, and the logo is not
being changed. So the accent locks to **177** and the light theme's `#0d9488` (184.7) moves the
7.7 degrees to meet it, rather than the brand moving.

**The primary button does not change at all.** `accent` is exactly `#49EACB`, which is what the
CTA already renders in both themes today, so phase 2 repaints nothing on the button. This is the
smallest decision of the two and the one the owner is most likely to have an opinion about, which
is why it is stated plainly rather than buried: the mint stays the mint.

What DOES move is the accent used as **text and as secondary UI in the light theme**. Today that
is `#0d9488`, a teal 7.7 degrees off the brand. It becomes `accent-text` at
`oklch(0.4750 0.0950 177)`, which is the brand hue darkened enough to read at 4.5:1 on cream
(measured 5.76:1 on `surface`, 6.12:1 on `surface-raised`). Dark-theme accent text is essentially
unchanged at 11.50:1. So the visible effect of decision 2 is that the light theme stops using a
second, slightly-different green.

One consequence worth naming because the gate enforces it: `accent` and `accent-ink` are
byte-identical across themes. If the owner ever wants the primary button to differ between light
and dark, say so now, because `check-hue-lock` asserts that identity and phase 2 builds on it.

### One thing phase 2 will change that is not a decision, only a heads-up

The CTA carries a **green glow** in both themes: `rgba(73, 234, 203, 0.65) 0 10px 34px -10px`, a
34px coloured shadow. The brief's failure example names it directly ("nothing glows"), and the
elevation scale in `tokens.mjs` has no coloured-shadow step, so phase 2 removes it. That is the
single most visible change the owner will notice on the front page, and it is flagged here rather
than left to be discovered. Say so now if the glow should stay.

### What is NOT being asked

Nothing about layout, spacing, type or component structure. Phase 1 defined no geometry beyond a
radius scale and an elevation scale, and changed no component. The parity gate exists precisely to
guarantee that phase 2 cannot quietly move anything while re-lighting it.

**Phase 2 does not begin until both decisions above are approved.**
