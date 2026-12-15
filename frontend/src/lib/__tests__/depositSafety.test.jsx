import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MOVER_KINDS, MOVERS_UNKNOWN, OTHERS_ADD_REFUSED, SHARED_SAFE_KINDS, TOPUPS_CLOSED_REASON,
  depositKind, depositRefusal, othersMayAdd, topupsAllowedFor, viewerIsCreator, whoCanMove,
} from '../depositSafety.js';
import { PRODUCT_DEPLOY_KINDS } from '../productDeployAvailability.js';
import { DEPLOY_LOCKS, outcomeFundClosed } from '../deployLocks.js';
import MassPlayBar from '../../components/MassPlayBar.jsx';

// Owner rule t14u. docs-drafts/NO_CREATOR_SABOTAGE.md, tests 1 to 9.
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const KEY = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
const CREATOR = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
const VISITOR = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;
// A live Conditional outcome record (f0e1daba...): claim key A and the refund key are both the creator.
const BOS_HEX = '63aa204eec9523c6';
const rec = (kind, extra = {}) => ({ redeem_kind: kind, creator_addr: CREATOR, redeem_script_hex: '', ...extra });

describe('depositSafety: who may add KAS to an existing covenant', () => {
  it('no fundable kind is shared-safe today', () => {
    expect(SHARED_SAFE_KINDS).toEqual([]);
    for (const kind of PRODUCT_DEPLOY_KINDS) {
      expect(othersMayAdd(rec(kind), VISITOR)).toBe(false);
      expect(othersMayAdd(rec(kind), '')).toBe(false);
      expect(topupsAllowedFor(rec(kind))).toBe(false);
      expect(depositRefusal(rec(kind), VISITOR)).toBe(OTHERS_ADD_REFUSED);
    }
  });

  it('the creator may add its own KAS to its own lock', () => {
    for (const kind of PRODUCT_DEPLOY_KINDS) {
      expect(othersMayAdd(rec(kind), CREATOR)).toBe(true);
      expect(depositRefusal(rec(kind), CREATOR)).toBe('');
    }
    expect(othersMayAdd(rec('htlc', { creator_addr: '', owner_addr: CREATOR }), CREATOR)).toBe(true);
  });

  it('a plain one-key rule follows the key in the script, not the record', () => {
    const keyOnly = rec('singlesig', { redeem_script_hex: `20${KEY}ac` });
    expect(viewerIsCreator(keyOnly, CREATOR)).toBe(true);
    expect(viewerIsCreator({ ...keyOnly, creator_addr: VISITOR }, VISITOR)).toBe(false);
  });

  it('fails closed on missing records, unknown kinds and crawled rows with no creator', () => {
    expect(othersMayAdd(null, CREATOR)).toBe(false);
    expect(othersMayAdd(rec('something_new'), VISITOR)).toBe(false);
    expect(othersMayAdd(rec('', { creator_addr: '' }), VISITOR)).toBe(false);
    expect(depositKind(rec('rcsv:36000'))).toBe('relative_timelock');
    expect(depositKind(rec('conditional_outcome'))).toBe('binary_oracle_select');
  });
});

describe('depositSafety: who can move these coins', () => {
  it('names the movers for every kind Build can fund, in allowed copy', () => {
    for (const kind of PRODUCT_DEPLOY_KINDS) {
      expect(MOVER_KINDS).toContain(kind);
      const line = whoCanMove(rec(kind));
      expect(line).not.toBe(MOVERS_UNKNOWN);
      expect(line).not.toMatch(BANNED);
    }
    for (const text of [OTHERS_ADD_REFUSED, TOPUPS_CLOSED_REASON, MOVERS_UNKNOWN]) expect(text).not.toMatch(BANNED);
  });

  it('says the refund key of a Conditional outcome is the creator by default', () => {
    expect(whoCanMove(rec('binary_oracle_select:120', { redeem_script_hex: BOS_HEX }))).toMatch(/refund key is the creator/);
  });

  it('reads a plain rule from the bytes when the record has no kind', () => {
    expect(whoCanMove({ redeem_script_hex: `20${KEY}ac` })).toMatch(/^Only the key that made this lock/);
    expect(whoCanMove({ redeem_script_hex: '51' })).toBe(MOVERS_UNKNOWN);
  });
});

describe('t14u wiring on the covenant page', () => {
  const page = read('../../pages/CovenantInteractive.jsx');
  const exec = page.slice(page.indexOf('const handleExecute = useCallback'), page.indexOf('// BRIDGE: creator-designed covenant UIs'));

  it('handleExecute refuses for every entry point (bar, panel, Studio blocks, creator code)', () => {
    expect(exec).toContain('if (!othersMayAdd(covenant, address)) {');
    expect(exec).toContain('toast.error(depositRefusal(covenant, address));');
    expect(exec.indexOf('othersMayAdd(covenant, address)')).toBeLessThan(exec.indexOf('sendPayment('));
    // The deposit route of page buttons and creator-code messages goes through handleExecute.
    expect(page).toMatch(/route === 'deposit' && hasSuggestedAmount[\s\S]{0,700}handleExecute\(amt, outcome\)/);
  });

  it('top-ups no longer open for an outcome lock, and need othersMayAdd', () => {
    const topups = page.slice(page.indexOf('const allowTopups ='), page.indexOf('const emptyCoin ='));
    expect(topups).not.toContain('|| outcomeLock');
    expect(topups).toContain('&& othersMayAdd(covenant, address)');
  });

  it('the visitor copy is gone and the bar gets canAdd', () => {
    expect(page).not.toContain('Anyone can send more KAS into this same script');
    expect(page).toContain('canAdd={othersMayAdd(covenant, address)}');
    expect(page).toContain(') : (redeemPath && !allowTopups) || !othersMayAdd(covenant, address) ? (');
  });

  it('shows who can move the coins outside any fold', () => {
    expect(page).toContain('data-coin-movers="1"');
    expect(page).toContain('<strong>Who can move these coins:</strong> {whoCanMove(covenant)}');
  });
});

describe('MassPlayBar', () => {
  it('has no "anyone can add" line', () => {
    expect(read('../../components/MassPlayBar.jsx')).not.toMatch(/Anyone on Kaspa can add/);
  });
  it('renders no add form for a visitor', () => {
    const html = renderToStaticMarkup(<MassPlayBar lockedKas={1} connected />);
    expect(html).not.toContain('data-mass-chip="amount"');
    expect(html).not.toContain('Add KAS</button>');
    expect(html).toContain('only from the creator');
  });
  it('renders the add form for the creator', () => {
    const html = renderToStaticMarkup(<MassPlayBar lockedKas={1} connected canAdd />);
    expect(html).toContain('data-mass-chip="amount"');
    expect(html).toContain('Add KAS');
  });
});

describe('Build, creator terminal and Studio blocks', () => {
  it('Conditional outcome is closed on Build with a plain reason', () => {
    const reason = outcomeFundClosed('binary_oracle_select');
    expect(reason).toMatch(/stays closed/);
    expect(reason).not.toMatch(BANNED);
    expect(read('../../components/BuildDeploy.jsx')).toContain('.filter((l) => !fundClosedReason(l.id))');
    expect(DEPLOY_LOCKS.map((l) => l.id)).toContain('binary_oracle_select');
  });

  it('the Allow Top-ups toggle is off and disabled on unsafe kinds', () => {
    const term = read('../../components/CovexTerminal.jsx');
    expect(term).toContain('const topupsOk = topupsAllowedFor(covenant);');
    expect(term).toContain('enabled={allowTopups && topupsOk}');
    expect(term).toContain('disabled={!topupsOk}');
    expect(term).toContain('allow_topups: allowTopups && topupsOk,');
    expect(term).not.toContain('sustainable escrow');
  });

  it('Studio blocks no longer carry the banned Lock label for deposits', () => {
    for (const rel of ['../puckConfig.jsx', '../puckCatalogExtra.jsx']) {
      const src = read(rel);
      expect(src).not.toContain("'Lock KAS to this covenant'");
      expect(src).not.toContain("{ label: 'Lock KAS', value: 'deposit' }");
      expect(src).toContain("value: 'deposit'");
    }
  });
});
