# Editing a Studio page

Open [Studio](https://covex.studio/studio?pick=1), select **Design** and choose a preview state. The state selector shows what a page would look like. It never advances an event or checks a live balance.

## Check the layout

**Fit** fills the available editing space. **Mobile**, **Tablet** and **Desktop** use 390, 768 and 1280 CSS pixels. Enter any whole width from 280 to 1920 and press Enter to inspect another size. Invalid widths revert to the last selection.

When the chosen width exceeds the available space, pan inside the preview or focus the preview region and use the arrow keys. **Overview** scales the layout to show the full width. Use **Actual size** to judge text and touch targets. These controls test container layout. They do not emulate a device keyboard, browser chrome or operating system. Preview settings stay outside exported applications.

## Edit layers and reuse styles

Select a layer in **Layers** or click a visible section on the preview. The inspector focuses that section. **All sections** returns to the list. Use **Up** and **Down**, drag a layer on desktop or press **Alt+Up** or **Alt+Down** on its layer button. In Properties, Left and Right move between tabs. Home and End select the first and last tab.

Duplicate an Info, Notice, Steps or Questions section to edit its copy independently. The 12-section limit includes disabled sections. Give an Info section text before expecting it to appear. Notices render above the main content, and split layouts group side sections separately.

To reuse a visual theme, customize one state, select another and open **Style → Reuse style from**. **Copy style** transfers the supported colors, type, layout, spacing and motion choices in one undoable edit. It leaves content, links, actions and section order alone. Later edits to the source state do not update a copied style. Export the application to preserve all states.

## Check an action

For a compiled typed path, **Actions** shows the original path number and label alongside its public signing requirements, minimum DAA score, relative delay, destination and output in sompi where specified. A renamed or moved action retains its original path. **Test path** opens the corresponding simulation. The main action is pinned first until you clear that option.

The binding describes spending conditions. It provides no live time, available funds, signature, eligibility, attestation or settlement result. The preview does not accept or send a transaction. Opaque or unavailable scripts have no inferred typed action mapping. Wallet review and publication remain separate.

## Regression checks

Run these commands from the frontend directory in an isolated environment with a local build and installed browser engines.

```sh
npx --no-install vitest run src/lib/designEditing.test.js
BROWSERS="chromium firefox webkit" WIDTHS="320 768 1440" node scripts/check-design-tools.mjs
BROWSERS=chromium WIDTHS="320 390 1440" node scripts/check-application-views.mjs
```

The design test checks width changes, overview, invalid input, duplication, undo and redo, keyboard and touch reordering, pinned actions, style reuse, a state-specific reload and the selected test path. The application test checks the export and import workflow and the other views. Browser tests use local files and synthetic examples.
