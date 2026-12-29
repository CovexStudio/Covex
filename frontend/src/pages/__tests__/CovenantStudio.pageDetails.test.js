import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { humanCovenantName, covenantDisplayName, creatorConfig } from '../../lib/covenantName.js';

// THE STUDIO READS AND WRITES THE CREATOR'S DETAILS, NOT THE RECORD'S MACHINE FIELDS.
//
// The defect, end to end:
// GET /api/covenants/:id serializes "name" as the covenant_type verbatim
//   (backend covenant_summary_json) and "description" as the deploy-time summary, and NOTHING
//   writes a creator's saved values back to those columns. So for a Covex-deployed covenant the
//   record always reads name="p2sh-hashlock", description="Script-enforced hashlock covenant,
//   250 KAS locked".
//
// Three things followed from the Studio reading those fields anyway:
//   1. liveData.name rendered `p2sh-hashlock` into every {{name}} token in the creator's own
//      preview, while the public page rendered `Hashlock` through covenantDisplayName. The
//      preview whose entire promise is fidelity was the one surface that lied.
// 2. save() posted `name: covenant.name`, so the first Publish AFTER A RELOAD overwrote the
//      creator's real saved name with the machine id. Their page title was destroyed by
//      pressing Publish.
//   3. The "a page must have a name and description" gate tested those same machine fields,
//      which a deploy ALWAYS fills, so the gate never fired once and pages shipped titled with
//      a type slug.
//
// These tests pin the shape of the data (against the real serializer output) and then assert
// the Studio source actually routes through it.

const src = readFileSync(new URL('../CovenantStudio.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

// Exactly what the backend serves for a freshly deployed P2SH covenant: covenant_summary_json
// sets "name" to covenant_type, and submit_deploy_handler writes that type and that summary.
const freshlyDeployed = {
  tx_id: 'deadbeef',
  covenant_type: 'p2sh-hashlock',
  name: 'p2sh-hashlock',
  description: 'Script-enforced hashlock covenant, 250 KAS locked',
  custom_ui_config: { label: 'FREE', priority: 0 },
};

// The same covenant after the creator filled in Page settings. The values live in the config,
// which is the only place they are ever stored.
const named = {
  ...freshlyDeployed,
  custom_ui_config: {
    ...freshlyDeployed.custom_ui_config,
    name: 'Meridian Vault',
    description: 'A hashlocked vault that opens on the published secret.',
  },
};

describe('what counts as a creator-written detail', () => {
  it('a fresh deploy has NO human name, however full the record looks', () => {
    expect(humanCovenantName(freshlyDeployed)).toBe('');
  });

  it('the machine id never becomes the display name', () => {
    const shown = covenantDisplayName(freshlyDeployed);
    expect(shown).not.toBe('p2sh-hashlock');
    expect(shown.toLowerCase()).not.toContain('p2sh-');
    expect(shown).not.toBe('');
  });

  it('a creator-written name wins once it exists', () => {
    expect(humanCovenantName(named)).toBe('Meridian Vault');
    expect(covenantDisplayName(named)).toBe('Meridian Vault');
  });

  it('the creator description is read from the config, never from the deploy summary', () => {
    expect(creatorConfig(freshlyDeployed)?.description).toBeUndefined();
    expect(creatorConfig(named).description).toContain('hashlocked vault');
  });

  it('pasting the machine id into Page settings does not pass as a name', () => {
    const cheated = { ...freshlyDeployed, custom_ui_config: { name: 'p2sh-hashlock' } };
    expect(humanCovenantName(cheated)).toBe('');
  });
});

describe('the Studio routes through that contract', () => {
  it('the connect gate does not number itself like Lock, Interface, and Share', () => {
    expect(src).toContain('Design and publish the public page for this covenant.');
    expect(src).toContain('Page edits leave the covenant’s spending rules unchanged.');
    expect(src).not.toContain('The rail above names Lock, Interface, and Share.');
    expect(src).toContain('Use the deployer wallet');
    expect(src).toContain('Connect the wallet that deployed this covenant');
    expect(src).toContain('studio-gate-connect');
    expect(src).not.toContain("['1', connected ? 'Use the deployer wallet' : 'Connect the deployer']");
  });

  it('a short phone tightens the connect gate and sm restores the desktop stack', () => {
    expect(src).toContain('min-h-0 max-w-3xl items-start px-4 py-3 sm:min-h-[72vh] sm:items-center sm:px-6 sm:py-16');
    expect(src).toContain('studio-gate-actions mt-2 grid grid-cols-3 gap-1.5 sm:mt-3 sm:gap-2');
    expect(css).toContain('.studio-gate-actions { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; }');
    expect(src).toContain('mt-2 inline-flex min-h-11 items-center text-[14px] font-semibold text-[#49eacb] underline underline-offset-4 sm:mt-5');
    expect(src).toContain('<CovenantUnavailable studio reason={loadFailure}');
    expect(src).toContain('onRetry={() => setFetchNonce((n) => n + 1)}');
    expect(src).toContain("setLoadFailure(error?.httpStatus === 404 ? 'missing' : 'unreadable')");
    expect(src).toContain('.then(readStudioSettings)');
    expect(src).toContain('.then(readCovenantDetail)');
    expect(src).not.toContain('min-h-[72vh] max-w-3xl items-center px-4 py-16');
  });

  it('imports the shared display-name module at all', () => {
    expect(src).toContain("from '../lib/covenantName.js'");
    expect(src).toContain('covenantDisplayName');
    expect(src).toContain('humanCovenantName');
  });

  it('liveData.name is the SHARED display name, the same call the public page makes', () => {
    expect(src).toContain('name: covenantDisplayName(covenant)');
    // The old line, which put the machine id into every {{name}} token.
    expect(src).not.toContain("name: covenant.name || covenant.covenant_type");
  });

  it('publish posts the creator values, so it can never overwrite a real name', () => {
    expect(src).toContain('name: creatorName');
    expect(src).toContain('description: creatorDescription');
    expect(src).not.toContain('name: covenant?.name,');
    expect(src).not.toContain('description: covenant?.description,');
  });

  it('the validity gate is graded on creator-written details', () => {
    expect(src).toContain('const detailsComplete = !!(creatorName && creatorDescription)');
    expect(src).toContain('if (!detailsComplete)');
    // The dead gate that tested the always-populated machine fields.
    expect(src).not.toContain("!(covenant?.name || '').trim()");
  });

  it('refuses to publish an event until the covenant is compiled on Kaspa', () => {
    expect(src).toContain('covenantIsCompiled');
    expect(src).toContain('Compile this covenant first. Studio publishes a page only after the lock exists on Kaspa.');
  });

  it('a spendable covenant page gains lock actions before it goes live', () => {
    expect(src).toContain('puckHasSpendControls');
    expect(src).toContain('(kit?.tools || []).length > 0 && !puckHasSpendControls(publishedData)');
    expect(src).toContain("type: 'OpcodeActionBar'");
  });

  it('saved details are merged into custom_ui_config, where they are read back from', () => {
    expect(src).toMatch(/custom_ui_config:\s*\{\s*\.\.\.\(c\.custom_ui_config \|\| \{\}\), name: nextName, description: nextDescription, theme \}/);
  });

  it('Page settings seeds its fields from the creator values, not the record', () => {
    expect(src).toContain('useState(initialName)');
    expect(src).toContain('useState(initialDescription)');
    expect(src).not.toContain("useState(covenant?.name || '')");
  });
});

describe('unsaved work is protected', () => {
  it('the draft module is actually wired in, not just present in the tree', () => {
    expect(src).toContain("from '../lib/studioDraft.js'");
    expect(src).toContain('saveDraft(');
    expect(src).toContain('loadDraft(');
    expect(src).toContain('clearDraft(');
  });

  it('there is a browser-level guard armed by the dirty flag', () => {
    expect(src).toContain("addEventListener('beforeunload'");
    expect(src).toContain('if (!dirty) return undefined;');
  });

  it('the one in-app exit asks before discarding', () => {
    expect(src).toContain('confirmLeave');
    expect(src).toContain('e.preventDefault()');
  });

  it('a successful publish keeps edits made during signing as a draft', () => {
    expect(src).toContain('const changedWhileSaving = pageDiffers(current, publishedData)');
    expect(src).toContain('setDirty(changedWhileSaving)');
    expect(src).toContain('if (changedWhileSaving) persistDraft(current)');
    expect(src).toContain('clearDraft(id)');
  });

  it('keeps a recoverable draft and opens a fresh page empty, with no drawer of starters', () => {
    const boot = src.slice(src.indexOf('const draft = loadDraft(id)'), src.indexOf('// On-chain action log'));
    expect(boot).toContain('const recoverable = !!(draft && pageDiffers(draft.data, published))');
    expect(boot).toContain('const data = published');
    expect(boot).toContain('const sameTab = recoverable && studioSessionOpen(id)');
    expect(boot).toContain('const opened = sameTab ? draft.data : data');
    expect(boot).toContain('recoveryPendingRef.current = recoverable && !sameTab');
    expect(boot).toContain('setRecoveredDraft(recoverable && !sameTab ? draft : null)');
    expect(boot).not.toContain('freshAtLoad');
    expect(boot).not.toContain("setActiveDrawer('smart')");
    expect(src).not.toContain('buildStudioRecipe');
    expect(boot).not.toContain('kindStarterPage');
    expect(src).toContain('if (recoveryPendingRef.current) return');
  });

  it('replacing the canvas asks first', () => {
    expect(src).toContain('confirmReplaceCanvas');
    expect(src).toContain("if (!confirmReplaceCanvas('Restoring this file replaces the canvas.')) return;");
  });

  it('More can copy the page off this device, and that file is not an account', () => {
    expect(src).toContain('onCopyPage: exportStudioBackup');
    expect(src).toContain('onCopyPage={onCopyPage}');
    expect(src).toContain('data-testid="studio-copy-off-device"');
    expect(src).toContain('Copy page off this device');
    expect(src).toContain('onClick={() => { onCopyPage(); closeDrawer(); }}');
    expect(src).toContain('There is no account.');
    expect(src).toContain('never wallet keys');
  });
});

describe('the flow does not dead-end at publish', () => {
  it('publishing opens the share step rather than only firing a toast', () => {
    expect(src).toContain("setActiveDrawer('published')");
    expect(src).toContain('PublishedModal');
    expect(src).toContain('ShareEmbedModal');
  });
});

describe('the preview resolves tokens to the same strings the public page does', () => {
  const pub = readFileSync(new URL('../CovenantInteractive.jsx', import.meta.url), 'utf8');

  it('{{creator}} is truncated the same way on both surfaces', () => {
    // The Studio used a 12-char prefix while the public page used head-8 + ellipsis + last-4,
    // so a creator designed against `kaspa:qz9x8w7v6u` and visitors saw `kaspa:qz...32a1`.
    expect(src).toContain('truncMiddle(covenant.creator_addr || covenant.address');
    expect(src).not.toContain("(covenant.creator_addr || covenant.address || '').slice(0, 12)");
    // Both helpers must state the SAME rule, or they drift apart again silently.
    const rule = /s\.slice\(0, n\)\}\.\.\.\$\{s\.slice\(-4\)/;
    expect(src, 'Studio truncation rule').toMatch(rule);
    expect(pub, 'public page truncation rule').toMatch(rule);
  });

  it('both truncate at the same width, so the strings match character for character', () => {
    expect(src).toMatch(/truncMiddle\(covenant\.creator_addr \|\| covenant\.address \|\| '', 8\)/);
    expect(pub).toMatch(/TRUNC\(covenant\.creator_addr \|\| covenant\.address \|\| '', 8\)/);
  });
});

describe('Studio live pane always shows the Interface Terminal', () => {
  it('mounts SiteTerminal on the visitor preview', () => {
    expect(src).toContain("import SiteTerminal from '../components/SiteTerminal.jsx'");
    expect(src).toContain('<SiteTerminal');
    expect(src).toContain('variant="embedded"');
    expect(src).toContain('mode="preview"');
  });
});
