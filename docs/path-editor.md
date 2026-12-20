# Recovering edits in Code

Open the [rule editor](https://covex.studio/design?view=code) and select **Code → paths.json**. Change a rule and check the message above the editor. The saved project stays unchanged until you choose **Apply rules** or press **Ctrl+Enter** (**Cmd+Enter** on macOS). Applying replaces the public rules in the current project. Review the refreshed script and run your tests before using it.

- **Undo code edit** and **Redo code edit** operate on the open buffer. The project history controls operate on applied edits.
- **Pause edits** sets the draft aside. Logic and Test show the applied rules. Choose **Resume edits** to reopen the draft. Changing the underlying rules or participants creates a different version. Return to the original version before resuming.
- **Export paths** downloads an array of public conditions. To reopen it, inspect the file, paste the array into Code and check the participant letters against the project. This file omits participants, designs and project metadata. Use **Export application** after applying to keep the [complete project](studio-projects.md).
- **Discard edits** removes the separate checkpoint for this version and returns to the applied code.

## What survives a reload

The editor keeps the latest eligible typed rules in session storage. Reopen the same project version and network in the same tab. The editor rebuilds the formatted source and checks it again. A recovered edit still needs explicit application. Whitespace, cursor position and editor undo history stay in the open editor.

Save the underlying project before editing. An unsaved base or a regenerated example can change on reload, leaving the checkpoint unmatched. Export paths before closing the tab, clearing browser storage or changing versions. The browser may deny storage or run out of space. The editor reports this and still allows export of eligible rules.

Use public names and conditions only. Never enter private keys, recovery words, preimages, passwords or signatures. Short public labels can appear in the checkpoint. Unknown fields, malformed JSON, uncompiled changes, long or suspicious labels, new hashes and successor locks stay in memory. If the editor displays a warning, reloading may reopen an earlier eligible edit. Existing hash and successor conditions are linked by position to the exact original project. The checkpoint does not duplicate those values, raw source, participant data or witness inputs. The checksum detects accidental changes and does not establish authorship.

## Raw scripts and Build

In Code, choose **Raw script** and then **Suggest** to inspect assembly instructions. Use the same control to dismiss the list. Ctrl or Cmd with Space opens suggestions at the caret. Arrow keys move through the list, Enter inserts and Escape closes it. Raw hex shows its byte count and disables assembly suggestions.

In Build, an opcode library click appends a complete instruction. The library preserves existing formatting and comments. The editor refuses to append into a pasted SilverScript contract or incomplete hex push. Use the browser undo command to undo an insertion in a supported browser. Assembly checks bytes locally. It does not show that a particular spend will succeed.

## Reproduce the checks

Use a local frontend build, synthetic fixtures and installed Playwright engines. Run these commands in the frontend directory in an isolated environment.

```sh
npx --no-install vitest run src/lib/pathRecovery.test.js src/lib/pathsSource.test.js
node scripts/check-build-workspace.mjs
BROWSERS="chromium firefox webkit" WIDTHS="320 1440" node scripts/check-path-recovery.mjs
```

The browser check uses local static assets and intercepted requests. It covers undo, redo, export contents, invalid input, reload, review and test invalidation, pause, first save and transfer of the checkpoint to the saved project, Test, a second reload, discard, keyboard application, raw suggestions and hex byte counts. The Build check also measures editor and library geometry after compilation and exercises refused appends. Narrow viewports use emulated touch. No wallet or live transaction is required.
