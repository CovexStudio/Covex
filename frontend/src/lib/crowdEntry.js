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

// Read declaration boundaries, never indentation. Keep source offsets so an
// edit can splice the original text without reformatting the creator's code.
const IDENT = /^[A-Za-z_]\w*$/;
const PAIRS = { '(': ')', '[': ']', '{': '}' };
const FIELD_TYPES = ['int', 'bool', 'temporal', 'pubkey', 'string', 'sig', 'datasig', 'byte'];

function scan(src) {
  const tokens = [];
  const stack = [];
  const markers = [];
  let commentEnd = -1;
  const lexeme = /\/\/[^\r\n]*|;;[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[A-Za-z_]\w*|\d+|[=!<>]=|\S/g;
  for (const match of src.matchAll(lexeme)) {
    const text = match[0];
    const at = match.index;
    if (text.startsWith('//') || text.startsWith(';;')) {
      const marker = text.trimEnd();
      if (marker === BEGIN.trimStart() || marker === END.trimStart()) {
        const start = src.lastIndexOf('\n', at - 1) + 1;
        if (stack.length !== 1 || stack[0].text !== '{' || src.slice(start, at).trim()) return null;
        markers.push({ start, end: at + text.length, begin: marker === BEGIN.trimStart(), commentEnd });
      }
      commentEnd = at + text.length;
      continue;
    }
    if (text.startsWith('/*')) {
      if (text.length < 4 || !text.endsWith('*/')) return null;
      continue;
    }
    if (text === '"' || text === "'") return null;
    const token = { text, at };
    if (Object.hasOwn(PAIRS, text)) stack.push(token);
    else if (text === ')' || text === ']' || text === '}') {
      const open = stack.pop();
      if (!open || PAIRS[open.text] !== text) return null;
      open.close = tokens.length;
    }
    tokens.push(token);
  }
  return stack.length ? null : { tokens, markers };
}

function declarations(tokens) {
  const fields = [];
  const names = new Set();
  const types = new Set(FIELD_TYPES);
  const text = i => tokens[i]?.text ?? '';
  let i = 0;
  while (text(i) === 'pragma') {
    while (text(i) && ![';', '{', '}'].includes(text(i))) i++;
    if (text(i++) !== ';') return null;
  }
  while (text(i) === '#' && text(i + 1) === '[') i = tokens[i + 1].close + 1;
  // The pinned grammar also accepts contractName() without a separating space.
  if (text(i) === 'contract') {
    if (!IDENT.test(text(++i))) return null;
  } else if (!/^contract[A-Za-z_]\w*$/.test(text(i))) return null;
  if (text(++i) !== '(') return null;
  i = tokens[i].close + 1;
  if (text(i) !== '{' || tokens[i].close !== tokens.length - 1) return null;
  const last = tokens[i++].close;
  while (i < last) {
    while (text(i) === '#' && text(i + 1) === '[') i = tokens[i + 1].close + 1;
    const kind = text(i++);
    if (kind === 'struct' || kind === 'entry' || kind === 'function') {
      const name = text(i++);
      if (!IDENT.test(name)) return null;
      names.add(name);
      if (kind === 'struct') types.add(name);
      else {
        if (text(i) !== '(') return null;
        i = tokens[i].close + 1;
        if (text(i) === ':') {
          i++;
          if (text(i) !== '(' && !IDENT.test(text(i))) return null;
          i = (tokens[i].close ?? i) + 1;
          while (text(i) === '[') i = tokens[i].close + 1;
        }
      }
      if (text(i) !== '{') return null;
      i = tokens[i].close + 1; // No function locals or struct members in State.
      continue;
    }
    if (!IDENT.test(kind)) return null;
    let type = kind;
    while (text(i) === '[') {
      const end = tokens[i].close;
      if (end > i + 2 || (end === i + 2 && !/^(?:\d+|[A-Za-z_]\w*)$/.test(text(i + 1)))) return null;
      type += '[' + (end === i + 2 ? text(i + 1) : '') + ']';
      i = end + 1;
    }
    const constant = text(i) === 'constant';
    if (constant) i++;
    const name = text(i++);
    if (!IDENT.test(name) || names.has(name) || text(i++) !== '=') return null;
    names.add(name);
    const start = i;
    while (i < last && text(i) !== ';') {
      if (['=', ',', 'entry', 'function', 'struct', 'contract'].includes(text(i))) return null;
      i = (tokens[i].close ?? i) + 1; // Calls, lists and struct initializers.
    }
    if (start === i || text(i++) !== ';') return null;
    if (!constant) fields.push({ type, name });
  }
  return fields.every(f => types.has(f.type.split('[')[0])) ? { fields, names } : null;
}

/** State fields in declaration order. Never expose a partial list. */
export function stateFields(source) {
  const parsed = scan(String(source || ''));
  return parsed ? declarations(parsed.tokens)?.fields ?? [] : [];
}

/** True when this contract contains a recognizable Studio crowd entry. */
export function hasCrowd(source) {
  return readCrowd(source) !== null;
}

const strip = (t) => String(t || '').replace(/\/\/[^\n]*/g, '');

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

// Check the generated code before replacing or removing it. Older versions
// used different explanatory comments and sometimes omitted a field. Recover
// their settings, but rebuild the next State only from the current contract.
function generatedRegion(src) {
  if (!src.includes(BEGIN.trimStart())) return null;
  const parsed = scan(src);
  if (!parsed || !declarations(parsed.tokens)) return null;
  const { markers } = parsed;
  if (markers.length !== 2 || !markers[0].begin || markers[1].begin) return null;
  const { start } = markers[0];
  const { end } = markers[1];
  const code = text => text.split(/\r?\n/).map(line => line.trim()).join('\n');
  const body = code(src.slice(start, end));
  const amount = /^int constant CROWD_ENTRY = (\d{1,19});$/m.exec(body);
  const state = /^validateOutputState\(0, State \{ (.*) \}\);$/m.exec(body);
  if (!amount || !state) return null;
  const previous = [];
  let counter = '';
  for (const pair of state[1] ? state[1].split(', ') : []) {
    const m = /^([A-Za-z_]\w*): \1( \+ n)?$/.exec(pair);
    if (!m || (m[2] && counter)) return null;
    if (m[2]) counter = m[1];
    previous.push({ name: m[1] });
  }
  const expected = code(block(previous, amount[1], counter));
  if (body !== expected) {
    // The pre-reclaim guidance had four different comment lines. An extra
    // comment or any code change belongs to the creator and must survive.
    const lines = body.split('\n');
    if (!lines[1]?.startsWith('// Each person pays their own entry coin') ||
        !lines.slice(1, 5).every(line => line.startsWith('//')) ||
        lines.slice(5).join('\n') !== expected.split('\n').slice(5).join('\n')) return null;
  }
  const value = BigInt(amount[1]);
  const fraction = (value % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  const entryKas = String(value / 100000000n) + (fraction ? '.' + fraction : '');
  const before = start - (src.slice(start - 2, start) === '\r\n' ? 2 : 1);
  const right = end + (src.startsWith('\r\n', end) ? 2 : 1);
  // A moved block may now separate a line comment from a later declaration.
  // Keep that separator so the comment cannot swallow the following field.
  const keepBreak = markers[0].commentEnd === before || (src[before - 1] !== '\n' && !/^[ \t]*}/.test(src.slice(right)));
  const left = keepBreak ? start : before;
  return { left, right, entryKas, counter };
}

/** Remove only the two inserted line endings and the owned block. */
export function removeCrowd(source) {
  const src = String(source || '');
  const region = generatedRegion(src);
  return region ? src.slice(0, region.left) + src.slice(region.right) : src;
}

/**
 * Writes the crowd entry block into the contract (replacing an earlier one). entryKas is what each
 * person puts into the pot; counter is an int state field that counts entries, or '' for none.
 */
export function writeCrowd(source, { entryKas, counter = '' } = {}) {
  const base = removeCrowd(source);
  const parsed = scan(base);
  if (!parsed || parsed.markers.length) {
    return { ok: false, error: 'Check the contract source and any edited crowd entry block before continuing.' };
  }
  const contract = declarations(parsed.tokens);
  if (!contract) return { ok: false, error: 'Studio could not identify every contract field. Check the declarations in covenant.sil.' };
  const { fields, names } = contract;
  // Existing bindings in the generated entry must never take the place of
  // a state value. Leave the source untouched if the names are ambiguous.
  const local = ['n', 'ticket_prefix_len', 'ticket_suffix_len', 'receipt_prefix', 'receipt_suffix', 'cid', 'value_in'];
  const generated = ['crowd_merge', 'CrowdTicketState', 'CrowdReceiptState', 'CROWD_ENTRY', 'CROWD_RECEIPT',
    'CROWD_MERGE_FEE', 'CROWD_MAX', 'CROWD_TICKET_CODE', 'CROWD_RECEIPT_CODE'];
  const conflict = fields.find(f => local.includes(f.name))?.name || generated.find(name => names.has(name));
  if (conflict) return { ok: false, error: 'Crowd entry also uses the name ' + conflict + '. Resolve this conflict in covenant.sil before writing.' };
  const sompi = kasToSompi(entryKas);
  if (sompi == null || sompi <= 0n) return { ok: false, error: 'Enter a positive contribution in KAS with up to eight decimal places.' };
  if (crowdTicketSompi(entryKas) === null) return { ok: false, error: 'Reduce the contribution to leave room for the receipt and merge fee.' };
  if (counter && !fields.some((f) => f.name === counter && f.type === 'int')) return { ok: false, error: counter + ' is not a whole number field of this contract.' };
  const close = parsed.tokens.at(-1).at;
  const line = base.lastIndexOf('\n', close) + 1;
  const insert = base.slice(line, close).trim() ? close : line;
  const newline = base.includes('\r\n') ? '\r\n' : '\n';
  const addition = block(fields, sompi, counter).replaceAll('\n', newline);
  return { ok: true, source: base.slice(0, insert) + newline + addition + newline + base.slice(insert) };
}

/** Entry amount and counter of the block in the source, or null. */
export function readCrowd(source) {
  const src = String(source || '');
  const region = generatedRegion(src);
  return region ? { entryKas: region.entryKas, counter: region.counter } : null;
}
