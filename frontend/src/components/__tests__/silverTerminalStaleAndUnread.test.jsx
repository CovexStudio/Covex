import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { parseContractSignature } from '../../lib/silverContract.js';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', canSignCovenant: false, covenantSignReason: null, signCovenantDeploy: vi.fn() }),
  getCurrentNetwork: () => 'mainnet',
}));

const { default: SilverTerminal } = await import('../SilverTerminal.jsx');
const SRC = readFileSync(new URL('../SilverTerminal.jsx', import.meta.url), 'utf8');

const render = (code) => renderToStaticMarkup(
  <MemoryRouter><SilverTerminal code={code} onCodeChange={() => {}} /></MemoryRouter>
);

// A parameter list this editor cannot split into a type and a name. The backend
// counts the SAME list by splitting on commas (silverscript_constructor_arity) and
// calls it arity 2, so the two readers genuinely disagree about this source.
const UNREADABLE = `pragma silverscript ^0.1.0;

contract Vault(int limit, pubkey) {
    entry spend() {
    }
}
`;

describe('a parameter the editor cannot read is said out loud', () => {
  it('parses to no parameters AND reports which one it could not read', () => {
    expect(parseContractSignature(UNREADABLE)).toEqual({
      name: 'Vault',
      params: [],
      unparsed: 'pubkey',
    });
  });

  it('names the unreadable parameter on the page', () => {
    const html = render(UNREADABLE);
    expect(html).toContain('could not read');
    expect(html).toContain('pubkey');
  });

  it('never renders the chip as "Vault()", which means "declares none"', () => {
    // The defect: one unsplittable parameter dropped ALL of them, and the title
    // then claimed the contract declared none. The contract name stays, and the
    // unread parameter is named in the sentence under the editor.
    const html = render(UNREADABLE);
    expect(html).toContain('Vault');
    expect(html).toContain('could not read');
    expect(html).toContain('pubkey');
    expect(html).not.toMatch(/Vault<span[^>]*>\(\)<\/span>/);
    expect(html).not.toContain('params)');
  });

  it('names the contract when every parameter is readable, without a param count', () => {
    const html = render('contract Vault(int limit, pubkey owner) {\n    entry spend() {\n    }\n}\n');
    expect(html).toContain('Vault');
    expect(html).toContain('limit');
    expect(html).toContain('owner');
    expect(html).not.toContain('params)');
    expect(html).not.toContain('parameters unread');
  });
});

describe('a compile result is tied to the source it was compiled from', () => {
  it('stamps the source at the top of compile(), once, not per branch', () => {
    // postCompile builds its body from the same `code` closure, so a single stamp
    // at the top is exactly the source every terminal state of that run describes.
    // Stamping per branch would let one path record a different source than it sent.
    expect(SRC).toMatch(/setCompiledFor\(code\);/);
    const compileStart = SRC.indexOf('const compile = async () => {');
    const compileEnd = SRC.indexOf('const jumpToLine', compileStart);
    const body = SRC.slice(compileStart, compileEnd);
    const stamp = body.indexOf('setCompiledFor(code);');
    const firstAwait = body.indexOf('await postCompile');
    expect(compileStart).toBeGreaterThan(-1);
    expect(stamp).toBeGreaterThan(-1);
    expect(firstAwait).toBeGreaterThan(stamp);
  });

  it('derives staleness by comparing the buffer with that stamp', () => {
    expect(SRC).toContain('compiledFor !== null && (code !== compiledFor || changedArgs)');
    expect(SRC).toContain('args !== compiledArgs');
    expect(SRC).toContain('setCompiledArgs(args)');
    expect(SRC).toContain('saved.lane !== lane || saved.code !== code');
    expect(SRC).toContain('[compiledArgs, setCompiledArgs] = useState(initial?.args ?? null)');
    expect(SRC).toContain('[args, setArgs] = useState(initial?.args ?? {})');
  });

  it('clears the stamp when the editor is cleared', () => {
    // Otherwise clearing to an empty buffer leaves a result marked stale forever
    // instead of simply gone.
    expect(SRC).toMatch(/setCompiledFor\(null\)/);
  });

  it('opens an empty buffer with no example button and nothing put in the buffer', () => {
    const html = render('');
    expect(html).not.toContain('Use this example');
    expect(html).not.toContain('data-use-example');
    expect(html).not.toContain('>Example<');
    expect(html).not.toContain('Empty');
    // Declutter (t39u): the empty-editor hint lines were merged; the placeholder teaches syntax.
    expect(html).not.toContain('The editor starts empty');
    expect(html).toContain('placeholder=');
    expect(html.split('Compile</button>').length - 1).toBe(1);
    expect(html).not.toContain('1 line');
    expect(html).not.toContain('silver-gutter');
    expect(SRC).not.toContain('guideCount');
    expect(SRC).toContain('Write the script here.');
    // No example script is ever put in the editor.
    expect(SRC).not.toContain('KASPA_SCRIPT_EXAMPLE');
    expect(SRC).not.toContain('PLACEHOLDER');
    expect(SRC).not.toContain('tx.outputs.length == 1');
  });

  it('hides the entire obsolete artifact and keeps the current enforcement note at full contrast', () => {
    expect(SRC).toContain('{result && !stale && (');
    expect(SRC).toContain('onCompiled(stale ? { result: null, compiledFor, error: null, deploy: null, stale: true }');
    const note = SRC.indexOf('These bytes are a redeem script');
    expect(note).toBeGreaterThan(-1);
    const around = SRC.slice(note - 600, note);
    expect(around).not.toMatch(/opacity-\d/);
  });

  it('renders no jump control for a line the source no longer has', () => {
    // The compiler named line 47; the author then deleted half the file. A button
    // that silently does nothing is worse than no button.
    expect(SRC).toMatch(/badLine !== null && lineRange\(code, badLine\) \? \(/);
  });
});
