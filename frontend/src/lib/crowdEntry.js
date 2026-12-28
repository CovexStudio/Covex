import { lockedSompiFromKas } from './deployQuote.js';
// crowdEntry.js (Studio). Crowd entry for events where everyone pays into one pot coin.
// Each participant funds a separate crowd_ticket.sil output. A merge consumes
// the shared output and creates one receipt per entry. After the configured
// DAA score, an owner can sign a reclaim for an unspent ticket.
// Why 8 and 1 KAS: every receipt coin adds about 40,000 KIP-9 storage mass, so a merge of 8 stays
// near 320,000 against the 500,000 limit (measured on the engine, toccata-engine crowd_entry tests).
// The merge fee in each entry pays the network fee of the merge, so the merge has no fee output.

export const CROWD_MAX = 8;
export const CROWD_RECEIPT_SOMPI = 100000000n;
export const CROWD_MERGE_FEE_SOMPI = 2000000n;
// Code hashes of the two companions below with the pinned compiler (sha 1548bbdd). They do not
// depend on the coin's state, so the pot can name them as constants.
export const CROWD_TICKET_CODE = '13e173e326a10db48106b08243a43dcbc5fab63b601725116fdf95e369d8b3ac';
export const CROWD_RECEIPT_CODE = 'ec2468eb5ff4f55d413ba865691838339659a4f142ce99b780f1672527fcb72b';

export const CROWD_TICKET_SOURCE = `pragma silverscript ^0.1.0;

// One crowd entry coin. The entrant pays this address from their own wallet, so no shared coin is
// spent and any number of people can enter at the same moment without colliding.
// merge: only beside the event's pot coin (input 0, covenant id pot), and only when the output at
// this coin's own position is the owner's receipt, so no path can take the entry without it.
// reclaim: from reclaim_daa on, the owner takes an entry that was not merged back.
contract CrowdTicket(byte[32] init_pot, byte[32] init_owner, int init_reclaim_daa, byte[32] init_receipt_template) {
    byte[32] pot = init_pot;
    byte[32] owner = init_owner;
    int reclaim_daa = init_reclaim_daa;
    byte[32] receipt_template = init_receipt_template;

    int constant RECEIPT = 100000000;

    struct ReceiptState {
        byte[32] owner;
    }

    entry merge(byte[] receipt_prefix, byte[] receipt_suffix) {
        require(this.activeInputIndex >= 1);
        require(OpInputCovenantId(0) == pot);
        require(tx.outputs[this.activeInputIndex].value == RECEIPT);
        ReceiptState r = ReceiptState { owner: owner };
        validateOutputStateWithTemplate(this.activeInputIndex, r, receipt_prefix, receipt_suffix, receipt_template);
    }

    entry reclaim(sig s) {
        require(tx.daa >= reclaim_daa);
        require(checkSig(s, pubkey(owner)));
    }
}
`;

export const CROWD_RECEIPT_SOURCE = `pragma silverscript ^0.1.0;

// Proof of one crowd entry, made by the pot when it takes the entry in. Only its owner can spend it.
contract CrowdReceipt(byte[32] init_owner) {
    byte[32] owner = init_owner;

    entry redeem(sig s) {
        require(checkSig(s, pubkey(owner)));
    }
}
`;

const BEGIN = '    // Crowd entry, written by Studio. Begin. Change it here or turn it off in Crowd entry.';
const END = '    // Crowd entry, written by Studio. End.';

function contractSpan(src) {
  const m = /contract\s+(\w+)\s*\(([^)]*)\)\s*\{/.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return { m, open, close: i }; }
  }
  return null;
}

const strip = (t) => String(t || '').replace(/\/\/[^\n]*/g, '');

/** State fields of the contract, in order: [{ type, name }]. */
export function stateFields(source) {
  const span = contractSpan(String(source || ''));
  if (!span) return [];
  const body = String(source).slice(span.open + 1, span.close);
  const out = [];
  const re = /^\s{4}(int|bool|pubkey|string|byte\[\d*\]|byte)\s+(\w+)\s*=\s*[^;]+;/gm;
  let m = re.exec(body);
  while (m) { out.push({ type: m[1], name: m[2] }); m = re.exec(body); }
  return out;
}

/** True when the source already carries the crowd entry block. */
export function hasCrowd(source) {
  return String(source || '').includes(BEGIN);
}

/**
 * Entries that take a payment into this same coin (the next coin is worth the coin plus an amount),
 * which is how a pot style entry looks. Each of those spends the pot coin, so entries collide.
 */
export function potEntries(source) {
  const src = strip(source);
  const out = [];
  const re = /entry\s+(\w+)\s*\([^)]*\)\s*\{/g;
  let m = re.exec(src);
  while (m) {
    let depth = 0;
    let end = src.length;
    for (let i = m.index + m[0].length - 1; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
    }
    const body = src.slice(m.index, end);
    const grows = /tx\.outputs\[[^\]]+\]\.value\s*==\s*(value_in|tx\.inputs\[(0|this\.activeInputIndex)\]\.value)\s*\+/.test(body);
    if (grows && /validateOutputState\s*\(/.test(body) && m[1] !== 'crowd_merge') out.push(m[1]);
    m = re.exec(src);
  }
  return out;
}

export function kasToSompi(text) {
  const n = lockedSompiFromKas(text);
  return n !== null && n <= 0x7fffffffffffffffn ? n : null;
}

// The rule uses a signed integer for the value of the complete entry output.
export function crowdTicketSompi(entryKas) {
  const entry = kasToSompi(entryKas);
  if (entry === null || entry <= 0n) return null;
  const total = entry + CROWD_RECEIPT_SOMPI + CROWD_MERGE_FEE_SOMPI;
  return total <= 0x7fffffffffffffffn ? total : null;
}

function block(fields, entrySompi, counter) {
  const state = fields.map((f) => (f.name === counter ? `${f.name}: ${f.name} + n` : `${f.name}: ${f.name}`)).join(', ');
  return [
    BEGIN,
    '    // Each participant funds a crowd_ticket.sil output. A merge adds the contribution',
    '    // to the shared output, creates a crowd_receipt.sil output for the owner and',
    '    // allows for the merge fee. Reclaiming an unmerged ticket requires an owner signature',
    '    // and a transaction at or above the configured reclaim DAA score.',
    `    int constant CROWD_ENTRY = ${entrySompi};`,
    `    int constant CROWD_RECEIPT = ${CROWD_RECEIPT_SOMPI};`,
    `    int constant CROWD_MERGE_FEE = ${CROWD_MERGE_FEE_SOMPI};`,
    `    int constant CROWD_MAX = ${CROWD_MAX};`,
    `    byte[32] constant CROWD_TICKET_CODE = byte[32](0x${CROWD_TICKET_CODE});`,
    `    byte[32] constant CROWD_RECEIPT_CODE = byte[32](0x${CROWD_RECEIPT_CODE});`,
    '',
    '    struct CrowdTicketState {',
    '        byte[32] pot;',
    '        byte[32] owner;',
    '        int reclaim_daa;',
    '        byte[32] receipt_template;',
    '    }',
    '',
    '    struct CrowdReceiptState {',
    '        byte[32] owner;',
    '    }',
    '',
    '    entry crowd_merge(int n, int ticket_prefix_len, int ticket_suffix_len, byte[] receipt_prefix, byte[] receipt_suffix) {',
    '        require(this.activeInputIndex == 0);',
    '        require(n >= 1 && n <= CROWD_MAX);',
    '        require(tx.inputs.length == n + 1);',
    '        byte[32] cid = OpInputCovenantId(0);',
    '        require(OpCovInputCount(cid) == 1);',
    '        require(OpAuthOutputCount(0) == n + 1);',
    '        require(OpAuthOutputIdx(0, 0) == 0);',
    '        int value_in = tx.inputs[0].value;',
    '        for (i, 1, n + 1, CROWD_MAX + 1) {',
    '            CrowdTicketState t = readInputStateWithTemplate(i, ticket_prefix_len, ticket_suffix_len, CROWD_TICKET_CODE);',
    '            require(t.pot == cid);',
    '            require(t.receipt_template == CROWD_RECEIPT_CODE);',
    '            require(tx.inputs[i].value == CROWD_ENTRY + CROWD_RECEIPT + CROWD_MERGE_FEE);',
    '            require(OpAuthOutputIdx(0, i) == i);',
    '            require(tx.outputs[i].value == CROWD_RECEIPT);',
    '            CrowdReceiptState r = CrowdReceiptState { owner: t.owner };',
    '            validateOutputStateWithTemplate(i, r, receipt_prefix, receipt_suffix, CROWD_RECEIPT_CODE);',
    '        }',
    '        require(tx.outputs[0].value == value_in + n * CROWD_ENTRY);',
    `        validateOutputState(0, State { ${state} });`,
    '    }',
    END,
  ].join('\n');
}

/** The source without the crowd entry block. */
export function removeCrowd(source) {
  const src = String(source || '');
  const a = src.indexOf(BEGIN);
  const b = src.indexOf(END);
  if (a < 0 || b < a) return src;
  let start = a;
  while (start > 0 && (src[start - 1] === '\n' || src[start - 1] === ' ')) start -= 1;
  let rest = src.slice(b + END.length);
  if (rest.startsWith('\n')) rest = rest.slice(1);
  return src.slice(0, start) + '\n' + rest;
}

/**
 * Writes the crowd entry block into the contract (replacing an earlier one). entryKas is what each
 * person puts into the pot; counter is an int state field that counts entries, or '' for none.
 */
export function writeCrowd(source, { entryKas, counter = '' } = {}) {
  const base = removeCrowd(source);
  const span = contractSpan(base);
  if (!span) return { ok: false, error: 'covenant.sil has no contract to add crowd entry to.' };
  const sompi = kasToSompi(entryKas);
  if (sompi == null || sompi <= 0n) return { ok: false, error: 'Enter a positive contribution in KAS with up to eight decimal places.' };
  if (crowdTicketSompi(entryKas) === null) return { ok: false, error: 'Reduce the contribution to leave room for the receipt and merge fee.' };
  const fields = stateFields(base);
  if (counter && !fields.some((f) => f.name === counter && f.type === 'int')) return { ok: false, error: `${counter} is not a whole number field of this contract.` };
  let head = base.slice(0, span.close);
  while (head.endsWith('\n') || head.endsWith(' ')) head = head.slice(0, -1);
  return { ok: true, source: `${head}\n\n${block(fields, sompi, counter)}\n${base.slice(span.close)}` };
}

/** Entry amount and counter of the block in the source, or null. */
export function readCrowd(source) {
  const src = String(source || '');
  if (!hasCrowd(src)) return null;
  const fee = /int constant CROWD_ENTRY = (\d+);/.exec(src);
  const counter = /validateOutputState\(0, State \{[^}]*?(\w+): \1 \+ n/.exec(src.slice(src.indexOf(BEGIN)));
  const s = fee ? BigInt(fee[1]) : 0n;
  const w = s / 100000000n;
  const f = (s % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return { entryKas: f ? `${w}.${f}` : String(w), counter: counter ? counter[1] : '' };
}
