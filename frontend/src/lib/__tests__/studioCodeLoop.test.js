import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CODE_FRAME_SANDBOX, BLANK_CODE, buildCodeDocument, sdkLocks, validateSdkMessage, transpileScript } from '../studioCode.js';
import { estimateRequestMass, TX_MASS_LIMIT, validateWalletRequest, lockEntryModel, entryLogic } from '../studioEntries.js';
import { validateButtonLabel, BLOCKED_BUTTON_LABELS } from '../studioLabels.js';
import { cleanCanvasCode, canvasLayoutFile, readCanvasLayoutFile, cleanCovenantList } from '../studioCanvas.js';
import { studioLockOptions, setStudioLockNames } from '../studioTools.jsx';
import { studioSources } from '../studioEntries.js';
import { saveExternalClaimPage, saveScriptPage } from '../covenantPage.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const editorSrc = read('../../components/StudioCodeEditor.jsx');
const canvasSrc = read('../../pages/StudioCanvas.jsx');

function lock(index, entries = [{ name: 'go', args: [{ name: 'n', type: 'int' }] }]) {
  return { index, id: String(index).padStart(64, '0'), name: `L${index}`, address: '', script_hash: 'ab', redeem_bytes: 40, opcodes: ['OP_CHECKSIG'], entries: entries.map((e) => ({ ...e, logic: '' })) };
}
const model = Array.from({ length: 20 }, (_, i) => lock(i));

describe('Studio Code frame', () => {
  it('runs with allow-scripts only, never allow-same-origin', () => {
    expect(CODE_FRAME_SANDBOX).toBe('allow-scripts');
    expect(CODE_FRAME_SANDBOX).not.toMatch(/same-origin/);
    const attrs = editorSrc.match(/sandbox=("[^"]*"|\{[^}]*\})/g) || [];
    expect(attrs.length).toBeGreaterThan(0);
    expect(attrs.every((attr) => attr === 'sandbox="allow-scripts"')).toBe(true);
    expect(editorSrc).not.toMatch(/srcDoc/);
  });
  it('starts each file as a one-line comment, Markdown empty', () => {
    expect(BLANK_CODE.html.trim().split('\n')).toHaveLength(1);
    expect(BLANK_CODE.css.trim().split('\n')).toHaveLength(1);
    expect(BLANK_CODE.script.trim().split('\n')).toHaveLength(1);
    expect(BLANK_CODE.markdown).toBe('');
  });
  it('escapes closing style and script tags in the document', () => {
    const doc = buildCodeDocument({ css: 'a{}</style><b>', script: 'x="</script>"' });
    expect(doc).not.toContain('a{}</style><b>');
    expect(doc).not.toContain('x="</script>"');
  });
  it('turns TSX into a plain script and refuses imports', async () => {
    const ok = await transpileScript('const a: number = 1; covex.render(<p>{a}</p>);', 'tsx');
    expect(ok.ok).toBe(true);
    expect(ok.code).toContain('covex.h');
    const bad = await transpileScript("import x from 'y';", 'js');
    expect(bad.ok).toBe(false);
  });
});

describe('Studio SDK messages', () => {
  it('passes known kinds and refuses anything else', () => {
    expect(validateSdkMessage({ type: 'COVEX_SDK_HELLO' }, model).ok).toBe(true);
    expect(validateSdkMessage({ type: 'OTHER' }, model).ok).toBe(false);
    expect(validateSdkMessage(null, model).ok).toBe(false);
    expect(validateSdkMessage([], model).ok).toBe(false);
  });
  it('checks a wallet request against the page locks, across twenty locks', () => {
    const good = validateSdkMessage({ type: 'COVEX_SDK_REQUEST_WALLET', id: 1, request: { items: [{ lock: 0, entry: 'go', args: { n: 1 } }, { lock: 19, entry: 'go', args: {} }] } }, model);
    expect(good.ok).toBe(true);
    expect(good.items.map((i) => i.lock)).toEqual([0, 19]);
    expect(validateSdkMessage({ type: 'COVEX_SDK_REQUEST_WALLET', id: 2, request: { items: [{ lock: 20, entry: 'go' }] } }, model).ok).toBe(false);
    expect(validateSdkMessage({ type: 'COVEX_SDK_REQUEST_WALLET', id: 3, request: { items: [{ lock: 0, entry: 'nope' }] } }, model).ok).toBe(false);
    expect(validateSdkMessage({ type: 'COVEX_SDK_REQUEST_WALLET', id: 4, request: { items: [{ lock: 0, entry: 'go', args: { other: 1 } }] } }, model).ok).toBe(false);
    expect(validateSdkMessage({ type: 'COVEX_SDK_REQUEST_WALLET', id: 'x', request: { items: [{ lock: 0, entry: 'go' }] } }, model).ok).toBe(false);
  });
  it('refuses a request that carries a key, a signer, or a send flag', () => {
    for (const key of ['privateKey', 'mnemonic', 'signer', 'send', 'broadcast']) {
      expect(validateWalletRequest({ [key]: 'x', items: [{ lock: 0, entry: 'go' }] }, model).ok).toBe(false);
    }
    expect(validateWalletRequest({ items: [{ lock: 0, entry: 'go', args: { n: {} } }] }, model).ok).toBe(false);
    expect(validateWalletRequest({ items: [{ lock: 0, entry: 'go', args: { n: 'x'.repeat(5000) } }] }, model).ok).toBe(false);
  });
  it('gives the frame locks and entries only, never a plan or key', () => {
    const out = sdkLocks(model.slice(0, 2), [{ amount_kas: 1, next_output_plan: { secret: 1 } }]);
    expect(out).toHaveLength(2);
    expect(JSON.stringify(out)).not.toMatch(/plan|private|mnemonic/i);
  });
});

describe('no caps on locks and entries', () => {
  it('builds an entry model for twenty locks with forty entries each', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, name: '', entries: Array.from({ length: 40 }, (_, j) => ({ name: `e${j}`, args: [] })) }));
    const out = lockEntryModel(rows, []);
    expect(out).toHaveLength(20);
    expect(out[19].entries).toHaveLength(40);
  });
  it('lists every lock in the Lock field', () => {
    setStudioLockNames(Array.from({ length: 20 }, (_, i) => `n${i}`));
    expect(studioLockOptions()).toHaveLength(20);
    setStudioLockNames([]);
    expect(studioLockOptions()).toHaveLength(1);
  });
  it('warns on mass instead of capping', () => {
    const big = Array.from({ length: 200 }, (_, i) => lock(i));
    const items = big.map((_, i) => ({ lock: i, entry: 'go', args: {} }));
    const mass = estimateRequestMass(big, items);
    expect(mass.limit).toBe(TX_MASS_LIMIT);
    expect(mass.over).toBe(true);
    expect(estimateRequestMass(model, [{ lock: 0 }]).over).toBe(false);
  });
  it('keeps code and twenty lock ids in the layout file', () => {
    const ids = Array.from({ length: 20 }, (_, i) => String(i).padStart(2, '0').repeat(32));
    const code = { html: '<p>x</p>', css: '', script: '', markdown: '# t', scriptLang: 'tsx' };
    const out = readCanvasLayoutFile(JSON.stringify(canvasLayoutFile({ root: { props: {} }, content: [] }, ids, code)), []);
    expect(out.locks).toHaveLength(20);
    expect(out.code).toEqual(code);
    expect(cleanCanvasCode({ scriptLang: 'other', html: 3 })).toBeNull();
    const ws = { files: { 'index.html': '<!-- page -->', 'main.tsx': '// code' }, entry: 'index.html' };
    expect(cleanCanvasCode(ws)).toEqual(ws);
    const back = readCanvasLayoutFile(JSON.stringify(canvasLayoutFile({ root: { props: {} }, content: [] }, [], ws)), []);
    expect(back.code).toEqual(ws);
  });
  it('reads one entry body from the source', () => {
    expect(entryLogic('contract A() { entry go(int n) { require(n > 0); } entry b() {} }', 'go')).toBe('entry go(int n) { require(n > 0); }');
    expect(entryLogic('', 'go')).toBe('');
  });
});

describe('combined requests', () => {
  it('reads lock number and entry pairs', async () => {
    const { parseCombinedItems } = await import('../studioTools.jsx');
    expect(parseCombinedItems('1:go, 20:go\n bad, 3:x y')).toEqual([{ lock: 0, entry: 'go' }, { lock: 19, entry: 'go' }]);
  });
  it('prepares one request across twenty locks, unsigned, with a mass estimate', async () => {
    const { prepareWalletRequest } = await import('../studioEntries.js');
    const checked = validateWalletRequest({ items: model.map((_, i) => ({ lock: i, entry: 'go', args: { n: i } })) }, model);
    expect(checked.ok).toBe(true);
    const out = prepareWalletRequest(checked.items, model, []);
    expect(out.items).toHaveLength(20);
    expect(out.signed).toBe(false);
    expect(out.sendsKas).toBe(false);
    expect(out.mass.limit).toBe(TX_MASS_LIMIT);
  });
});

describe('covenants in this browser', () => {
  it('Copy page carries funded or claimed covenants, never a key, and Open reads them back', () => {
    const rows = [
      { tx: 'aa'.repeat(32), origin: 'deploy', name: 'A', redeemHex: '51', entries: [], secret: 'x', privateKey: 'y' },
      { tx: 'bb'.repeat(32), origin: '', name: 'compile only', redeemHex: '52' },
    ];
    const file = canvasLayoutFile({ root: { props: {} }, content: [] }, [], null, rows);
    expect(file.covenants).toHaveLength(1);
    expect(JSON.stringify(file)).not.toMatch(/secret|privateKey/);
    const back = readCanvasLayoutFile(JSON.stringify(file), []);
    expect(back.covenants.map((r) => r.origin)).toEqual(['deploy']);
    expect(cleanCovenantList('nope')).toEqual([]);
  });
  it('Build no longer mounts the device covenants fold; Studio holds the list with a coin read and forget', () => {
    const sandbox = read('../../pages/Sandbox.jsx');
    expect(sandbox).not.toContain('CovenantDriverPanel');
    expect(sandbox).not.toContain('Covenants on this device');
    expect(canvasSrc).toContain('readIndexedCoin({ covenantId: tx })');
    expect(canvasSrc).toContain('forgetClaimSite(tx)');
    expect(canvasSrc).toContain('studioSources()');
  });
  it('a deploy result keeps the covenant with origin deploy, and the fixture never reaches production', () => {
    const deploy = read('../../components/BuildDeploy.jsx');
    expect(deploy).toContain("origin: 'deploy'");
    expect(deploy).toContain("import.meta.env.MODE !== 'fixture'");
  });
});

describe('button labels', () => {
  it('refuses every blocked label and the banned words', () => {
    for (const label of BLOCKED_BUTTON_LABELS) expect(validateButtonLabel(label).ok).toBe(false);
    expect(validateButtonLabel('Sign And Spend').ok).toBe(false);
    expect(validateButtonLabel('Place a bet').ok).toBe(false);
    expect(validateButtonLabel('a \u2014 b').ok).toBe(false);
    expect(validateButtonLabel('').ok).toBe(false);
    expect(validateButtonLabel('Claim').ok).toBe(true);
  });
});

describe('/studio gate', () => {
  it('a compile alone does not open Studio, a claimed covenant does', () => {
    const map = new Map();
    globalThis.localStorage = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      get length() { return map.size; },
      key: (i) => [...map.keys()][i] ?? null,
    };
    expect(saveScriptPage({ source: 'contract A() { entry go() {} }', scriptHex: '51' }).ok).toBe(true);
    expect(studioSources()).toHaveLength(0);
    // R4-G2: an unverified paste is kept on the device but does not open Studio.
    expect(saveExternalClaimPage({ tx: 'ef'.repeat(32), redeemHex: '53' }).ok).toBe(true);
    expect(saveExternalClaimPage({ tx: 'cd'.repeat(32), redeemHex: '52', verified: true }).ok).toBe(true);
    expect(studioSources().map((row) => row.origin)).toEqual(['claim']);
  });
  it('opens one covenant, funded, claimed or a draft not funded yet, else one line with Build and Claim', () => {
    expect(canvasSrc).toContain('studioSources()');
    expect(canvasSrc).toContain('if (!sources.length) return <StudioGate');
    const gateSrc = read('../../components/StudioOpenGate.jsx');
    expect(gateSrc).toContain('Studio opens one covenant.');
    // buildform G6: a compiled contract can be designed before its first coin.
    expect(gateSrc).toContain('listDrafts()');
    expect(gateSrc).toContain('Drafts not funded yet');
    expect(gateSrc).toContain('to="/sandbox"');
    expect(gateSrc).toContain('to="/sandbox#claim"');
    expect(canvasSrc).toContain('<StudioOpenGate lastLockId={lastLockId} />');
  });
  it('mounts the Code workspace in the creator frame runner, wired to the entry model', () => {
    expect(canvasSrc).toContain('<CodeWorkspace');
    expect(canvasSrc).toContain('onWalletRequest={codeWalletRequest}');
    const ws = read('../../studio-code/CodeWorkspace.jsx');
    expect(ws).toContain('src={CREATOR_FRAME_SRC}');
    expect(ws).toContain('sandbox="allow-scripts"');
    expect(ws).not.toMatch(/allow-same-origin"/);
  });
  it('turns an entry into an Entry button block', () => {
    expect(canvasSrc).toContain("type: 'EntryButton'");
    expect(canvasSrc).toContain('Add button');
    expect(canvasSrc).toContain("type: 'CombinedRequest'");
    expect(canvasSrc).toContain('Logic and opcodes');
    expect(canvasSrc).toContain('drawer: CanvasDrawer');
    expect(canvasSrc).not.toMatch(/STUDIO_LOCK_CAP|of eight|eight at most/);
  });
});
