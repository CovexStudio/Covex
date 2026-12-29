// Site Terminal: the accepted-command grammar for every hosted covenant website.
// Read commands inspect the lock. Act commands map 1:1 onto opcode-kit tools.
// Closed money paths are omitted from help and refused if typed.

import { opcodeKit } from './studioOpcodeKit.js';
import { covenantProfile, blocksRemaining } from './covenantProfile.js';
import { gradeDisclosure, BAND_LABEL, disclosureLabel } from './covenantDisclosure.js';
import { covenantDisplayName, creatorConfig, humanCovenantName } from './covenantName.js';
import { formatKasExact, truncateHash, truncateMiddle } from './format.js';
import { prepareSpendBranch, spendNeedsPreimage } from './opcodeSpend.js';
import { recoveryKind, recoveryIntentUrl } from './recoveryIntent.js';
import { explorerOutpoint, explorerTxUrl, explorerAddressUrl } from './explorer.js';
import { deployTimeKas, fundingState } from './covenantFunding.js';
import { lockHashFromScript, recordLockHash } from './lockHash.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { hexToBytes } from './redeemer/covenantRedeemer.js';
import { auditCovenant, auditFlagLines } from './covenantAudit.js';
import { eventIndexLines, eventPageView, eventSettings, eventTerminalRows, feeSentence, resolveFeeBps } from './eventBoard.js';

const NETWORK_LABEL = (n) => (/^mainnet/i.test(String(n || '')) ? 'Kaspa' : String(n || 'Kaspa'));

function lockHashLine(covenant, emptyText = '') {
  const fromLock = lockHashFromScript(covenant?.script_hex);
  const shown = recordLockHash(covenant);
  const label = fromLock ? 'Lock hash' : (shown ? 'Stored field' : 'Lock hash');
  return line(label, shown || emptyText);
}

export const READ_COMMANDS = Object.freeze([
  { id: 'help', aliases: ['?', 'commands'], usage: 'help', summary: 'Accepted commands for this page' },
  { id: 'status', aliases: ['stat', 'info'], usage: 'status', summary: 'Name, kind, balance, and state' },
  { id: 'lock', aliases: ['release', 'condition'], usage: 'lock', summary: 'What Kaspa checks to open this coin' },
  { id: 'script', aliases: ['redeem', 'hex'], usage: 'script', summary: 'Redeem script bytes and disassembly' },
  { id: 'opcodes', aliases: ['ops', 'op'], usage: 'opcodes', summary: 'Opcodes present in the redeem' },
  { id: 'address', aliases: ['addr', 'p2sh'], usage: 'address', summary: 'Covenant P2SH address' },
  { id: 'txid', aliases: ['tx', 'transaction'], usage: 'txid', summary: 'Funding transaction id' },
  { id: 'balance', aliases: ['kas', 'value'], usage: 'balance', summary: 'Verified locked KAS' },
  { id: 'fee', aliases: ['fees', 'cost'], usage: 'fee', summary: 'Script fee and network fee' },
  { id: 'parts', aliases: ['components', 'pieces', 'make', 'keys', 'daa'], usage: 'parts', summary: 'Keys, hashes, DAA, branches, and other script parts' },
  { id: 'paths', aliases: ['branches', 'arms'], usage: 'paths', summary: 'Spend paths this redeem actually offers' },
  { id: 'verify', aliases: ['commitment', 'bind'], usage: 'verify', summary: 'Whether the redeem hashes to this P2SH lock' },
  { id: 'hash', aliases: ['scripthash'], usage: 'hash', summary: '32-byte lock hash from the locking script' },
  { id: 'outpoint', aliases: ['utxo', 'coin'], usage: 'outpoint', summary: 'Funding outpoint' },
  { id: 'wait', aliases: ['remaining', 'clock'], usage: 'wait', summary: 'Blocks still to wait, when the script names a DAA' },
  { id: 'witness', aliases: ['needs', 'preimage'], usage: 'witness', summary: 'What a spend of this lock has to present' },
  { id: 'coverage', aliases: ['atlas', 'wired'], usage: 'coverage', summary: 'Opcodes present, wired, and unwired' },
  { id: 'recover', aliases: ['recovery'], usage: 'recover', summary: 'Recover path for this lock' },
  { id: 'explorer', aliases: ['link'], usage: 'explorer', summary: 'Explorer links' },
  { id: 'dump', aliases: ['all', 'full', 'system'], usage: 'dump', summary: 'Every fact this terminal has for the lock' },
  { id: 'flags', aliases: ['audit', 'warn', 'warnings', 'issues'], usage: 'flags', summary: 'Automatic warnings when the script, balance, or copy disagree' },
  { id: 'activity', aliases: ['history', 'log'], usage: 'activity', summary: 'Indexed activity for this coin' },
  { id: 'notes', aliases: ['description', 'about'], usage: 'notes', summary: 'Creator notes on this lock' },
  { id: 'disclosure', aliases: ['disclose', 'why'], usage: 'disclosure', summary: 'Publisher answers from Studio' },
  { id: 'who', aliases: ['creator', 'deployer'], usage: 'who', summary: 'Recorded deployer' },
  { id: 'connect', aliases: ['wallet'], usage: 'connect', summary: 'How to connect a wallet' },
  { id: 'boot', aliases: ['banner', 'id'], usage: 'boot', summary: 'Identity of this lock, for verification' },
  { id: 'seats', aliases: ['board', 'roster'], usage: 'seats', summary: 'Live ticket board, when this lock is a raffle' },
  { id: 'live', aliases: ['hop', 'follow'], usage: 'live', summary: 'Current P2SH hop that holds the coin' },
  { id: 'clear', aliases: ['cls', 'reset'], usage: 'clear', summary: 'Clear the transcript' },
]);

const TOOL_COMMAND = Object.freeze({
  reveal_secret: 'reveal',
  sign_spend: 'spend',
  claim_after_daa: 'claim',
  claim_after_age: 'claim',
  cosign: 'cosign',
  decay_now: 'now',
  decay_after: 'after',
  bound_pay: 'pay',
  escrow_a: 'pay a',
  escrow_b: 'pay b',
  escrow_refund: 'refund',
  outcome_yes: 'open yes',
  outcome_no: 'open no',
  outcome_refund: 'refund',
  pari_settle: 'settle',
  pari_refund: 'refund',
  pool_claim: 'claim both',
  pool_concede: 'concede',
  pool_refund: 'refund',
  claim_path: 'claim',
  refund_path: 'refund',
  refresh_lock: 'refresh',
  pay_listed: 'pay listed',
  resolver_settle: 'resolver',
  buy_ticket: 'buy',
  dm_arm: 'arm',
  dm_owner: 'owner',
  dm_heir: 'heir',
});

const TOOL_ALIASES = Object.freeze({
  spend: ['sign', 'sign spend', 'sign and spend'],
  reveal: ['reveal secret', 'secret', 'preimage'],
  'open yes': ['yes', 'outcome a', 'outcome_a', 'reveala'],
  'open no': ['no', 'outcome b', 'outcome_b', 'revealb'],
  refund: ['timeout', 'aged return'],
  claim: ['claim after', 'claim after daa', 'unlock', 'claim path', 'secret path'],
  now: ['full set', 'anytime'],
  after: ['fewer keys', 'after lock'],
  owner: ['owner spends', 'owner now'],
  heir: ['heir takes', 'heir after'],
  close: ['both keys', 'cooperative close'],
  buy: ['ticket', 'tickets', 'buy ticket', 'buy 1', 'buy 1 ticket'],
  arm: ['arm a switch', 'arm switch', 'new switch'],
});

/** Kinds whose spend tools exist in the kit but stay closed on live Covex. */
const CLOSED_KINDS = Object.freeze({
  keep: 'Refreshing lock stays closed in this terminal.',
  whitelist: 'Pay list stays closed in this terminal.',
  winner_bound: 'Pay-one-key stays closed in this terminal.',
  escrow_bound: 'Two-key escrow stays closed in this terminal.',
  conditional_pool: 'Conditional pool claim stays closed on this page.',
});

const CLOSED_TYPED = Object.freeze([
  { match: /^(join|public join)$/, reply: 'Public Join stays closed on this page.' },
  { match: /^(ticket|tickets|raffle|draw)$/, reply: 'Ticket payment and the draw stay closed.' },
  { match: /^(pay one key|pay-one-key|winner bound)$/, reply: 'Pay-one-key stays closed in this terminal.' },
  { match: /^(escrow|two key escrow|two-key escrow)$/, reply: 'Two-key escrow stays closed in this terminal.' },
  { match: /^(whitelist|pay list|paylist)$/, reply: 'Pay list stays closed in this terminal.' },
  { match: /^(keep|refresh|refresh lock|refreshing lock)$/, reply: 'Refreshing lock stays closed in this terminal.' },
  { match: /^(zk|prove|zksettle|proof)$/, reply: 'ZK settlement is parked. This page does not verify a proof.' },
  { match: /^(deploy|fund|lock kas|new lock)$/, reply: 'New lock stays closed. This page does not lock more KAS into this covenant.' },
]);

export function normalizeCommand(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

export function coinState(covenant, { emptyCoin = false, indexedOnly = false, raffle = null } = {}) {
  if (Number(raffle?.lockedKas) > 0) return 'open';
  if (covenant?.spent_tx_id) return 'spent';
  if (indexedOnly) return 'indexed only';
  if (emptyCoin || (covenant?.current_balance_kas != null && Number(covenant.current_balance_kas) <= 0)) {
    return 'empty';
  }
  if (covenant?.redeem_script_hex && covenant?.redeem_kind) return 'open';
  return 'indexed';
}

const ACTION_COMMAND = Object.freeze({
  owner: 'owner',
  heir: 'heir',
  cooperative_close: 'close',
  claim: 'claim',
  refund: 'refund',
});

export function commandIdForTool(tool) {
  if (!tool) return '';
  if (ACTION_COMMAND[tool.action]) return ACTION_COMMAND[tool.action];
  if (TOOL_COMMAND[tool.id]) return TOOL_COMMAND[tool.id];
  return normalizeCommand(tool.action || tool.id || tool.label || '');
}

function kindClosedReason(covenant) {
  const kind = recoveryKind(covenant?.redeem_kind);
  return CLOSED_KINDS[kind] || '';
}

function toolClosedReason(tool, covenant) {
  const kind = recoveryKind(covenant?.redeem_kind);
  const closedKind = CLOSED_KINDS[kind];
  if (closedKind) return closedKind;
  if (kind === 'parimutuel_bid' && (tool?.id === 'pari_settle' || tool?.action === 'settle')) {
    return 'Public shared-pool settlement stays closed.';
  }
  if (tool?.id === 'resolver_settle') {
    return 'Resolver co-sign is not a spend this page can finish.';
  }
  return '';
}

function isLiveRaffle(ctx) {
  if (ctx?.raffle && Number(ctx.raffle.tickets) > 0) return true;
  const kind = String(ctx?.profile?.kind || recoveryKind(ctx?.covenant?.redeem_kind) || '');
  return kind === 'raffle_lucky' || kind === 'raffle_ten';
}

function overlayLiveCovenant(covenant, raffle, followAddress) {
  const next = { ...(covenant || {}) };
  const liveRedeem = String(raffle?.redeemHex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  if (liveRedeem.length > 8) {
    next.redeem_script_hex = liveRedeem;
    const liveWrap = String(raffle?.scriptHex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    if (liveWrap) next.script_hex = liveWrap;
    else delete next.script_hex;
  }
  if (followAddress) next.p2sh_address = followAddress;
  else if (raffle?.address) next.p2sh_address = raffle.address;
  if (raffle?.lockedKas != null && Number.isFinite(Number(raffle.lockedKas))) {
    next.current_balance_kas = Number(raffle.lockedKas);
  }
  const seats = Number(raffle?.tickets);
  if (seats === 50 && !/raffle_/.test(String(next.redeem_kind || ''))) next.redeem_kind = 'raffle_lucky';
  if (seats === 10 && !/raffle_/.test(String(next.redeem_kind || ''))) next.redeem_kind = 'raffle_ten';
  return next;
}

function xonlyAddress(hex) {
  try {
    const h = String(hex || '').toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(h)) return '';
    return encodeKaspaAddress(hexToBytes(h), { version: ADDRESS_VERSION.PUBKEY });
  } catch {
    return '';
  }
}

function pageActionForTool(tool) {
  const id = String(tool?.id || '');
  const action = String(tool?.action || '');
  if (id === 'buy_ticket' || (action === 'interact' && id.includes('ticket'))) return 'raffle_buy';
  if (id === 'dm_arm') return 'switch_arm';
  if (id === 'dm_owner' || action === 'owner') return 'switch_owner';
  if (id === 'dm_heir' || action === 'heir') return 'switch_heir';
  return '';
}

export function offeredActCommands(ctx) {
  const tools = ctx?.kit?.tools || [];
  const out = [];
  const seen = new Set();
  for (const tool of tools) {
    if (toolClosedReason(tool, ctx.covenant)) continue;
    const id = commandIdForTool(tool);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      usage: id,
      summary: tool.label,
      kind: 'act',
      tool,
      aliases: TOOL_ALIASES[id] || [],
    });
  }
  return out;
}

export function acceptedCommands(ctx) {
  const read = READ_COMMANDS.map((row) => ({ ...row, kind: 'read' }));
  return [...read, ...offeredActCommands(ctx)];
}

export function buildSiteTerminalContext({
  covenant,
  kit,
  disclosure,
  address = '',
  lockedKas = null,
  lockedVerified = false,
  emptyCoin = false,
  indexedOnly = false,
  mode = 'live',
  tipDaa = null,
  actions = [],
  activityNotice = '',
  raffle = null,
  followAddress = '',
} = {}) {
  const liveCovenant = overlayLiveCovenant(covenant, raffle, followAddress);
  const nextKit = (raffle && raffle.redeemHex) ? opcodeKit(liveCovenant) : (kit || opcodeKit(liveCovenant));
  const profile = nextKit?.profile || covenantProfile(liveCovenant);
  const answers = creatorConfig(covenant)?.disclosure || {};
  return {
    covenant: liveCovenant,
    originAddress: covenant?.address || covenant?.p2sh_address || '',
    kit: nextKit,
    profile,
    disclosure: disclosure || gradeDisclosure(liveCovenant, answers),
    address: address || '',
    lockedKas: lockedKas != null ? lockedKas : (raffle && raffle.lockedKas != null ? raffle.lockedKas : null),
    lockedVerified: lockedVerified === true || Number(raffle?.lockedKas) > 0,
    emptyCoin: emptyCoin === true && !(Number(raffle?.lockedKas) > 0),
    indexedOnly: indexedOnly === true,
    spent: Boolean(covenant?.spent_tx_id) && !(Number(raffle?.lockedKas) > 0),
    mode: mode === 'preview' ? 'preview' : 'live',
    tipDaa: tipDaa == null ? null : Number(tipDaa),
    actions: Array.isArray(actions) ? actions : [],
    activityNotice,
    raffle: raffle && typeof raffle === 'object' ? raffle : null,
    followAddress: followAddress || raffle?.address || '',
  };
}

function line(label, value) {
  return { label, value: value == null ? '' : String(value) };
}

function formatBalance(ctx) {
  if (ctx.lockedVerified && ctx.lockedKas != null) {
    return `${formatKasExact(ctx.lockedKas)} KAS`;
  }
  if (ctx.covenant?.current_balance_kas != null) {
    return `${formatKasExact(ctx.covenant.current_balance_kas)} KAS`;
  }
  return 'balance not verified';
}

function p2shAddress(covenant) {
  return covenant?.p2sh_address || covenant?.address || '';
}

function bareTx(covenant) {
  return String(covenant?.tx_id || '').split(':')[0];
}

function sompiKas(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '';
  return `${formatKasExact(v / 1e8)} KAS`;
}

function settingsFromCovenant(covenant) {
  const cfg = creatorConfig(covenant) || {};
  const theme = cfg.theme && typeof cfg.theme === 'object' ? cfg.theme : {};
  const blocks = Array.isArray(cfg.puck_data?.content) ? cfg.puck_data.content : [];
  const placed = blocks.find((block) => block && block.type === 'MatchList');
  const props = placed?.props || {};
  return {
    shape: props.shape || theme.event_shape || theme.shape || cfg.event_shape || '',
    feeBps: props.feeBps ?? props.fee_bps ?? theme.fee_bps ?? cfg.fee_bps,
    fee_percent: props.fee_percent ?? theme.fee_percent ?? cfg.fee_percent ?? covenant?.fee_percent,
    keepBps: props.keepBps ?? props.keep_bps ?? theme.keep_bps ?? cfg.keep_bps,
    thresholdE8: props.thresholdE8 ?? props.threshold_e8 ?? theme.threshold_e8 ?? cfg.threshold_e8,
    attestDaa: props.attestDaa ?? props.attest_daa ?? theme.attest_daa ?? cfg.attest_daa,
    templateHash: props.templateHash ?? props.template_hash ?? '',
  };
}

function eventRowsForCovenant(covenant) {
  const settings = settingsFromCovenant(covenant);
  const cfg = creatorConfig(covenant) || {};
  const live = cfg.puck_data?.metadata?.live;
  const raw = {
    shape: settings.shape,
    feeBps: settings.feeBps,
    keepBps: settings.keepBps,
    thresholdE8: settings.thresholdE8,
    attestDaa: settings.attestDaa ?? '',
  };
  // A percent is the page fee when no bps value is written.
  if (settings.fee_percent != null && String(settings.fee_percent).trim() !== '') {
    raw.fee_percent = settings.fee_percent;
  }
  const page = live && typeof live === 'object' && !Array.isArray(live) ? live : null;
  return eventTerminalRows(eventPageView(raw, page));
}

function eventIndexRowsForCovenant(covenant) {
  const settings = settingsFromCovenant(covenant);
  const cfg = creatorConfig(covenant) || {};
  const live = cfg.puck_data?.metadata?.live;
  const page = live && typeof live === 'object' && !Array.isArray(live) ? live : null;
  const shape = eventSettings({ shape: settings.shape }).shape;
  return eventIndexLines(shape, page, settings.templateHash);
}

function publishedFeePercent(covenant) {
  const bps = resolveFeeBps(settingsFromCovenant(covenant));
  return bps == null ? null : bps / 100;
}

export function feeFacts(ctx) {
  const p = ctx?.profile?.params || {};
  const rows = [];
  if (p.feeSompi != null) {
    rows.push(line('Script fee', `${sompiKas(p.feeSompi)} baked in the redeem (${p.feeSompi} sompi). Kaspa subtracts this on a valid spend.`));
  }
  const settings = settingsFromCovenant(ctx?.covenant);
  const bps = resolveFeeBps(settings);
  if (bps != null) {
    rows.push(line('Published fee', feeSentence(bps)));
  }
  if (ctx?.covenant?.fee_recipient) {
    rows.push(line('Fee recipient', ctx.covenant.fee_recipient));
  }
  if (!rows.length) {
    rows.push(line(
      'Fee',
      'This redeem does not bake a protocol fee. Your wallet still shows the network fee before you sign.',
    ));
  }
  for (const row of eventRowsForCovenant(ctx?.covenant)) {
    if (row.label === 'Creator fee') continue;
    rows.push(line(row.label, row.value));
  }
  for (const row of eventIndexRowsForCovenant(ctx?.covenant)) {
    rows.push(line(row.label, row.value));
  }
  rows.push(line('Network fee', 'The hosted wallet reviews the final network fee on the prepared transaction.'));
  return rows;
}

export function partFacts(ctx) {
  const p = ctx?.profile?.params || {};
  const cov = ctx?.covenant || {};
  const rows = [];
  const add = (label, value, skipEmpty = true) => {
    if (skipEmpty && (value == null || value === '')) return;
    rows.push(line(label, String(value)));
  };
  add('Kind', ctx?.profile?.title || ctx?.profile?.kind);
  for (const row of eventRowsForCovenant(cov)) add(row.label, row.value);
  for (const row of eventIndexRowsForCovenant(cov)) add(row.label, row.value);
  add('Enforcement', cov.enforcement_reality || ctx?.profile?.enforcement);
  add('Redeem kind', cov.redeem_kind);
  add('Owner key', p.owner || p.pubkey);
  add('Owner address', xonlyAddress(p.owner || p.pubkey));
  add('Heir key', p.heir);
  add('Heir address', xonlyAddress(p.heir));
  add('Party 1', p.p1);
  add('Party 2', p.p2);
  add('Receiver key', p.receiver);
  add('Receiver address', xonlyAddress(p.receiver));
  add('Sender key', p.sender);
  add('Sender address', xonlyAddress(p.sender));
  add('Secret hash', p.secretHash);
  add('YES hash', p.hashA);
  add('YES key', p.winnerA);
  add('YES address', xonlyAddress(p.winnerA));
  add('NO hash', p.hashB);
  add('NO key', p.winnerB);
  add('NO address', xonlyAddress(p.winnerB));
  add('Lock DAA', p.lockDaa);
  add('Relative blocks', p.blocks);
  add('Relative age', p.minSequence != null ? `${p.minSequence} blocks` : '');
  add('Threshold', p.threshold);
  add('Members', p.members);
  add('Now signatures', p.reqNow != null ? `${p.reqNow} of ${p.members ?? '?'}` : '');
  add('After signatures', p.reqAfter != null ? `${p.reqAfter} of ${p.members ?? '?'}` : '');
  add('Tickets', p.tickets);
  add('Ticket', p.ticketSompi != null ? sompiKas(p.ticketSompi) : '');
  add('Prize', p.prizeSompi != null ? sompiKas(p.prizeSompi) : '');
  add('Seed', p.seedSompi != null ? sompiKas(p.seedSompi) : '');
  add('Fee key', p.feeKey);
  add('Creator key', p.creator);
  add('Commitment', p.commitment);
  add('Refund DAA', p.refundAfter || ctx?.raffle?.refundAfter);
  add('Script fee', p.feeSompi != null ? `${sompiKas(p.feeSompi)} (${p.feeSompi} sompi)` : '');
  add('Deployed DAA', cov.block_daa_score);
  add('P2SH wrapper', cov.script_hex);
  const rh = String(cov.redeem_script_hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  add('Redeem hex', rh ? (rh.length > 96 ? `${rh.slice(0, 64)}... (${rh.length / 2} B)` : rh) : '');
  if (ctx?.raffle) {
    add('Seats taken', `${ctx.raffle.filled ?? 0} of ${ctx.raffle.tickets ?? 0}`);
    add('Seat price', ctx.raffle.ticketKas != null ? `${ctx.raffle.ticketKas} KAS` : '');
    add('Your seats', Array.isArray(ctx.raffle.yours) && ctx.raffle.yours.length ? ctx.raffle.yours.join(', ') : '');
    add('Hop', ctx.raffle.hop != null ? String(ctx.raffle.hop) : '');
    add('Creator key', ctx.raffle.creator);
    add('Fee key', ctx.raffle.feeKey);
    add('Commitment', ctx.raffle.commitment);
  }
  if (!rows.some((row) => row.label === 'Owner key' || row.label === 'YES key' || row.label === 'Secret hash' || row.label === 'Lock DAA')) {
    if (!(ctx?.kit?.opcodes || []).length) {
      add('Parts', ctx?.kit?.emptyReason || 'No redeem parts are on record.', false);
    }
  }
  return rows;
}

function pathFacts(ctx) {
  const act = offeredActCommands(ctx || {});
  if (!act.length) return [line('Spend paths', 'No spend command is offered for this redeem.')];
  return act.map((row) => line(row.usage, row.summary));
}

function outpointOf(covenant) {
  const raw = String(covenant?.tx_id || '').trim();
  if (!raw) return '';
  return raw.includes(':') ? raw : `${raw.split(':')[0]}:0`;
}

function verifyFacts(ctx) {
  const bound = ctx?.profile?.commitmentVerified;
  if (bound === true) return [line('Commitment', 'The redeem hashes to this P2SH lock. These bytes open this coin.')];
  if (bound === false) return [line('Commitment', 'The redeem on record does not match this P2SH lock. It does not open these funds.')];
  return [line('Commitment', 'No lock script is on record to check the redeem against.')];
}

function waitFacts(ctx) {
  const left = blocksRemaining(ctx?.profile, ctx?.tipDaa);
  const lock = ctx?.profile?.params?.lockDaa ?? ctx?.profile?.params?.refundAfter;
  const blocks = ctx?.profile?.params?.blocks ?? ctx?.profile?.params?.minSequence;
  const rows = [];
  if (lock != null) rows.push(line('Lock DAA', String(lock)));
  if (ctx?.tipDaa != null && Number.isFinite(ctx.tipDaa)) rows.push(line('Tip DAA', String(ctx.tipDaa)));
  if (left != null) rows.push(line('Blocks remaining', String(left)));
  if (blocks != null && left == null) rows.push(line('Relative wait', `${blocks} blocks from when this coin was funded`));
  if (!rows.length) rows.push(line('Wait', 'This redeem does not name a DAA wait, or the tip is not on this page yet.'));
  return rows;
}

function witnessFacts(ctx) {
  const act = offeredActCommands(ctx || {});
  if (!act.length) return [line('Witness', 'No spend path is offered, so no witness is named here.')];
  return act.map((row) => {
    const branch = prepareSpendBranch(ctx.covenant?.redeem_kind, row.tool.action);
    const secret = spendNeedsPreimage(ctx.covenant?.redeem_kind, branch);
    return line(row.usage, secret
      ? 'Needs the committed secret and a signature from the key on that arm.'
      : 'Needs a signature from the key on that arm.');
  });
}

function coverageFacts(ctx) {
  const cov = ctx?.kit?.coverage || {};
  const rows = [
    line('Opcodes present', String(cov.present ?? 0)),
    line('Spend tools', String(cov.wiredButtons ?? 0)),
  ];
  if (ctx?.kit?.atlasKind?.id) rows.push(line('Atlas kind', ctx.kit.atlasKind.id));
  const unwired = Array.isArray(cov.unwired) ? cov.unwired.filter(Boolean) : [];
  rows.push(line('Unwired', unwired.length ? unwired.join(' ') : 'Every present opcode is on a spend tool, or none are present.'));
  return rows;
}

function recoverFacts(ctx) {
  const id = bareTx(ctx?.covenant);
  const act = offeredActCommands(ctx || {});
  const rows = [];
  for (const row of act) {
    const url = recoveryIntentUrl(id, { kind: ctx.covenant?.redeem_kind, branch: row.tool.action });
    if (url) rows.push(line(row.usage, url));
  }
  if (!rows.length) {
    rows.push(line('Recover', id ? `/recover?id=${encodeURIComponent(id)}` : 'No recover path is named for this page.'));
  }
  return rows;
}

function explorerFacts(ctx) {
  const cov = ctx?.covenant || {};
  const tx = cov.tx_id;
  const addr = p2shAddress(cov);
  const rows = [];
  if (tx) rows.push(line('Transaction', explorerTxUrl(tx, cov.network) || tx));
  if (explorerOutpoint(tx)) rows.push(line('Outpoint', tx));
  if (addr) rows.push(line('Address', explorerAddressUrl(addr, cov.network) || addr));
  if (!rows.length) rows.push(line('Explorer', 'No transaction or address is on record.'));
  return rows;
}

export function systemFacts(ctx) {
  const cov = ctx?.covenant || {};
  const rows = [...verifyFacts(ctx)];
  rows.push(lockHashLine(cov));
  rows.push(line('Outpoint', outpointOf(cov)));
  rows.push(line('Funding', fundingState(cov)));
  rows.push(line('Spendable', cov.spendable === false ? 'false' : String(cov.spendable ?? '')));
  rows.push(line('Interactive', cov.interactive === false ? 'false' : String(cov.interactive ?? '')));
  const deployed = deployTimeKas(cov);
  if (deployed != null) rows.push(line('Value at deploy', `${formatKasExact(deployed)} KAS`));
  if (cov.category) rows.push(line('Category', cov.category));
  if (cov.classification_source) rows.push(line('Classification', cov.classification_source));
  if (cov.finality) rows.push(line('Finality', cov.finality === 'confirming' && cov.finality_eta_secs
    ? `confirming, ~${Math.max(1, Math.round(Number(cov.finality_eta_secs) / 60))}m`
    : String(cov.finality)));
  if (cov.reorged) rows.push(line('Reorg', 'The funding transaction left the selected chain before finality.'));
  if (cov.covenant_type) rows.push(line('Recorded type', String(cov.covenant_type)));
  if (cov.timestamp) {
    const ts = Number(cov.timestamp);
    if (Number.isFinite(ts) && ts > 0) rows.push(line('Indexed at', new Date(ts * 1000).toISOString()));
  }
  rows.push(...waitFacts(ctx));
  rows.push(...coverageFacts(ctx));
  return rows.filter((row) => row.value !== '');
}

function activityFacts(ctx) {
  const list = Array.isArray(ctx?.actions) ? ctx.actions : [];
  if (!list.length) return [line('Activity', ctx?.activityNotice || 'No indexed activity is on record for this coin.')];
  const rows = list.slice(-12).reverse().map((row, i) => {
    const when = row?.timestamp ? new Date(Number(row.timestamp) * 1000).toISOString() : '';
    const amt = row?.amount_kaspa > 0 ? ` ${row.amount_kaspa} KAS` : '';
    const detail = [row?.action, row?.detail, amt, when].filter(Boolean).join(', ');
    return line(`#${list.length - i}`, detail || 'activity');
  });
  return ctx?.activityNotice ? [line('Activity', ctx.activityNotice), ...rows] : rows;
}

function notesFacts(ctx) {
  const text = String(ctx?.covenant?.description || ctx?.covenant?.desc || '').trim();
  if (!text) return [line('Notes', 'The creator has not left a note on this lock.')];
  return [line('Notes', text)];
}

export function motdLines(ctx) {
  const cov = ctx?.covenant || {};
  const name = humanCovenantName(cov) || covenantDisplayName(cov) || 'lock';
  const state = coinState(cov, ctx || {});
  const bal = formatBalance(ctx || {});
  const seats = ctx?.raffle && Number(ctx.raffle.tickets) > 0
    ? `${ctx.raffle.filled ?? 0}/${ctx.raffle.tickets} seats`
    : '';
  const identity = [name, bal, state, seats].filter((part) => {
    const text = String(part || '').trim();
    return text && text !== '0';
  }).join(', ');
  const flags = (covenantBriefing(ctx || {}).audit?.flags || []).filter((row) => row.severity === 'block' || row.severity === 'warn');
  const warn = flags.length
    ? `${flags.length} automatic warning${flags.length === 1 ? '' : 's'}. Type flags.`
    : 'No automatic warnings.';
  return [identity || 'lock', warn, 'type dump'];
}

function bootLines(ctx) {
  const cov = ctx?.covenant || {};
  const hex = String(cov.redeem_script_hex || '').replace(/[^0-9a-f]/gi, '');
  const rows = [
    line('Inspector', 'COVEX lock inspector. Verify the script. Do not trust this page.'),
    line('Name', humanCovenantName(cov) || covenantDisplayName(cov)),
    line('Kind', ctx?.profile?.title || ctx?.profile?.kind || ''),
    line('State', coinState(cov, ctx || {})),
    line('Balance', formatBalance(ctx || {})),
    line('Address', p2shAddress(cov)),
    line('Txid', bareTx(cov)),
    lockHashLine(cov),
    line('Redeem bytes', hex ? String(hex.length / 2) : ''),
    line('Head', hex ? hex.slice(0, 32) : ''),
  ];
  if (ctx?.originAddress && ctx.originAddress !== p2shAddress(cov)) {
    rows.push(line('Origin P2SH', ctx.originAddress));
  }
  if (ctx?.followAddress) rows.push(line('Live P2SH', ctx.followAddress));
  if (ctx?.raffle) {
    rows.push(line('Seats', `${ctx.raffle.filled ?? 0} of ${ctx.raffle.tickets ?? 0} taken`));
    if (Number(ctx.raffle.hop) > 0) rows.push(line('Hop', String(ctx.raffle.hop)));
  }
  return rows.filter((row) => row.value !== '');
}

function seatsLines(ctx) {
  const raffle = ctx?.raffle;
  if (!raffle || !(Number(raffle.tickets) > 0)) {
    return [line('Seats', 'This lock is not a ticket board.')];
  }
  const rows = [
    line('Seats', `${raffle.filled ?? 0} of ${raffle.tickets} taken`),
    line('Open', String(raffle.open ?? Math.max(0, (raffle.tickets || 0) - (raffle.filled || 0)))),
    line('Seat price', raffle.ticketKas != null ? `${raffle.ticketKas} KAS` : ''),
    line('Locked', raffle.lockedKas != null ? `${formatKasExact(raffle.lockedKas)} KAS` : ''),
  ];
  if (Array.isArray(raffle.yours) && raffle.yours.length) {
    rows.push(line('Your seats', raffle.yours.join(', ')));
  } else {
    rows.push(line('Your seats', 'none on this connected wallet'));
  }
  if (raffle.refundAfter) rows.push(line('Refund DAA', String(raffle.refundAfter)));
  return rows.filter((row) => row.value !== '');
}

function liveLines(ctx) {
  const origin = ctx?.originAddress || p2shAddress(ctx?.covenant);
  const live = ctx?.followAddress || ctx?.raffle?.address || origin;
  const rows = [
    line('Origin P2SH', origin),
    line('Live P2SH', live),
    line('Hop', ctx?.raffle?.hop != null ? String(ctx.raffle.hop) : (live && origin && live !== origin ? 'followed' : '0')),
    line('Balance', formatBalance(ctx || {})),
  ];
  if (live && live !== origin) {
    rows.push(line('Note', 'The origin output moved. This inspector follows the funded P2SH hop.'));
  }
  return rows.filter((row) => row.value !== '');
}

function dumpFacts(ctx) {
  return [
    ...auditFlagLines(covenantBriefing(ctx).audit),
    ...statusLines(ctx),
    ...lockLines(ctx),
    ...feeFacts(ctx),
    ...partFacts(ctx),
    ...pathFacts(ctx),
    ...witnessFacts(ctx),
    ...systemFacts(ctx),
    ...recoverFacts(ctx),
    ...activityFacts(ctx),
    ...notesFacts(ctx),
  ];
}

export function spendReceiptModel(ctx, tool) {
  const covenant = ctx.covenant || {};
  const action = tool?.action || 'spend';
  const branch = prepareSpendBranch(covenant.redeem_kind, action) || action;
  const closed = toolClosedReason(tool, covenant)
    || (ctx.indexedOnly ? 'Indexed only. The redeem script is not on record here, so Covex cannot authorize a spend.' : '')
    || (ctx.spent ? 'This covenant has already been spent.' : '')
    || (ctx.emptyCoin ? 'This output has 0 KAS left to spend.' : '')
    || (ctx.mode === 'preview' ? 'This preview does not sign. Open the public page to review a spend.' : '');
  const destDefault = ctx.address
    ? truncateMiddle(ctx.address, 14, 8)
    : 'the connected wallet';
  return {
    actionLabel: tool?.label || 'Review in your wallet',
    action,
    branch,
    helper: tool?.helper || '',
    opcodes: Array.isArray(tool?.opcodes) ? tool.opcodes.filter(Boolean) : [],
    coin: p2shAddress(covenant),
    txid: bareTx(covenant),
    amount: formatBalance(ctx),
    destination: pageActionForTool(tool) === 'raffle_buy'
      ? 'Pays the next board script. Your wallet reviews the transaction.'
      : (pageActionForTool(tool) === 'switch_arm'
        ? 'Reads amount, wait, and heir from the switch board on this page.'
        : `Blank destination pays ${destDefault}.`),
    needsSecret: spendNeedsPreimage(covenant.redeem_kind, branch),
    network: NETWORK_LABEL(covenant.network),
    fee: (feeFacts(ctx)[0] || {}).value || '',
    closed,
    tool,
    pageAction: pageActionForTool(tool),
  };
}

function statusLines(ctx) {
  const name = covenantDisplayName(ctx.covenant);
  const state = coinState(ctx.covenant, ctx);
  const rows = [
    line('Name', name),
    line('Kind', ctx.profile?.title || ctx.profile?.kind || ''),
    line('State', state),
    line('Balance', formatBalance(ctx)),
    line('Address', p2shAddress(ctx.covenant)),
    line('Txid', bareTx(ctx.covenant)),
    line('Confidence', ctx.profile?.confidence || ''),
  ];
  if (ctx.originAddress && ctx.originAddress !== p2shAddress(ctx.covenant)) {
    rows.push(line('Origin P2SH', ctx.originAddress));
  }
  if (ctx.followAddress) rows.push(line('Live P2SH', ctx.followAddress));
  if (ctx.raffle) {
    rows.push(line('Seats', `${ctx.raffle.filled ?? 0} of ${ctx.raffle.tickets ?? 0} taken`));
    if (ctx.raffle.ticketKas) rows.push(line('Seat price', `${ctx.raffle.ticketKas} KAS`));
    if (ctx.raffle.hop != null) rows.push(line('Hop', String(ctx.raffle.hop)));
    if (Array.isArray(ctx.raffle.yours) && ctx.raffle.yours.length) {
      rows.push(line('Your seats', ctx.raffle.yours.join(', ')));
    }
  }
  return rows.filter((row) => row.value !== '');
}

function lockLines(ctx) {
  const rows = [
    line('Release', ctx.profile?.releaseCondition || 'The release condition is not on record here.'),
    line('Evidence', ctx.profile?.evidence || ''),
  ];
  for (const unknown of ctx.profile?.unknowns || []) {
    rows.push(line('Unknown', unknown));
  }
  return rows;
}

function scriptLines(ctx) {
  const hex = String(ctx.covenant?.redeem_script_hex || '').trim();
  if (!hex) {
    return [line('Script', 'No redeem script is on record. Covex cannot reconstruct the spend.')];
  }
  const ops = (ctx.kit?.opcodes || []).filter((op) => op && !op.push).map((op) => op.name);
  return [
    line('Redeem hex', hex),
    line('Disassembly', ops.length ? ops.join(' ') : 'Could not walk the script bytes.'),
  ];
}

function opcodeLines(ctx) {
  const ops = (ctx.kit?.opcodes || []).filter((op) => op && !op.push);
  if (!ops.length) {
    return [line('Opcodes', ctx.kit?.emptyReason || 'No opcodes to list.')];
  }
  return ops.map((op) => line(
    op.name,
    op.wiresButton ? 'can wire a button' : 'label only',
  ));
}

function disclosureLines(ctx) {
  const grade = ctx.disclosure;
  if (!grade) return [line('Disclosure', 'No publisher answers on record.')];
  const rows = [
    line('Band', BAND_LABEL[grade.band] || grade.band || ''),
  ];
  for (const field of grade.fields || []) {
    if (field.answered) rows.push(line(disclosureLabel(field), field.answer));
  }
  const missing = (grade.fields || []).filter((field) => !field.answered);
  if (missing.length) {
    rows.push(line('Not written', missing.map((field) => disclosureLabel(field)).join(', ')));
  }
  rows.push(line('Where', 'Studio, Disclosure. Kaspa does not store these answers.'));
  return rows;
}

function whoLines(ctx) {
  const deployer = String(ctx.covenant?.creator_addr || ctx.covenant?.owner_addr || '').trim();
  if (!deployer) {
    return [line('Deployer', 'No deployer is on record.')];
  }
  return [line('Deployer', deployer)];
}

function closedTyped(normalized, ctx) {
  const raffleKing = /raffle king/i.test(String(ctx?.covenant?.name || ''));
  for (const row of CLOSED_TYPED) {
    if (!row.match.test(normalized)) continue;
    if (isLiveRaffle(ctx) && /^(ticket|tickets|raffle|draw|buy)$/.test(normalized)) {
      return '';
    }
    if (raffleKing && /^(ticket|tickets|raffle|draw)$/.test(normalized)) {
      return 'Buy, draw, and refund are the buttons on this page. This terminal inspects the kit redeem.';
    }
    return row.reply;
  }
  return '';
}

function findCommand(normalized, ctx) {
  const list = acceptedCommands(ctx);
  const exact = list.filter((row) => {
    if (row.id === normalized || row.usage === normalized) return true;
    return (row.aliases || []).some((alias) => normalizeCommand(alias) === normalized);
  });
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return { ambiguous: exact };
  if (!normalized) return null;
  const prefixed = list.filter((row) => (
    row.id.startsWith(normalized)
    || row.usage.startsWith(normalized)
    || (row.aliases || []).some((alias) => normalizeCommand(alias).startsWith(normalized))
  ));
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) return { ambiguous: prefixed };
  return null;
}

export function suggestCommands(prefix, ctx, limit = 6) {
  const q = normalizeCommand(prefix);
  if (!q) return [];
  const list = acceptedCommands(ctx);
  return list.filter((row) => (
    row.id.includes(q)
    || row.usage.includes(q)
    || (row.aliases || []).some((alias) => normalizeCommand(alias).includes(q))
    || String(row.summary || '').toLowerCase().includes(q)
  )).slice(0, limit);
}

function helpResult(ctx) {
  const read = READ_COMMANDS.map((row) => `${row.usage}  ${row.summary}`);
  const act = offeredActCommands(ctx).map((row) => `${row.usage}  ${row.summary}`);
  const closedKind = kindClosedReason(ctx.covenant);
  const lines = [
    line('Read', read.join('\n')),
    line('Act', act.length ? act.join('\n') : 'No spend command is offered for this redeem.'),
  ];
  if (closedKind) lines.push(line('Closed', closedKind));
  lines.push(line('Note', 'Unknown text is refused. A spend command opens a receipt. Sign in your wallet. The key never leaves that wallet.'));
  return { type: 'help', lines, read: READ_COMMANDS, act: offeredActCommands(ctx) };
}

export function runSiteCommand(raw, ctx) {
  let normalized = normalizeCommand(raw);
  if (isLiveRaffle(ctx) && /^(draw|ticket|tickets)$/.test(normalized)) {
    normalized = 'buy';
  }
  if (!normalized) {
    return { type: 'empty' };
  }
  if (normalized === 'clear' || normalized === 'cls' || normalized === 'reset') {
    return { type: 'clear' };
  }
  const typedClosed = closedTyped(normalized, ctx);
  if (typedClosed) {
    return { type: 'refuse', text: typedClosed };
  }
  const found = findCommand(normalized, ctx);
  if (found?.ambiguous) {
    return {
      type: 'ambiguous',
      text: `Ambiguous. Try: ${found.ambiguous.map((row) => row.usage).join(', ')}`,
    };
  }
  if (!found) {
    return {
      type: 'unknown',
      text: `unknown command. Type help for the accepted list on this page.`,
    };
  }
  if (found.kind === 'act') {
    const closed = toolClosedReason(found.tool, ctx.covenant);
    if (closed) return { type: 'refuse', text: closed };
    if (ctx.indexedOnly) {
      return { type: 'refuse', text: 'Indexed only. The redeem script is not on record here, so Covex cannot authorize a spend.' };
    }
    if (ctx.spent) {
      return { type: 'refuse', text: 'This covenant has already been spent.' };
    }
    if (ctx.emptyCoin && !(Number(ctx.raffle?.lockedKas) > 0) && found.id !== 'arm') {
      return { type: 'refuse', text: 'This output has 0 KAS left to spend.' };
    }
    const receipt = spendReceiptModel(ctx, found.tool);
    return { type: 'receipt', receipt, tool: found.tool };
  }
  switch (found.id) {
    case 'help':
      return helpResult(ctx);
    case 'status':
      return { type: 'lines', lines: statusLines(ctx) };
    case 'lock':
      return { type: 'lines', lines: lockLines(ctx) };
    case 'script':
      return { type: 'copy', copy: String(ctx.covenant?.redeem_script_hex || ''), lines: scriptLines(ctx) };
    case 'opcodes':
      return { type: 'lines', lines: opcodeLines(ctx) };
    case 'address':
      return {
        type: 'copy',
        copy: p2shAddress(ctx.covenant),
        lines: [line('Address', p2shAddress(ctx.covenant) || 'No address is on record.')],
      };
    case 'txid':
      return {
        type: 'copy',
        copy: bareTx(ctx.covenant),
        lines: [line('Txid', bareTx(ctx.covenant) || 'No transaction id is on record.')],
      };
    case 'balance':
      return { type: 'lines', lines: [line('Balance', formatBalance(ctx))] };
    case 'fee':
      return { type: 'lines', lines: feeFacts(ctx) };
    case 'parts':
      return { type: 'lines', lines: [...partFacts(ctx), ...pathFacts(ctx)] };
    case 'paths':
      return { type: 'lines', lines: pathFacts(ctx) };
    case 'verify':
      return { type: 'lines', lines: verifyFacts(ctx) };
    case 'hash':
      return {
        type: 'copy',
        copy: recordLockHash(ctx.covenant),
        lines: [lockHashLine(ctx.covenant, 'No lock hash is on record.')],
      };
    case 'outpoint':
      return {
        type: 'copy',
        copy: outpointOf(ctx.covenant),
        lines: [line('Outpoint', outpointOf(ctx.covenant) || 'No outpoint is on record.')],
      };
    case 'wait':
      return { type: 'lines', lines: waitFacts(ctx) };
    case 'witness':
      return { type: 'lines', lines: witnessFacts(ctx) };
    case 'coverage':
      return { type: 'lines', lines: coverageFacts(ctx) };
    case 'recover':
      return { type: 'lines', lines: recoverFacts(ctx) };
    case 'explorer':
      return { type: 'lines', lines: explorerFacts(ctx) };
    case 'dump':
      return { type: 'lines', lines: dumpFacts(ctx) };
    case 'flags':
      return { type: 'lines', lines: auditFlagLines(covenantBriefing(ctx).audit) };
    case 'activity':
      return { type: 'lines', lines: activityFacts(ctx) };
    case 'notes':
      return { type: 'lines', lines: notesFacts(ctx) };
    case 'disclosure':
      return { type: 'lines', lines: disclosureLines(ctx) };
    case 'who':
      return { type: 'lines', lines: whoLines(ctx) };
    case 'connect':
      return {
        type: 'connect',
        text: ctx.address
          ? `Connected ${truncateMiddle(ctx.address, 14, 8)}. Disconnect lives in the page header.`
          : 'Opening your wallet. The key never leaves that wallet.',
      };
    case 'boot':
      return { type: 'lines', lines: bootLines(ctx) };
    case 'seats':
      return { type: 'lines', lines: seatsLines(ctx) };
    case 'live':
      return { type: 'lines', lines: liveLines(ctx) };
    default:
      return { type: 'unknown', text: 'unknown command. Type help for the accepted list on this page.' };
  }
}

export function dockCaption(ctx) {
  const brief = covenantBriefing(ctx);
  return {
    name: brief.name,
    kindTitle: brief.kindTitle,
    state: brief.state,
    balance: brief.balance,
    txShort: truncateHash(brief.txid, 6, 4),
  };
}

/** Facts the sheet always shows. Commands reprint slices of this; they do not invent a second story. */
export function covenantBriefing(ctx) {
  const profile = ctx?.profile || {};
  const ops = (ctx?.kit?.opcodes || []).filter((op) => op && !op.push).map((op) => op.name);
  const deployer = String(ctx?.covenant?.creator_addr || ctx?.covenant?.owner_addr || '').trim();
  const act = offeredActCommands(ctx || {});
  const unanswered = (ctx?.disclosure?.missing || []).map((field) => disclosureLabel(field)).filter(Boolean);
  const written = (ctx?.disclosure?.answered || []).map((field) => ({
    label: disclosureLabel(field),
    value: field.answer,
  })).filter((row) => row.label && row.value);
  return {
    name: humanCovenantName(ctx?.covenant) || profile.title || covenantDisplayName(ctx?.covenant),
    kindTitle: profile.title || '',
    summary: profile.summary || '',
    release: profile.releaseCondition || 'The release condition is not on record here.',
    evidence: profile.evidence || '',
    state: coinState(ctx?.covenant, ctx || {}),
    balance: formatBalance(ctx || {}),
    network: NETWORK_LABEL(ctx?.covenant?.network),
    address: p2shAddress(ctx?.covenant),
    txid: bareTx(ctx?.covenant),
    deployer,
    opcodes: ops,
    confidence: profile.confidence || '',
    unknowns: Array.isArray(profile.unknowns) ? profile.unknowns : [],
    emptyReason: ctx?.kit?.emptyReason || '',
    act: act.map((row) => ({ usage: row.usage, label: row.summary })),
    actHint: act.map((row) => row.usage).join(', '),
    disclosureBand: BAND_LABEL[ctx?.disclosure?.band] || '',
    unanswered,
    written,
    disclosureFields: (ctx?.disclosure?.fields || []).map((field) => ({
      label: disclosureLabel(field),
      why: field.why || '',
      value: field.answered ? field.answer : '',
    })).filter((row) => row.label),
    enforcement: ctx?.covenant?.enforcement_reality || profile.enforcement || '',
    redeemKind: ctx?.covenant?.redeem_kind || '',
    deployedDaa: ctx?.covenant?.block_daa_score || '',
    scriptHex: ctx?.covenant?.script_hex || '',
    redeemHex: ctx?.covenant?.redeem_script_hex || '',
    scriptBytes: String(ctx?.covenant?.redeem_script_hex || '').replace(/[^0-9a-f]/gi, '').length / 2 || 0,
    fee: feeFacts(ctx),
    parts: partFacts(ctx),
    paths: pathFacts(ctx),
    system: systemFacts(ctx),
    witness: witnessFacts(ctx),
    verify: verifyFacts(ctx),
    wait: waitFacts(ctx),
    recover: recoverFacts(ctx),
    activity: activityFacts(ctx),
    notes: notesFacts(ctx),
    followAddress: ctx?.followAddress || '',
    originAddress: ctx?.originAddress || '',
    seatsLabel: ctx?.raffle && Number(ctx.raffle.tickets) > 0
      ? `${ctx.raffle.filled ?? 0}/${ctx.raffle.tickets}`
      : '',
    ticketKas: ctx?.raffle?.ticketKas ?? '',
    yours: Array.isArray(ctx?.raffle?.yours) ? ctx.raffle.yours : [],
    hop: ctx?.raffle?.hop,
    audit: auditCovenant({
      covenant: ctx?.covenant,
      kit: ctx?.kit,
      profile,
      emptyCoin: ctx?.emptyCoin,
      indexedOnly: ctx?.indexedOnly,
      raffle: ctx?.raffle,
      pageText: `${ctx?.covenant?.name || ''} ${ctx?.covenant?.description || ''}`,
    }),
  };
}
