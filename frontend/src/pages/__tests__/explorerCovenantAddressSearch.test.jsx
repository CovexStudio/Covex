import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isScriptAddress } from '../../lib/covenantId.js';

// THE ONE ADDRESS THE EXPLORER HANDS OUT WAS THE ONE ADDRESS IT COULD NOT FIND.
//
// Measured on the live site: the copy button on the first explorer card (LOCKED NOW
// 125,558,932.28 KAS, ACTIVE) put
// kaspa:ppwn9mz7ht2p8w8mqtafvuw0sslqff7svk0e5j5vterutxwd3gmygnqdrppm5 on the
// clipboard. Pasting it into the search box on the same screen issued
// GET /api/covenants?network=mainnet&creator=kaspa:ppwn9mz7ht2p8w...&limit=200,
// total 0, and the panel read:
//
//   No Results
//   No covenants found for wallet: kaspa:ppwn9mz7ht2p...drppm5
//   Search instead by an address, a .kas name, a category
//
// Both halves of that were wrong. The string is not a wallet, it is the covenant's
// own P2SH address, and the advice recommended the very thing that had just been
// done. The zero was structural, not bad luck: creator= matches creator_addr, which
// the indexer only ever fills with a P2PK wallet (backend crawler_creator_addr
// records "" for anything else, because a script address is not a deployer). The
// same covenant searched by txid resolved immediately.
//
// The address lives in the `address` column, which the list endpoint's q= already
// searches, so a script address now routes there. isScriptAddress's own behaviour is
// covered in lib/__tests__/covenantId.test.js; the repo has no jsdom (see
// frontend/package.json), so the wiring is pinned at the source instead of clicked.

const EXPLORER = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');

// Verbatim from the clipboard, and a wallet address for the other side of the fork.
const COVENANT_ADDR = 'kaspa:ppwn9mz7ht2p8w8mqtafvuw0sslqff7svk0e5j5vterutxwd3gmygnqdrppm5';
const WALLET_ADDR = 'kaspa:qwdv6p9m3x2c7v8b4n5k6j7h8g9f0d1s2a3z4x5c6v7b8n9m0jrhjs5s8e';

describe('a covenant address pasted from a card is searched as a covenant', () => {
  it('tells the two kinds of address apart before dispatching', () => {
    // The import is pinned with the call because these two lines sit 670 apart and a
    // concurrent edit to this file has already dropped one of them once. Nothing else
    // here would notice: the discriminator is only read inside handleSearch, so a
    // missing import is a ReferenceError on the first search rather than a build error.
    expect(EXPLORER).toMatch(/import \{[^}]*\bisScriptAddress\b[^}]*\} from '\.\.\/lib\/covenantId\.js';/);
    expect(EXPLORER).toMatch(/const isCovenantAddr = isWalletAddr && isScriptAddress\(q\);/);
    // The fork is real for the exact strings the two buttons produce.
    expect(isScriptAddress(COVENANT_ADDR)).toBe(true);
    expect(isScriptAddress(WALLET_ADDR)).toBe(false);
  });

  it('sends a script address at the address column, never at creator=', () => {
    // The creator query is the whole defect: it cannot match a script address, so it
    // must not be what a script address reaches. The branch order is load-bearing,
    // because both predicates are true for a covenant address.
    expect(EXPLORER).toMatch(/\} else if \(isCovenantAddr\) \{\s*\n\s*runKeywordSearch\(q, \{ scriptAddress: true \}\);\s*\n\s*\} else if \(isWalletAddr\) \{\s*\n\s*runWalletSearch\(q, net\);/);
    // Exactly one place still queries creator=, and only a wallet reaches it.
    expect(EXPLORER.match(/creator=\$\{encodeURIComponent/g) || []).toHaveLength(1);
  });

  it('keeps the wallet path for a real wallet address', () => {
    // The fix must not cost the creator search: a kaspa:q... paste still lists every
    // covenant that address deployed.
    expect(EXPLORER).toMatch(/runWalletSearch\(q, net\);/);
    // A .k name resolves through the same /resolve route, then the same wallet
    // search. It must not add a second creator= query of its own.
    expect(EXPLORER).toMatch(/classifyDotk\(q\)/);
    expect(EXPLORER).toMatch(/const isKasName = q\.toLowerCase\(\)\.endsWith\('\.kas'\) && q\.length > 4;/);
    expect(EXPLORER).toMatch(/const runWalletSearch = useCallback\(\(addr, net\) => \{/);
  });

  it('never routes an address into the txid branch', () => {
    // looksLikeCovenantId is true for ANY string containing ':', so both address
    // shapes have to be ruled out first or the covenant address would be looked up as
    // an outpoint id and 404 twice.
    expect(EXPLORER).toMatch(/const isTxId = !isWalletAddr && looksLikeCovenantId\(q\);/);
  });
});

describe('a miss on a covenant address says what actually missed', () => {
  it('does not call a script address a wallet', () => {
    expect(EXPLORER).toMatch(/if \(scriptAddress\) setSearchError\(`No covenant indexed at address: \$\{truncMiddle\(term, 18, 6\)\}`\);/);
    // The wallet sentence survives, for the search that genuinely is about a wallet.
    expect(EXPLORER).toMatch(/No covenants found for wallet: /);
  });

  it('carries the flag from the dispatch to the message', () => {
    // A dead parameter would leave the keyword sentence ("No covenants match ...") on
    // a covenant address, which is a second wrong answer wearing different words.
    expect(EXPLORER).toMatch(/const runKeywordSearch = \(term, \{ idFallback = false, scriptAddress = false \} = \{\}\) =>/);
  });
});
