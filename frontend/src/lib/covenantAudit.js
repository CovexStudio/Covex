// Automatic lock audit. Every hosted covenant page runs this against the
// recorded redeem, the live balance, and the published page copy. Flags are
// warnings, never invented spends.

import { recoveryKind } from './recoveryIntent.js';
import { covenantProfile } from './covenantProfile.js';
import { opcodeKit } from './studioOpcodeKit.js';
import { pageSpendClosedReason } from './pageSpend.js';
import { CHESS_EVENT_TX } from './standingEvents.js';

const CLOSED_KINDS = new Set(['keep', 'whitelist', 'winner_bound', 'escrow_bound', 'parimutuel_bid']);
const ILLUSTRATION = new Set([
  CHESS_EVENT_TX,
  '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c',
]);
const GENERIC_KIND = new Set([
  '', 'silverscript', 'p2sh-silverscript', 'p2sh-commitment', 'p2sh_commitment',
  'generic', 'undisclosed', 'raw', 'unknown', 'script',
]);
const BOARD_KIND = new Set([
  'chess_clock', 'tictactoe_grid', 'raffle_lucky', 'raffle_ten', 'deadman',
]);
const KIND_FAMILY = Object.freeze({
  binary_oracle_select: 'outcome',
  conditional_outcome: 'outcome',
  oracle_escrow: 'outcome',
  oracle_escrow_refundable: 'outcome',
  oracle_enforced_refundable: 'outcome',
});

function kindBase(value) {
  return String(value || '').split(':')[0].toLowerCase();
}

function kindFamily(value) {
  const base = kindBase(value);
  return KIND_FAMILY[base] || base;
}

function bareTx(covenant) {
  return String(covenant?.tx_id || '').split(':')[0].toLowerCase();
}

function hex(value) {
  return String(value || '').toLowerCase().replace(/[^0-9a-f]/g, '');
}

export function auditCovenant({
  covenant,
  kit,
  profile,
  emptyCoin = false,
  indexedOnly = false,
  raffle = null,
  pageText = '',
} = {}) {
  const flags = [];
  const cov = covenant || {};
  const liveKit = kit || opcodeKit(cov);
  const liveProfile = profile || covenantProfile(cov);
  const kind = recoveryKind(cov.redeem_kind);
  const spent = Boolean(cov.spent_tx_id) && !(Number(raffle?.lockedKas) > 0);
  const empty = emptyCoin || (cov.current_balance_kas != null && Number(cov.current_balance_kas) <= 0 && !(Number(raffle?.lockedKas) > 0));
  const blob = `${cov.name || ''} ${cov.description || ''} ${pageText || ''}`.toLowerCase();
  const tx = bareTx(cov);

  if (indexedOnly || !hex(cov.redeem_script_hex)) {
    if (indexedOnly || cov.tx_id) {
      flags.push({
        id: 'no-redeem',
        severity: 'block',
        title: 'No redeem script on record',
        detail: 'This page cannot authorize a spend. Recover needs the original redeem bytes.',
      });
    } else {
      flags.push({
        id: 'no-table',
        severity: 'info',
        title: 'No table is locked yet',
        detail: 'Open a table to fund a P2SH. This inspector fills in when the coin exists.',
      });
    }
  }
  if (liveProfile?.commitmentVerified === false) {
    flags.push({
      id: 'hash-mismatch',
      severity: 'block',
      title: 'Redeem does not match this P2SH',
      detail: 'The bytes on file do not hash to this lock. They cannot open these funds.',
    });
  }
  if (spent && /\b(open|active|live|join)\b/.test(blob)) {
    flags.push({
      id: 'spent-open-copy',
      severity: 'warn',
      title: 'Copy says open while the coin is spent',
      detail: 'The published page talks as if funds are still locked. The outpoint is spent.',
    });
  }
  if (empty && !spent && /\b(open|active|join|buy)\b/.test(blob) && Number(raffle?.lockedKas) <= 0) {
    flags.push({
      id: 'empty-open-copy',
      severity: 'warn',
      title: 'Copy says open while the lock is empty',
      detail: 'Verified balance is 0 KAS. A buy or sit button would have nothing to join.',
    });
  }
  if (ILLUSTRATION.has(tx) && /sit|play|seat|match/.test(blob) && !/illustration|does not start|spent record/.test(blob)) {
    flags.push({
      id: 'illustration-play',
      severity: 'warn',
      title: 'This coin is not the playable hall',
      detail: 'Playable chess is /chess. Playable tic-tac-toe is /tictactoe. This tx is a record, not a table.',
    });
  }
  if (CLOSED_KINDS.has(kind)) {
    const closed = pageSpendClosedReason(kind) || 'This kind stays closed on live Covex.';
    flags.push({
      id: `closed-${kind}`,
      severity: 'info',
      title: 'This spend path stays closed',
      detail: closed,
    });
  }
  if (kind === 'parimutuel_bid') {
    flags.push({
      id: 'market-settle',
      severity: 'info',
      title: 'Covex will not broadcast a market settlement',
      detail: 'Locked buyers keep the CSV refund path. New joins stay closed.',
    });
  }
  if (
    kit
    && (kit.tools || []).length === 0
    && hex(cov.redeem_script_hex)
    && !spent
    && !indexedOnly
    && !BOARD_KIND.has(kind)
    && !BOARD_KIND.has(kindBase(liveProfile?.kind))
  ) {
    flags.push({
      id: 'no-tools',
      severity: 'warn',
      title: 'No spend tool was derived from this redeem',
      detail: kit.emptyReason || 'The inspector could not map these bytes onto a wallet button.',
    });
  }
  if (
    Array.isArray(liveProfile?.unknowns)
    && liveProfile.unknowns.length
    && !BOARD_KIND.has(kind)
    && !BOARD_KIND.has(kindBase(liveProfile?.kind))
  ) {
    flags.push({
      id: 'unknown-bytes',
      severity: 'info',
      title: 'Unknown bytes in the redeem',
      detail: `Unnamed: ${liveProfile.unknowns.slice(0, 8).join(', ')}.`,
    });
  }
  if (cov.enforcement_reality === 'decorative' && !empty && !spent) {
    flags.push({
      id: 'decorative-funded',
      severity: 'warn',
      title: 'Enforcement is labeled decorative on a funded lock',
      detail: 'Verify the redeem yourself. This page is not claiming Kaspa consensus for the copy.',
    });
  }
  if (liveProfile?.kind && kind && liveProfile.kind !== kind && liveProfile.kind !== 'undisclosed') {
    const profileName = kindBase(liveProfile.kind);
    const recorded = kindBase(kind);
    const generic = GENERIC_KIND.has(recorded) || GENERIC_KIND.has(profileName);
    if (profileName && recorded && kindFamily(profileName) !== kindFamily(recorded) && !generic) {
      flags.push({
        id: 'kind-mismatch',
        severity: 'warn',
        title: 'Recorded kind disagrees with the script profile',
        detail: `Redeem kind ${kind}. Profile ${liveProfile.kind}.`,
      });
    }
  }

  const blocks = liveProfile?.confidence === 'none';
  if (blocks && hex(cov.redeem_script_hex)) {
    flags.push({
      id: 'unparsed',
      severity: 'info',
      title: 'Script profile is incomplete',
      detail: 'The inspector could not name every branch. Read the redeem hex in the terminal.',
    });
  }

  return {
    ok: !flags.some((row) => row.severity === 'block'),
    flags,
    kind,
    spent,
    empty,
  };
}

const SCRIPT_RULES_CLAIM = /written into the covenant script/i;

/**
 * A published page can say the draw lives in the script. A verified one-key
 * redeem has no ticket price, reveal bond, or draw. Say so only when that
 * page makes the claim and this script opens the coin.
 */
export function oneKeyPageNote({ profile, pageHtml, opensHolding = false } = {}) {
  if (!opensHolding) return '';
  if (!profile || profile.kind !== 'singlesig' || profile.confidence !== 'verified') return '';
  if (!SCRIPT_RULES_CLAIM.test(String(pageHtml || ''))) return '';
  return 'This redeem is one key. That key can spend the coin at any time. Ticket prices, a reveal bond, and a draw are not in this script.';
}

export function auditFlagLines(audit) {
  const flags = audit?.flags || [];
  if (!flags.length) return [{ label: 'Audit', value: 'No automatic warnings on this lock.' }];
  return flags.map((row) => ({
    label: row.severity === 'block' ? 'BLOCK' : row.severity === 'warn' ? 'WARN' : 'NOTE',
    value: `${row.title}. ${row.detail}`,
  }));
}
