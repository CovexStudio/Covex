import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's
// node env); mock it exactly like the other page tests do.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', canSignCovenant: false, covenantSignReason: null, signCovenantDeploy: vi.fn() }),
  getCurrentNetwork: () => 'mainnet',
}));

const { default: Sandbox, OraclePanel } = await import('../Sandbox.jsx');
const { default: SilverTerminal } = await import('../../components/SilverTerminal.jsx');

const TERMINAL_SRC = readFileSync(new URL('../../components/SilverTerminal.jsx', import.meta.url), 'utf8');
const BAR_SRC = readFileSync(new URL('../../components/TerminalBar.jsx', import.meta.url), 'utf8');
const REFERENCE_SRC = readFileSync(new URL('../../components/SilverReference.jsx', import.meta.url), 'utf8');
const SANDBOX_SRC = readFileSync(new URL('../Sandbox.jsx', import.meta.url), 'utf8');
const RAIL_SRC = readFileSync(new URL('../../components/BuildStepsRail.jsx', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

const render = (el, path = '/') => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>,
);
const pageHtml = render(<Sandbox />);

/** The reference panel's code and copy, with its explanatory comments removed. */
function referenceContent() {
  return REFERENCE_SRC.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
}

describe('the Build page still starts as one empty editor', () => {
  it('states compiler and lock limits without naming closed product events', () => {
    expect(SANDBOX_SRC).toContain('Pay one named key and two-key escrow are locks on Fund. A pay list and a refreshing lock stay closed until those locks are prepared.');
    expect(SANDBOX_SRC).not.toContain('A thousand people join the draw');
    expect(SANDBOX_SRC).not.toContain('An eight-ticket roster stays on its own page');
    expect(SANDBOX_SRC).not.toContain('The script keeps two percent for the founder.');
    expect(SANDBOX_SRC).not.toContain('A pay list of up to eight keys can be deployed.');
    expect(SANDBOX_SRC).not.toContain('A prediction roster');
    // The single visible heading now belongs to StudioLanding. The browser
    // suite checks its text, uniqueness and position above the workbench.
    expect(pageHtml).not.toContain('<h1');
    expect(pageHtml).toContain('aria-label="Build workspace"');
    expect(pageHtml).not.toContain('aria-label="Insert a first rule"');
    expect(pageHtml).not.toContain('Start with a rule');
    expect(pageHtml).not.toContain('Design the interface first');
    expect(pageHtml).not.toContain('id="add-a-rule"');
    expect(pageHtml).toContain('aria-label="Source languages"');
    expect(pageHtml).toContain('data-testid="build-editor-input"');
    expect(pageHtml).toContain('href="/design"');
    expect(SANDBOX_SRC).not.toContain('Covex gives it a live interface');
    expect(SANDBOX_SRC).not.toContain('Start in the editor');
    expect(SANDBOX_SRC).not.toContain('A compiled script on this page does not fund.');
    expect(SANDBOX_SRC).not.toContain('Write the covenant, add a rule under the editor, then compile and fund.');
    expect(SANDBOX_SRC).toContain('className="bd-bar"');
  });

  it('opens with nothing expanded: no reference body, no calculator, no parameters', () => {
    // The owner directive is that a visitor lands on ONE clean workspace. Each
    // thing added beside the editor is closed until asked for, so "more
    // practical" never became "more crowded".
    expect(pageHtml).toContain('Language reference');
    //...but none of its snippet bodies are on the page yet
    expect(pageHtml).not.toContain('The shape of a covenant');
    expect(pageHtml).not.toContain('Every snippet here compiles');
    // Conversion is available within a supported opcode only.
    expect(SANDBOX_SRC).toMatch(/<OpcodeCatalog[^;]+ author=/);
    expect(SANDBOX_SRC).not.toContain('DaaCalculator');
    expect(pageHtml).not.toContain('Convert a moment to a DAA score');
    expect(pageHtml).not.toContain('Enter a moment to convert');
    // and an empty buffer declares no contract, so no Parameters panel
    expect(pageHtml).not.toContain('PARAMETERS');
    expect(pageHtml).not.toContain('Parameters');
  });

  it('keeps the editor empty, with only the placeholder teaching syntax', () => {
    const terminalHtml = render(<SilverTerminal code="" onCodeChange={() => {}} />);
    expect(terminalHtml).toContain('placeholder=');
    // the buffer itself carries nothing
    expect(terminalHtml).toMatch(/<textarea[^>]*>\s*<\/textarea>|<textarea[^>]*\/>/);
    expect(terminalHtml).not.toContain('data-opcode-catalog');
  });

  it('lists every executable opcode on the opcode lane', () => {
    const terminalHtml = render(<SilverTerminal code="" onCodeChange={() => {}} lane="script" />);
    expect(terminalHtml).toContain('data-opcode-catalog="1"');
    expect(terminalHtml).toContain('data-opcode-count="210"');
    expect(terminalHtml).toContain('data-reference-count="256"');
    expect((terminalHtml.match(/data-opcode-entry="/g) || []).length).toBe(256);
    expect(terminalHtml).toContain('data-opcode-entry="ff"');
    expect(terminalHtml).not.toContain('data-script-opcode="OpInvalidOpCode"');
    expect(terminalHtml).toContain('Five always fail when reached.');
    expect(terminalHtml).toContain('for inspection only.');
    // Declutter (t39u): the editor note no longer repeats the catalog count.
    expect(terminalHtml).not.toContain('This list is all 210.');
    expect(terminalHtml).toContain('data-script-opcode="OpCheckSig"');
    expect(terminalHtml).toContain('data-opcode-family="Logic"');
    expect(terminalHtml).toContain('data-opcode-family="Signatures"');
    expect(terminalHtml).toContain('data-opcode-family="Transaction"');
    expect(terminalHtml).not.toContain('data-logic=');
    expect(terminalHtml).not.toContain('If / else');
    expect(terminalHtml).not.toContain('Hash match');
    expect(terminalHtml).not.toContain('Push 32 bytes');
    expect((terminalHtml.match(/data-script-opcode="/g) || []).length).toBe(210);
  });

  it('fits the empty editor on a short phone and leaves taller screens alone', () => {
    // 10.5rem clipped the closing braces at 375x667. 18rem covers the nine-line
    // example at 16px. The query is max-width 639 and max-height 720, so a
    // desktop window and a 844px phone keep the old cap.
    const start = CSS.indexOf('@media (max-width: 639px) and (max-height: 720px)');
    expect(start).toBeGreaterThan(-1);
    const slice = CSS.slice(start, start + 2400);
    expect(slice).toContain('max-height: 18rem');
    expect(slice).toContain('.build-page');
    expect(slice).toContain('.build-intro');
    expect(slice).toContain('.silver-title');
    expect(slice).toContain('.silver-actions');
    expect(slice).toContain('.build-rail-sandbox');
    expect(slice).not.toContain('10.5rem');
    expect(CSS).not.toContain('10.5rem');
    expect(CSS.split('max-height: 18rem').length - 1).toBe(1);
    expect(SANDBOX_SRC).toContain('build-page max-w-[1440px]');
    expect(SANDBOX_SRC).toContain('className="bd-bar"');
    // Declutter t39u: the step counter repeated the step rail.
    expect(SANDBOX_SRC).not.toContain('of 3</span>');
    expect(SANDBOX_SRC).not.toContain('build-stage-scrim');
    expect(SANDBOX_SRC).toContain('build-rule-on');
    expect(SANDBOX_SRC).not.toContain('lg:grid-cols-3');
    // Declutter t39u: one hint line under the editor.
    expect(TERMINAL_SRC).not.toContain('The source is what you wrote. The redeem is what Kaspa will run.');
    expect(TERMINAL_SRC).toContain('Ctrl or Cmd + Enter compiles.');
    // Streamlined Build page: no duplicate intro line and no empty placeholder panel.
    expect(SANDBOX_SRC).not.toContain('Details and an interface preview appear after you compile.');
    expect(SANDBOX_SRC).not.toContain('studio-pane-empty');
    expect(TERMINAL_SRC).toContain('TerminalBar');
    expect(BAR_SRC).toContain('silver-title');
    expect(BAR_SRC).toContain('silver-actions');
    // The editor opens empty: no Vault example ships in the terminal.
    expect(TERMINAL_SRC).not.toContain('tx.outputs.length == 1');
    expect(TERMINAL_SRC).not.toContain('Use this example');
    expect(RAIL_SRC).toContain("onSandbox ? 'build-rail-sandbox' : ''");
    expect(RAIL_SRC).toContain('build-rail-row');
  });

  it('keeps the compiling and executable opcode panels rounded', () => {
    const instrument = readFileSync(new URL('../../covex-instrument.css', import.meta.url), 'utf8');
    const panel = instrument.slice(instrument.lastIndexOf('.build-opcode-panel {'));
    expect(panel.startsWith('.build-opcode-panel {')).toBe(true);
    expect(instrument).toContain('border-radius: 16px !important');
    expect(panel).toContain('padding: 1rem 1.15rem !important');
    expect(SANDBOX_SRC.match(/className="build-opcode-panel"/g)).toHaveLength(2);
  });
});

describe('the reference is reference material, not a template catalog', () => {
  it('never writes to the editor: it takes no callback and calls none', () => {
    // The distinction the directive draws is between reference material and a
    // pre-filled buffer. A panel that can only COPY cannot fill a buffer, so
    // this is the property to pin rather than the wording of a heading.
    expect(REFERENCE_SRC).not.toMatch(/onCodeChange|onInsert|setCode|onChange=\{/);
    expect(SANDBOX_SRC).toMatch(/<SilverReference\s*\/>/);
    // it is given nothing to write with
    expect(SANDBOX_SRC).not.toMatch(/<SilverReference[^/>]+=/);
  });

  it('offers copying, and says so', () => {
    // Pinned to the canonical helper rather than a raw clipboard call. Not a weakening:
    // the property graded is "the panel COPIES, it never writes to the editor", and
    // copyToClipboard grades that more tightly than writeText did, because it is also the
    // only form that reports whether the copy actually happened.
    expect(REFERENCE_SRC).toMatch(/copyToClipboard/);
    expect(REFERENCE_SRC).toMatch(/nothing\s*\n?\s*on this panel writes to your source/);
  });

  it('carries no covenant templates, only language constructs', () => {
    // The catalog that was removed offered things to DEPLOY. Nothing the panel
    // RENDERS may present itself as one. Comments are excluded because the file
    // header explains what this panel is not, and has to name it to do so.
    for (const banned of ['Escrow', 'escrow', 'Deploy this', 'template', 'Template']) {
      expect(referenceContent(), banned).not.toContain(banned);
    }
  });

  it('ships only snippets the compile ROUTE will accept, not just ones silverc likes', () => {
    // POST /api/compile sends a source to silverc only when it carries a pragma, or BOTH
    // a `contract <Name>(` line and an entry/function line (compiler.rs
    // is_silverscript_source). Anything else goes to the DSL parser, which fails it with
    // no compiler_message, so the editor shows no diagnostic and no Go to line: a dead
    // end that reads as the reader's own fault. Two snippets here were bare `entry`
    // fragments that did exactly that, because they were VERIFIED as whole contract files
    // and then SHIPPED as fragments.
    const codes = [...REFERENCE_SRC.matchAll(/code: `([\s\S]*?)`,/g)].map((m) => m[1]);
    // Non-vacuity: a regex that stops matching must fail here, not pass on an empty set.
    expect(codes.length).toBe(7);
    const byPragma = /^\s*pragma\s+silverscript\b/m;
    const byContract = /^\s*contract\s+\w+\s*\(/m;
    const byEntry = /^\s*(?:entry|function)\s+\w+\s*\(/m;
    for (const code of codes) {
      const routed = byPragma.test(code) || (byContract.test(code) && byEntry.test(code));
      expect(routed, `would reach the DSL parser, not silverc: ${code.slice(0, 40)}`).toBe(true);
    }
  });

  it('shows the spellings the INSTALLED compiler accepts, not the retired ones', () => {
    // This test used to forbid `this.ageDaa` and `tx.daa`, because the box ran a silverc
    // predating v1-rc1 and those were the spellings it did NOT have. The box was upgraded
    // to v1.0.0 on 2026-09-11, so the pair has swapped: `this.age` and `tx.locktime` are
    // now the ones that fail, verified against the live compiler that day
    // ("undefined identifier: this" and "unsupported feature: field access on transaction
    // introspection"). A reference showing either would be wrong for every reader.
    //
    // This panel is therefore COUPLED to the installed binary, in both directions. If
    // silverc is ever rolled back, this list swaps again and snippets 6 and 7 have to go.
    const content = REFERENCE_SRC.split('\n')
      .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
      .join('\n');
    for (const retired of ['this.age ', 'tx.locktime']) {
      expect(content, retired).not.toContain(retired);
    }
    // Non-vacuity: the CURRENT spellings must actually be present, or this passes by
    // grading a panel that shows no timelock at all.
    expect(content).toContain('this.ageDaa');
    expect(content).toContain('tx.daa');
  });
});

describe('the editor can compile a contract that takes parameters', () => {
  it('sends constructor_args, which is what made parameterised contracts compilable', () => {
    // Before this the editor POSTed {source} alone, so `contract Vault(pubkey
    // owner)` answered "declares 1 constructor parameter(s) but 0 were supplied"
    // and could not be compiled here by any route.
    expect(TERMINAL_SRC).toMatch(/constructor_args/);
    expect(TERMINAL_SRC).toMatch(/buildConstructorArgs/);
    expect(TERMINAL_SRC).toMatch(/parseContractSignature/);
  });

  it('tries both argument dialects rather than pinning one compiler', () => {
    // Pinning either spelling would break the moment the box's silverc moves.
    expect(TERMINAL_SRC).toMatch(/DIALECTS/);
    expect(TERMINAL_SRC).toMatch(/isDialectRejection/);
  });

  it('does not retry a real compile error, which would only fail twice', () => {
    expect(TERMINAL_SRC).toMatch(/if \(!isDialectRejection\(d\.compiler_message\)\) break;/);
  });

  it('shows an unsigned plan after a SilverScript compile and hides it when the source moves', () => {
    expect(TERMINAL_SRC).toContain('UnsignedLoopPanel');
    expect(TERMINAL_SRC).toContain('STALE_PLAN_REASON');
    expect(TERMINAL_SRC).toContain("result.language === 'silverscript' || result.language === 'continuation'");
  });

  it('offers the keyboard shortcut every code surface has', () => {
    expect(TERMINAL_SRC).toMatch(/ctrlKey \|\| e\.metaKey/);
    expect(TERMINAL_SRC).toMatch(/e\.key === 'Enter'/);
  });

  it('takes the author to the line the compiler named, and BRINGS IT INTO VIEW', () => {
    expect(TERMINAL_SRC).toMatch(/diagnosticLine/);
    expect(TERMINAL_SRC).toMatch(/Go to line/);
    // This used to assert only that setSelectionRange appeared somewhere in the file,
    // which passed on code that selected the line and scrolled nothing. The textarea
    // spans the whole scrollport, so focusing it resolves to no scroll: past about
    // line 31 the button visibly did nothing. Grade the BODY of jumpToLine, not the
    // file, or a scrollTop written anywhere else turns this green again.
    const body = /const jumpToLine = \(line\) => \{([\s\S]*?)\n {2}\};/.exec(TERMINAL_SRC);
    expect(body, 'jumpToLine must exist to be graded').not.toBeNull();
    expect(body[1]).toMatch(/setSelectionRange/);
    expect(body[1]).toMatch(/scrollTop\s*=/);
  });
});

describe('the highlight overlay cannot drift from the textarea', () => {
  it('drives BOTH boxes from one class, so no metric can be set on only one', () => {
    // The overlay works only while the <pre> and the <textarea> lay text out
    // identically. A font size or padding applied to one and not the other
    // moves every glyph and the colours stop matching the code.
    // The floor is min-height on the pre only. The textarea is absolute and
    // covers that pre, so a height floor does not move a glyph.
    const preClass = /className="silver-code silver-editor-floor"/.test(TERMINAL_SRC);
    const taClass = /className="silver-code absolute inset-0/.test(TERMINAL_SRC);
    expect(preClass && taClass).toBe(true);
  });

  it('defines every layout-affecting metric once, in that class', () => {
    const rule = /\.silver-code\s*\{([^}]*)\}/.exec(CSS);
    expect(rule, '.silver-code must exist in index.css').not.toBeNull();
    for (const metric of ['font-family', 'font-size', 'line-height', 'padding', 'letter-spacing', 'tab-size', 'white-space']) {
      expect(rule[1], metric).toContain(metric);
    }
    // `pre` on both is what removes the wrapping algorithm as a source of drift
    expect(rule[1]).toMatch(/white-space:\s*pre\s*;/);
  });

  it('makes the textarea text transparent so the colours below show through', () => {
    expect(TERMINAL_SRC).toMatch(/text-transparent/);
    expect(TERMINAL_SRC).toMatch(/caret-kaspa-green/);
    // and hides the textarea's own placeholder, or it would print over the
    // overlay's copy of it
    expect(TERMINAL_SRC).toMatch(/placeholder:text-transparent/);
  });

  it('scrolls one box, not two, so there is no scroll position to synchronise', () => {
    // The previous editor kept a gutter ref and an onScroll handler to copy
    // scrollTop across. One scroll container removes the failure mode entirely.
    expect(TERMINAL_SRC).not.toMatch(/onScroll/);
    expect(TERMINAL_SRC).not.toMatch(/gutterRef/);
    expect(TERMINAL_SRC).toMatch(/silver-scroll/);
    // One code well. A line-number column is not part of this editor.
    expect(TERMINAL_SRC).not.toMatch(/silver-gutter/);
  });

  // WCAG AA for the editor's own syntax colours, measured rather than eyeballed.
  // Three values were below the 4.5:1 body-text floor before 2026-09-11: the dark comment
  // grey (3.61), the light comment grey (3.37) and the light builtin amber (4.48). The
  // comment class matters most of the three, because the empty editor's entire instruction
  // prints in it. This is 13px text, so the large-text exemption does not apply.
  it('holds every token colour at WCAG AA against the ground it is painted on', () => {
    const relLum = (hex) => {
      const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a, b) => {
      const [hi, lo] = [relLum(a), relLum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    // The grounds the editor actually paints: the dark well, and --lm-surface-solid in light.
    const DARK = '#080b12';
    const LIGHT = '#fafaf5';
    let graded = 0;
    for (const tok of ['sv-comment', 'sv-keyword', 'sv-type', 'sv-builtin', 'sv-string', 'sv-number']) {
      // Multiline mode, so the rule must start its own line: that is what keeps the
      // `.light.sv-comment` override from being read as the base `.sv-comment` value.
      const dark = new RegExp(String.raw`^\.${tok}\s*\{[^}]*?color:\s*(#[0-9a-fA-F]{6})`, 'm').exec(CSS);
      const light = new RegExp(String.raw`\.light\s+\.${tok}\s*\{[^}]*?color:\s*(#[0-9a-fA-F]{6})`).exec(CSS);
      expect(dark, `${tok} dark hex`).not.toBeNull();
      expect(light, `${tok} light hex`).not.toBeNull();
      expect(ratio(dark[1], DARK), `${tok} on the dark well (${dark[1]})`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(light[1], LIGHT), `${tok} on the light well (${light[1]})`).toBeGreaterThanOrEqual(4.5);
      graded += 2;
    }
    // Non-vacuity: a regex that quietly stops matching must fail here, not pass on an
    // empty set. the check rule.
    expect(graded).toBe(12);
  });

  it('gives every token colour a light-mode pair', () => {
    // index.css carries blanket light-mode rules that have flattened brand
    // colours to an unreadable wash before (see the switch note). Each token
    // class must state its own light value rather than inherit one.
    for (const cls of ['sv-comment', 'sv-keyword', 'sv-type', 'sv-builtin', 'sv-string', 'sv-number']) {
      expect(CSS, cls).toMatch(new RegExp(`\\.${cls}\\s*\\{[^}]*color:`));
      expect(CSS, `light .${cls}`).toMatch(new RegExp(`\\.light\\s+\\.${cls}\\s*\\{[^}]*color:`));
    }
  });
});

describe('the outcome-provider caveat is still on the page in full', () => {
  it('keeps the complete enforcement caveat with the provider switch', () => {
    expect(pageHtml).toContain('Add Oracle');
    for (const sentence of [
      'Provider public keys',
      'The DSL parser reads the resolution mode and first key line',
      'These source comments add no signature checks to the compiled script',
      'do not choose or alter the',
      'exact RedeemKind and redeem script',
      'configured provider signature',
      'committed outcome hashes',
      'or neither',
      'off-chain metadata declaration',
      'Inspect the emitted script before funding',
    ]) {
      expect(render(<OraclePanel embedded source="" language="silverscript" />), sentence).toContain(sentence);
    }
    expect(pageHtml).not.toMatch(/deployed covenant kinds available today commit to a single resolver key/i);
  });
});

function pressedLockLabel(html) {
  const section = html.split('Release condition').slice(1).join('Release condition');
  const match = section.match(/aria-pressed="true"[^>]*>\s*([^<]+)/);
  return match ? match[1].trim() : '';
}

describe('the logic phase opens the script step', () => {
  it('opens the code terminal even when an old link specifies a kind', () => {
    const logic = render(<Sandbox />, '/sandbox?phase=logic');
    expect(logic).not.toContain('Step 1 of 3');
    expect(logic).toContain('data-work-view="script"');
    const both = render(<Sandbox />, '/sandbox?phase=logic&kind=timelock');
    expect(both).not.toContain('Step 3 of 3');
    // Build has no built-in locks, so a kind in the link opens nothing.
    expect(pressedLockLabel(both)).toBe('');
    const plain = render(<Sandbox />, '/sandbox');
    expect(plain).not.toContain('Step 1 of 3');
    expect(plain).toContain('data-work-view="script"');
    expect(plain).not.toContain('Start in the editor');
  });
});

describe('Build has no built-in locks', () => {
  it('opens no ready made lock, with or without a kind in the link', () => {
    expect(pageHtml).not.toContain('Or fund a built-in lock');
    expect(pressedLockLabel(pageHtml)).toBe('');
    for (const k of ['timelock', 'rcsv', 'hashlock', 'singlesig']) {
      const html = render(<Sandbox />, `/sandbox?kind=${k}`);
      expect(html).not.toContain('Or fund a built-in lock');
      expect(pressedLockLabel(html)).toBe('');
    }
  });
});

describe('Build rule navigation before the first editor frame', () => {
  it('prepares the requested rule on first render and leaves required values empty', () => {
    const seeded = render(<Sandbox />, '/build?phase=logic&rule=signature');
    expect(seeded).toContain('data-added-rule="signature"');
    expect(seeded).toContain('checkSig(');
    const required = render(<Sandbox />, '/build?rule=blake2b');
    expect(required).toContain('class="rule-required"');
    expect(required).not.toContain('data-added-rule=');
  });

  it('keeps disabled links, Argent and the creator’s existing project out of rule seeding', () => {
    for (const search of ['rule=ticket-draw','rule=groth16-byte','rule=unknown','compiler=argent&rule=signature']) {
      const html = render(<Sandbox />, '/build?' + search);
      expect(html).not.toContain('data-added-rule=');
      expect(html).not.toContain('class="rule-required"');
    }
    const project = { id:'local', active:'silverscript', buffers:{silverscript:'// handwritten',argent:'',script:''} };
    const html = render(<Sandbox sourceProject={project} />, '/build?rule=signature');
    expect(html).toContain('// handwritten');
    expect(html).not.toContain('data-added-rule=');
  });
});
