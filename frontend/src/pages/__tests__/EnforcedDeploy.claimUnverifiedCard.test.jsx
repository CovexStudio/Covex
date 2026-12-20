import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withSpendRecorded } from '../EnforcedDeploy.jsx';
import { enforcementSummary } from '../../lib/enforcement-copy.js';

// /claim MINTED AN "ON-CHAIN" CARD FOR A COVENANT THAT DOES NOT EXIST.
//
// Measured on the live site with no wallet connected: redeem script `deadbeef`, funding
// tx id 0000000000000000000000000000000000000000000000000000000000000000 (an all-zero
// id that cannot exist), kind and destination blank, one click on "Spend this covenant
// (non-custodial)". The page went from 2,060 chars with no session list to 3,526 chars
// carrying a card that read "Your enforced covenants (this session) / Deployed and live
// on-chain. / ON-CHAIN / P2SH: external / deploy tx: 000000000000000000000000... /
// Consensus-enforced on Kaspa / Funds are locked in the exact P2SH commitment."
//
// Three of the site's own surfaces said the opposite for that same id, at the same
// moment: GET /api/covenants/0000...0000?network=mainnet answered 404 "covenant not
// found", the card's own "View public page" link rendered "Covenant not found", and
// /recover answered "Covenant not found, or it has no recovery data on record". The
// card even outlived the mainnet non-custodial refusal that the click produced, so the
// page asserted a live covenant and refused to spend it in the same viewport.
//
// The cause was one line: interactExternal did setMine((m) => [c,...m]) at the top of
// the handler, building `c` from two unchecked text fields. The list it pushed into is
// unconditional on-chain copy, so membership has to be evidence-backed. It now is: a row for an
// external covenant comes from withSpendRecorded, on a spend a node accepted, which is
// the only evidence this browser gets that the outpoint exists AND that the pasted
// redeem script hashes to its P2SH. The same repro with tx id 1111...1111, and with a
// real explorer tx id paired with an unrelated redeem script `5187`, took the identical
// path.
//
// The repo has no jsdom (see frontend/package.json devDependencies), so the click cannot
// be dispatched here, exactly as recorded in Recover.lookupButton.test.jsx. Both halves
// are pinned instead: the handler records nothing on the session list, and the recorder
// it now defers to still shows a spend that really landed.

// Line endings are NORMALISED before any structural search. Every.jsx file in this repo is
// stored CRLF in the index, so the raw text is "\r\n  }\r\n" and the "\n  }\n" probe below
// found nothing, failing this test on the checkout rather than on the code it grades. What the
// test asserts is unchanged; it just stops depending on how git wrote the file out.
const SRC = readFileSync(
  fileURLToPath(new URL('../EnforcedDeploy.jsx', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');

// A component-level function declaration is closed by the first line that is exactly two
// spaces and a brace; every nested block inside it sits deeper.
function fnBody(name) {
  const start = SRC.indexOf(`function ${name}(`);
  expect(start, `${name} must still exist`).toBeGreaterThan(-1);
  const end = SRC.indexOf('\n  }\n', start);
  expect(end, `${name} must be closed`).toBeGreaterThan(start);
  return SRC.slice(start, end);
}

// The pasted covenant from the reproduction: nothing about it has been checked.
const UNVERIFIED = {
  tx: '0000000000000000000000000000000000000000000000000000000000000000',
  kind: 'singlesig',
  redeem_script_hex: 'deadbeef',
  p2sh: 'external',
  kas: '',
  external: true,
  spent: null,
};

describe('the /claim spend panel never lists an unverified covenant', () => {
  it('records nothing on the session list when the button is clicked', () => {
    // THE DEFECT. interactExternal built the row and listed it before a single byte had
    // been sent anywhere, so the refusal that followed could not take the card back.
    const body = fnBody('interactExternal');
    expect(body).not.toMatch(/setMine/);
    expect(body).toMatch(/redeem\(c\);/);
  });

  it('leaves no spend-success path listing a covenant behind the recorder', () => {
    // Every landed spend patches or adds through one function. A bare list update here
    // is how the unchecked row would come back in a different spelling.
    expect(SRC).not.toMatch(/setMine\(\(m\) => m\.map\(/);
    expect(SRC).toMatch(/const recordSpend = \(c, patch\) => setMine\(\(m\) => withSpendRecorded\(m, c, patch\)\);/);
  });

  it('still lists a deploy immediately, because the server broadcast that one', () => {
    // The counterweight: a deploy has a tx id the backend just put on the DAG, so its
    // card is listed at once. Losing that would be the overcorrection.
    expect(fnBody('deploy')).toMatch(/setMine\(\(m\) => \[\{/);
  });

  it('shows an external covenant once its spend has actually landed', () => {
    const rows = withSpendRecorded([], UNVERIFIED, { spent: 'aa11', nonCustodial: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].tx).toBe(UNVERIFIED.tx);
    expect(rows[0].spent).toBe('aa11');
    expect(rows[0].nonCustodial).toBe(true);
  });

  it('patches a session deploy in place instead of listing it twice', () => {
    const deployed = { tx: 'abc123', kind: 'singlesig', p2sh: 'kaspa:qq...', kas: '1.0', spent: null };
    const rows = withSpendRecorded([deployed], deployed, { spent: 'ff99' });
    expect(rows).toHaveLength(1);
    expect(rows[0].spent).toBe('ff99');
    expect(rows[0].kas).toBe('1.0');
  });

  it('does not mark a sibling outpoint or the same tx on a different network spent', () => {
    const coin = { ...UNVERIFIED, network:'mainnet', outpoint_index:1 };
    const rows = withSpendRecorded([coin, { ...coin, outpoint_index:0 }, { ...coin, network:'testnet-12' }], coin, { spent:'ff99' });
    expect(rows.map(r => r.spent)).toEqual(['ff99',coin.spent,coin.spent]);
  });

  it('distinguishes a checked submission receipt from chain confirmation', () => {
    expect(SRC).not.toContain('Deployed and live on-chain.');
    expect(SRC).toContain('Transactions submitted. Check confirmation in the explorer.');
    expect(SRC).toContain('spend submitted');
    expect(SRC).not.toContain('body.private_key_hex');
    expect(SRC).toContain('await postSubmitSigned(');
    expect(SRC).toContain('await postJointSpend(');
    expect(SRC).toMatch(/<Badge variant="on-chain" dot/);
    expect(enforcementSummary('on-chain').headline).toBe('Consensus-enforced on Kaspa');
    expect(enforcementSummary('on-chain').body).toContain('Funds are locked in the exact P2SH commitment');
  });
});
