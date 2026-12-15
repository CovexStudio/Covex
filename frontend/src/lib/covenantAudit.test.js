import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { auditCovenant, auditFlagLines, oneKeyPageNote } from './covenantAudit.js';
import { covenantProfile } from './covenantProfile.js';
import { CHESS_EVENT_TX } from './standingEvents.js';

const ONE_KEY_REDEEM = '200124750a84f7da8629d91d593de5df42fd655b512c21dc99fb12311b0363230fac';
const ONE_KEY_SCRIPT = 'aa20413ca7ba1b21b1e35ab8a2037ef5040fbc53b2583f0969f9355808813254ce7887';
const SCRIPT_CLAIM = 'The rules below are written into the covenant script and checked by every Kaspa node.';
const ONE_KEY_NOTE = 'This redeem is one key. That key can spend the coin at any time. Ticket prices, a reveal bond, and a draw are not in this script.';

describe('auditCovenant', () => {
  it('flags a missing redeem as blocked', () => {
    const audit = auditCovenant({
      covenant: { tx_id: 'aa'.repeat(32), address: 'kaspa:pxxxx', name: 'Open hall' },
      indexedOnly: true,
    });
    expect(audit.ok).toBe(false);
    expect(audit.flags.some((row) => row.id === 'no-redeem')).toBe(true);
    expect(auditFlagLines(audit)[0].label).toBe('BLOCK');
  });

  it('flags spent copy that still says open', () => {
    const audit = auditCovenant({
      covenant: {
        tx_id: 'bb'.repeat(32),
        spent_tx_id: 'cc'.repeat(32),
        redeem_script_hex: '20' + '11'.repeat(32) + 'ac',
        redeem_kind: 'singlesig',
        name: 'Active vault',
        description: 'This lock is open. Join now.',
      },
    });
    expect(audit.flags.some((row) => row.id === 'spent-open-copy')).toBe(true);
  });

  it('flags the illustration chess coin when copy invites a seat', () => {
    const audit = auditCovenant({
      covenant: {
        tx_id: CHESS_EVENT_TX,
        redeem_script_hex: 'aa20' + '22'.repeat(32) + '8820' + '11'.repeat(32) + 'ac',
        redeem_kind: 'hashlock',
        name: 'Kaspa Chess',
        description: 'Sit a seat and play.',
      },
    });
    expect(audit.flags.some((row) => row.id === 'illustration-play')).toBe(true);
  });

  it('does not treat a silverscript stamp on a raffle hex as a mismatch', () => {
    const audit = auditCovenant({
      covenant: {
        tx_id: 'ee'.repeat(32),
        redeem_script_hex: '4d880c' + '00'.repeat(80),
        redeem_kind: 'silverscript',
        covenant_type: 'p2sh-silverscript',
        current_balance_kas: 6,
        name: 'Lucky Kaspian',
        description: 'Fifty seats of 1 KAS. Buy an open one.',
      },
      raffle: { filled: 4, tickets: 50, ticketKas: 1, lockedKas: 6 },
    });
    expect(audit.flags.some((row) => row.id === 'kind-mismatch')).toBe(false);
    expect(audit.flags.some((row) => row.id === 'spent-open-copy')).toBe(false);
  });

  it('treats binary_oracle_select and conditional_outcome as the same machine', () => {
    const audit = auditCovenant({
      covenant: {
        tx_id: 'aa'.repeat(32),
        redeem_script_hex: '63aa20' + '22'.repeat(32) + '876768',
        redeem_kind: 'binary_oracle_select',
        current_balance_kas: 1,
        name: 'The Night Reveal',
        description: 'One coin. Two doors.',
      },
      profile: { kind: 'conditional_outcome', confidence: 'verified' },
    });
    expect(audit.flags.some((row) => row.id === 'kind-mismatch')).toBe(false);
  });

  it('notes an empty hall with no coin instead of blocking it', () => {
    const audit = auditCovenant({
      covenant: { name: 'Kaspa Chess', redeem_kind: 'chess_clock', current_balance_kas: 0 },
    });
    expect(audit.ok).toBe(true);
    expect(audit.flags.some((row) => row.id === 'no-table')).toBe(true);
    expect(audit.flags.some((row) => row.id === 'no-redeem')).toBe(false);
  });

  it('does not warn that a packed chess table has no opcode tools', () => {
    const audit = auditCovenant({
      covenant: {
        tx_id: 'ff'.repeat(32),
        redeem_script_hex: '4ca0' + '11'.repeat(200),
        redeem_kind: 'chess_clock',
        current_balance_kas: 1,
        name: 'Chess',
        description: 'Two seats of 1 KAS.',
      },
      kit: { tools: [], emptyReason: 'packed board' },
    });
    expect(audit.flags.some((row) => row.id === 'no-tools')).toBe(false);
  });

  it('stays clean on a funded singlesig with no lying copy', () => {
    const audit = auditCovenant({
      covenant: {
        tx_id: 'dd'.repeat(32),
        redeem_script_hex: '20' + '11'.repeat(32) + 'ac',
        redeem_kind: 'singlesig',
        current_balance_kas: 1,
        name: 'Your key',
        description: 'Only the compiling wallet can open this lock.',
      },
    });
    expect(audit.flags.some((row) => row.severity === 'block')).toBe(false);
    expect(audit.flags.some((row) => row.id === 'spent-open-copy')).toBe(false);
  });

  it('names a one-key redeem when the page says the rules are in the script', () => {
    const profile = covenantProfile({
      redeem_script_hex: ONE_KEY_REDEEM,
      script_hex: ONE_KEY_SCRIPT,
      redeem_kind: 'singlesig',
    });
    expect(profile.kind).toBe('singlesig');
    expect(profile.confidence).toBe('verified');
    expect(oneKeyPageNote({
      profile,
      pageHtml: `<p>${SCRIPT_CLAIM}</p>`,
      opensHolding: true,
    })).toBe(ONE_KEY_NOTE);
    const page = readFileSync(new URL('../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
    expect(page).toContain('data-testid="one-key-page"');
    expect(page).toContain('oneKeyPageNote(');
  });

  it('stays quiet for a continuation, a different kind, or a page that does not make the claim', () => {
    const profile = covenantProfile({
      redeem_script_hex: ONE_KEY_REDEEM,
      script_hex: ONE_KEY_SCRIPT,
      redeem_kind: 'singlesig',
    });
    expect(oneKeyPageNote({ profile, pageHtml: '<p>Only your key.</p>', opensHolding: true })).toBe('');
    expect(oneKeyPageNote({ profile, pageHtml: SCRIPT_CLAIM, opensHolding: false })).toBe('');
    expect(oneKeyPageNote({
      profile: { ...profile, confidence: 'script' },
      pageHtml: SCRIPT_CLAIM,
      opensHolding: true,
    })).toBe('');
    expect(oneKeyPageNote({
      profile: { kind: 'conditional_outcome', confidence: 'verified' },
      pageHtml: SCRIPT_CLAIM,
      opensHolding: true,
    })).toBe('');
  });
});
