# Editing a Studio page

You can draft a page in [Studio](https://covex.studio/studio) without a wallet or funding. Start blank or open the example. Use **Design** for the canvas, **Code** for page files and **Source** for the covenant. The static preview shows the layout without running the page's scripts. Use **Export** in the project header to save a JSON copy of your local project. Keep recovery material separate.

**Open copy in Build** copies only the source. Your page and input values stay in the local draft. Compilation can send source to the compiler. In [Build](https://covex.studio/build), review the constructor values, compile the covenant and test each spending condition. Save your source, constructor values, redeem script and recovery material before approving any transaction. Funding commits KAS. Publishing makes an interface public. Each requires separate review.

After the configured node accepts the funding transaction and Covex identifies its output, Studio opens automatically. If indexing takes longer, you can work on the page while Studio checks the output. To return later, open [Studio](https://covex.studio/studio) in the same browser with the original account. If the submission result is uncertain, check the existing transaction in your wallet before taking another action. Never fund again to reopen the editor.

## Check the layout

A new page starts with editable title layers and space for the funding record. Existing workspaces can open saved files instead. Select **Design** on desktop or **Tools → Canvas** on a phone. The page and cover have separate boards. Changing the board size changes the saved design. In **Preview**, switching devices leaves that design untouched.

| Control | Effect |
| --- | --- |
| Library and Properties | Collapse a panel or drag its divider. Focus a divider and press an arrow key for finer adjustments. |
| View on a phone | Show pan, full screen, snapping, guides and zoom controls. Switch between Layers and Board or Edit selection below the canvas. |
| Phone, Tablet, Desktop and TV | Preview at widths of 390, 768, 1440 and 3840 CSS pixels. Rotate a phone or tablet preview to inspect landscape. |
| Fit, 50% and 100% | Scale the preview. Use 100% to judge text and touch targets. These previews cannot reproduce a physical keyboard or operating system. |

## Edit layers and reuse styles

Add a text layer from the library or draw it on the board. Select it to change its text, type, color and alignment. Drag the handles to resize. Use the layer list to rename, reorder, lock or hide elements. Select several layers to group, align or distribute them.

Arrow keys move a selection. Shift increases the step. Hold Alt while dragging to bypass snapping.

Ctrl or Cmd with D duplicates a selection. Use C and V with the same modifier to copy and paste. Z undoes an edit and Shift+Z redoes it.

Use **Effects**, **Motion** and **Brand** for supported filters, animation and reusable assets. Check contrast and motion in the finished page.

Edit the files directly for responsive grid or flex layouts, breakpoints, media queries and custom HTML. The board keeps its aspect ratio. Its generated HTML and CSS live between the `covex-canvas` markers in `index.html` and `style.css`. Keep custom code outside those markers to prevent a later board edit replacing it.

Use **Preview → Screen** to try upcoming, active, signature, oracle, settlement, claim, refund and other states. Choose **Edit screen**, set the title, message and accent, then **Save screen**. Studio stores an inert template in `index.html`. This preview runs with scripts off. Your application must independently check the live state before using a template. A countdown reaching zero cannot establish maturity or eligibility.

## Check an action

**Covenant** shows available script and output information. **Parts** uses the compiled entries and state fields of a verified bound covenant. Add a value or a spending form, select the entry and configure its argument sources. Use **Add to index.html** to insert the part. **Apply changes** updates the generated code. Keep a backup of any custom edits to `covex-kit.js` or `covex-parts.js` before replacing them.

Generated forms use a single continuing covenant output and deduct a fee. Final distributions or multiple payments need explicit transaction construction. Check the recipient, amount, fee, timing, witnesses and next state independently. A label, an opcode or a function name alone cannot establish that an event has resolved or that a payout is possible. The [site SDK](../frontend/public/site-sdk/v1.js) passes requests to the host. A creator's page cannot approve them for a visitor.

## Save and publish

Check save status before leaving. Browser storage can fill up, especially with video files. In the funded workspace, use **Export ZIP** to save the website files separately. **Files** accepts individual files and supported ZIP archives. Inspect imported code before running it. Signing in to save to Covex is separate from transaction approval. If local and saved files differ, keep them separate or save a version before updating.

**Publish** checks the supported source, constructor values, current output, site files and connected wallet. A raw script project can open Studio and export a design, but this publisher requires compatible source that reproduces the script. A plain script output also requires a matching creator claim. Check the signed publication, page review and [public source](event-inspection.md) before sharing.

## Regression checks

Run from `frontend` with a local production build and installed Playwright engines.

```sh
npx --no-install vitest run src/pages/studio-ide/ src/lib/designEditing.test.js src/lib/designGroups.test.js
BROWSERS="chromium firefox webkit" WIDTHS="320 768 1440" node scripts/check-design-tools.mjs
BROWSERS="chromium firefox webkit" WIDTHS="320 390 1440" node scripts/check-application-views.mjs
```

The design test checks the funded canvas using a synthetic receipt. A separate local component fixture exercises the historical declarative renderer, including responsive columns, tabs, countdowns and original action bindings. The application test checks legacy import and export, routing, draft restoration and pending publication restrictions. Neither test sends a transaction.
