import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// THE BREAK-GLASS PAGE MUST NOT DECLARE A COVENANT MISSING BECAUSE IT GUESSED THE
// WRONG ID SHAPE.
//
// /recover?id=<id> did ONE exact-match fetch and reported "Covenant not found, or it
// has no recovery data on record" on a miss. The index stores ids in both shapes:
// verified live, /api/covenants/19af...672dd5 answered 404 while the same id with
// %3A0 answered 200 and rendered the full kit. So the page that exists for the moment
// everything else has failed was telling people their covenant did not exist.
//
// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's node
// env), so it is mocked exactly as the sibling Recover tests do.

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ isDevMode: false, devMode: null, address: '' }),
}));

const RECOVER = readFileSync(fileURLToPath(new URL('../Recover.jsx', import.meta.url)), 'utf8');

const SUFFIXED = '19af318729e54aa9da3cdac7998daa99702f8131bf8bd0a793bf608c60672dd5';

describe('the recovery lookup tries every id shape before giving up', () => {
  it('walks covenantIdCandidates instead of a single exact fetch', () => {
    // Sibling imports from the same module are allowed (covenantIdArg joined it when
    // the "Look up" button stopped passing its click event as the id); what is pinned
    // is that the candidate walk comes from lib/covenantId and is not re-implemented here.
    expect(RECOVER).toMatch(/import \{[^}]*\bcovenantIdCandidates\b[^}]*\} from '\.\.\/lib\/covenantId'/);
    expect(RECOVER).toMatch(/for \(const candidate of covenantIdCandidates\(id\)\)/);
  });

  it('only reports "not found" after every candidate has missed', () => {
    // The message must sit AFTER the loop, never inside it: reporting on the first
    // miss is the original defect with extra steps.
    const loopAt = RECOVER.indexOf('for (const candidate of covenantIdCandidates(id))');
    const notFoundAt = RECOVER.indexOf("setLookupError('Covenant not found");
    expect(loopAt).toBeGreaterThan(-1);
    expect(notFoundAt).toBeGreaterThan(loopAt);
  });
});

// A behaviour check on the real fetch sequence: the module-level `lookup` is closed
// over component state, so the sequencing contract is exercised through the same
// helper it uses, against a stubbed endpoint that mirrors the measured live answers
// (bare = 404-shaped empty body, ':0' = the real row).
describe('the candidate walk resolves the covenant the live index actually has', () => {
  let calls;
  let previousFetch;

  beforeEach(() => {
    calls = [];
    previousFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      const suffixed = String(url).includes('%3A0');
      return {
        ok: suffixed,
        json: async () => (suffixed
          ? { covenant: { tx_id: `${SUFFIXED}:0`, address: 'kaspa:qrp2sh', redeem_script_hex: '20aa' } }
          : {}),
      };
    };
  });
  afterEach(() => { globalThis.fetch = previousFetch; });

  it('asks for the bare id first and the outpoint second', async () => {
    const { covenantIdCandidates } = await import('../../lib/covenantId.js');
    const { apiUrl } = await import('../../lib/apiBase.js');
    let found = null;
    for (const candidate of covenantIdCandidates(SUFFIXED)) {
      const r = await globalThis.fetch(apiUrl(`/covenants/${encodeURIComponent(candidate)}`));
      const c = await r.json();
      if (c.covenant && c.covenant.address) { found = c.covenant; break; }
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain(SUFFIXED);
    expect(calls[0]).not.toContain('%3A0');
    expect(calls[1]).toContain('%3A0');
    // A single-shape lookup would have stopped at calls[0] and reported "not found".
    expect(found).not.toBeNull();
    expect(found.address).toBe('kaspa:qrp2sh');
  });
});
