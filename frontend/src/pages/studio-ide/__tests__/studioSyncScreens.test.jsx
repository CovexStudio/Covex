// Static React checks. One test invokes the rendered starter handler directly.
// No effects, browser dispatch, wallet transport or real sessions are involved.
import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import StudioIDE from '../StudioIDE.jsx';
import IdeTools from '../IdeTools.jsx';
import { previewDocument } from '../localPreview.js';
import { fundedPage } from '../fundedPage.js';

const cid = 'c2'.repeat(32);
const owner = 'fixture-account';
const wallet = vi.hoisted(() => ({ address: 'fixture-account', appNetwork: 'mainnet', networkMismatch: false }));
const portals = vi.hoisted(() => vi.fn());
vi.mock('../../../components/WalletContext', () => ({ useWallet: () => wallet }));
vi.mock('react-dom', async importOriginal => ({ ...await importOriginal(), createPortal: content => { portals(content); return content; } }));
vi.mock('../fundedPage.js', async original => ({ fundedPage: vi.fn((await original()).fundedPage) }));
// Node has no DOMParser. Observe which bytes the editor submits for a
// preview, without constructing a document or executing creator code.
vi.mock('../localPreview.js', () => ({ previewDocument: vi.fn(() => ({ srcDoc: '' })) }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Object.assign(wallet, { address: owner, appNetwork: 'mainnet', networkMismatch: false });
});

function editor({ damaged = false, published = false, draft = !published, session = false, phone = false, resolving = false } = {}) {
  const values = new Map([
    ['covex:my-covenants', JSON.stringify([{ txid: '11'.repeat(32), index: 0, owner, network: 'mainnet', covenant_id: cid, contract: 'Fixture' }])],
    ['covex:studio-draft:' + cid, JSON.stringify({
      files: { 'index.html': '<p>Private working page</p>' }, owner, network: 'mainnet',
      meta: { name: 'Private draft name', summary: 'Synthetic settings' },
    })],
  ]);
  if (!draft) values.delete('covex:studio-draft:' + cid);
  if (damaged) values.set('covex:studio-draft:' + cid, '{malformed');
  if (published) {
    const [item] = JSON.parse(values.get('covex:my-covenants'));
    values.set('covex:my-covenants', JSON.stringify([{ ...item, published: published === true ? '8d'.repeat(32) : published }]));
  }
  if (resolving) values.delete('covex:my-covenants');
  if (session) values.set('covex:studio-session', JSON.stringify({ [owner]: { token: 'inert-test-session', expires: Date.now() / 1000 + 300 } }));
  const getItem = key => values.get(key) ?? null;
  const setItem = vi.fn();
  const fetch = vi.fn(() => { throw new Error('Unexpected request during initial render.'); });
  vi.stubGlobal('localStorage', { getItem, setItem, length: values.size, key: i => [...values.keys()][i] });
  vi.stubGlobal('document', { body: {} });
  if (phone) {
    vi.stubGlobal('window', { innerWidth: 375, matchMedia: () => ({ matches: true }) });
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: '16px' }));
  }
  vi.stubGlobal('fetch', fetch);
  const output = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/studio/w/' + cid]}>
      <Routes><Route path="/studio/w/:cid" element={<StudioIDE />} /></Routes>
    </MemoryRouter>,
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
  return output;
}

it('offers the saved workspace instead of presenting generated files after browser data is damaged', () => {
  const output = editor({ damaged: true, published: true });
  expect(output).toContain('Studio could not read this browser draft');
  expect(output).toContain('Find saved workspace');
  expect(output).not.toContain('Use starter files');
  expect(previewDocument).not.toHaveBeenCalled();
});

it('keeps starter files out of a published event until the owner explicitly adopts them', () => {
  const output = editor({ published: true });
  expect(output).toContain('Use starter files');
  expect(output).toContain('published page');
  expect(output).not.toContain('Show starter files');
  expect(previewDocument).not.toHaveBeenCalled();
});

function expectRecoveryOnly(output) {
  expect(output).not.toMatch(/Save to Covex|Save a version|Export ZIP|Start blank|New file|Funding transaction|Publish update|<iframe|index\.html|app\.js/i);
  expect(previewDocument).not.toHaveBeenCalled();
  expect(fundedPage).not.toHaveBeenCalled();
}

it('waits for the publication check before opening a funded covenant without a browser draft', () => {
  const output = editor({ draft: false });
  expectRecoveryOnly(output);
  expect(output).toContain('Checking for a published page');
  expect(output).not.toContain('Use starter files');
});

it('requires explicit consent before generating a replacement, and binds it to the funded covenant once', () => {
  const output = editor({ published: true });
  expectRecoveryOnly(output);
  function starterButton(node) {
    if (Array.isArray(node)) return node.map(starterButton).find(Boolean);
    if (!node?.props) return null;
    if (node.type === 'button' && node.props['data-testid'] === 'ide-files-starter') return node;
    return starterButton(node.props.children);
  }
  const button = portals.mock.calls.map(([tree]) => starterButton(tree)).find(Boolean);
  expect(button.props.disabled).toBe(false);
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('window', { confirm });
  button.props.onClick();
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('do not contain the original page'));
  expect(fundedPage).not.toHaveBeenCalled();
  button.props.onClick();
  button.props.onClick();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(fundedPage).toHaveBeenCalledTimes(1);
  expect(fundedPage.mock.calls[0][1]).toMatchObject({ covenant_id: cid, owner, published: '8d'.repeat(32) });
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(globalThis.localStorage.setItem).not.toHaveBeenCalled();
});

it.each([false, true])('offers a published preview and a single file choice without editor controls, phone=%s', phone => {
  const output = editor({ published: true, phone });
  expectRecoveryOnly(output);
  expect(output.match(/Use starter files/g)).toHaveLength(1);
  expect(output).toContain('Find saved workspace');
  expect(output).toContain('Run scripts');
  expect(output).toContain('href="/studio/c/' + '8d'.repeat(32) + '"');
});

it.each([false, true])('keeps generated files out of session recovery, published=%s', published => {
  const output = editor({ published, draft: false, session: true });
  expectRecoveryOnly(output);
  expect(output).toContain('Checking the saved workspace');
  expect(output).not.toContain('Use starter files');
  expect(output).not.toContain('inert-test-session');
});

it('does not open a local preview while the covenant identity is still unresolved', () => {
  const output = editor({ resolving: true });
  expectRecoveryOnly(output);
  expect(output).toContain('Finding your covenant');
  expect(output).not.toContain('Private draft name');
});

it('keeps the recovery view available without constructing a route for an invalid event identifier', () => {
  const output = editor({ published: 'unverified-id' });
  expectRecoveryOnly(output);
  expect(output).toContain('Find saved workspace');
  expect(output).not.toContain('/studio/c/');
  expect(output).not.toContain('Run scripts');
});

it('shows only existing draft files when a published page has a valid local copy', () => {
  const output = editor({ published: true, draft: true });
  expect(output).toContain('Save to Covex');
  expect(output).not.toContain('Use starter files');
  expect(output).not.toContain('app.js');
  expect(Object.keys(previewDocument.mock.calls[0][0])).toEqual(['index.html']);
});

it('opens an existing local draft under the matching owner without a remote save', () => {
  const output = editor();
  expect(output).toContain('Save to Covex');
  expect(output).toContain('index.html');
  expect(previewDocument.mock.calls[0][0]['index.html'].text).toBe('<p>Private working page</p>');
  expect(output).not.toContain('Changes are not saved.');
});

it.each([{ address: 'another-owner' }, { appNetwork: 'testnet' }, { networkMismatch: true }])(
  'keeps the previous draft private when the active identity changes (%o)', change => {
    Object.assign(wallet, change);
    const output = editor();
    expect(output).toContain('Connect the account and network used for this covenant.');
    expect(output).not.toContain('Private draft name');
    expect(output).not.toContain('Private working page');
    expect(output).not.toContain('Save to Covex');
    expect(previewDocument).not.toHaveBeenCalled();
  },
);

it('labels unsynced and signed-in version states without claiming a completed save', () => {
  const common = { tool: 'versions', cid, files: {}, api: {} };
  const signedOut = renderToStaticMarkup(<IdeTools {...common} />);
  expect(signedOut).toContain('Sign in');
  const signedIn = renderToStaticMarkup(<IdeTools {...common} session={{ address: owner }} />);
  expect(signedIn).toContain('Version name');
  expect(signedIn).toContain('Loading');
  expect(signedIn).not.toContain('Saved version');
});
