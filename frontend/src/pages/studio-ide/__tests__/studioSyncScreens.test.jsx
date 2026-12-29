// Static React checks. Effects and browser events are deliberately outside this
// harness. No session is created and there is no wallet transport.
import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import StudioIDE from '../StudioIDE.jsx';
import IdeTools from '../IdeTools.jsx';
import { previewDocument } from '../localPreview.js';

const cid = 'c2'.repeat(32);
const owner = 'fixture-account';
const wallet = vi.hoisted(() => ({ address: 'fixture-account', appNetwork: 'mainnet', networkMismatch: false }));
vi.mock('../../../components/WalletContext', () => ({ useWallet: () => wallet }));
vi.mock('react-dom', async importOriginal => ({ ...await importOriginal(), createPortal: content => content }));
// Node has no DOMParser. Observe which bytes the editor submits for a
// preview, without constructing a document or executing creator code.
vi.mock('../localPreview.js', () => ({ previewDocument: vi.fn(() => ({ srcDoc: '' })) }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Object.assign(wallet, { address: owner, appNetwork: 'mainnet', networkMismatch: false });
});

function editor() {
  const values = new Map([
    ['covex:my-covenants', JSON.stringify([{ txid: '11'.repeat(32), index: 0, owner, network: 'mainnet', covenant_id: cid, contract: 'Fixture' }])],
    ['covex:studio-draft:' + cid, JSON.stringify({
      files: { 'index.html': '<p>Private working page</p>' }, owner, network: 'mainnet',
      meta: { name: 'Private draft name', summary: 'Synthetic settings' },
    })],
  ]);
  const getItem = key => values.get(key) ?? null;
  const setItem = vi.fn();
  const fetch = vi.fn(() => { throw new Error('Unexpected request during initial render.'); });
  vi.stubGlobal('localStorage', { getItem, setItem, length: values.size, key: i => [...values.keys()][i] });
  vi.stubGlobal('document', { body: {} });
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
