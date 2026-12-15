// resolutionRule.js (owner t296u). The settings of Build's signature rule when signers attest to a
// value. Writes plain SilverScript for any creator's own covenant: a signer set with a threshold, an
// optional agreement tolerance and settle rule, optional bounds, an optional challenge window with
// conflict proofs, a challenger bond and a backup signer set, and a refund deadline. The covenant
// settles itself; the signers only sign. Knows no event, no kind, no data service and no format.
// readResolution reads the same settings back from any source and checks the code still matches,
// so the event Details can explain them plainly.

export const RES_LIMITS = Object.freeze({ signers: 7, needed: 7, backup: 7, textMax: 18 });

export const SETTLE_RULES = Object.freeze([
  { id: 'middle', code: 0, label: 'The middle value', note: 'With an even count, the lower of the two middle values.' },
  { id: 'lowest', code: 1, label: 'The lowest value', note: '' },
  { id: 'highest', code: 2, label: 'The highest value', note: '' },
  { id: 'average', code: 3, label: 'The average', note: 'Rounded down to a whole number.' },
]);

export const DEFAULT_RESOLUTION = Object.freeze({
  attest: 'spend', // 'spend': the signers sign the spend itself. 'value': they sign a value the covenant reads.
  signers: 1,
  needed: 1,
  hash: 'blake2b', // or 'sha256'
  agree: 'same', // 'same': every signer signs the same text. 'close': values within a tolerance.
  toleranceBps: 0,
  settle: 'middle',
  decimals: 0,
  min: '',
  max: '',
  fromDaa: '',
  window: '0',
  conflictNeeded: 1,
  onConflict: 'refund', // or 'backup'
  backupSigners: 0,
  backupNeeded: 0,
  bondKas: '',
  refundDaa: '',
  stepFeeKas: '0.01',
});

const ZERO32 = `byte[32](0x${'00'.repeat(32)})`;
const SOMPI = 100000000n;

function kasToSompi(text) {
  const t = String(text ?? '').trim();
  if (!t) return 0n;
  if (!/^\d+(?:\.\d{1,8})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  if (w.length > 10) return null;
  return BigInt(w) * SOMPI + BigInt(f.padEnd(8, '0'));
}

function intOrEmpty(text) {
  const t = String(text ?? '').trim().replace(/_/g, '');
  if (!t) return '';
  if (!/^\d{1,18}$/.test(t)) return null;
  return BigInt(t);
}

/** Checked settings, or { ok: false, error } in plain words. */
export function checkResolution(input) {
  const s = { ...DEFAULT_RESOLUTION, ...(input || {}) };
  const n = Number(s.signers);
  const m = Number(s.needed);
  if (!Number.isInteger(n) || n < 1 || n > RES_LIMITS.signers) return { ok: false, error: `Signers must be from 1 to ${RES_LIMITS.signers}.` };
  if (!Number.isInteger(m) || m < 1 || m > n) return { ok: false, error: `How many must agree must be from 1 to ${n}.` };
  const out = { attest: s.attest === 'value' ? 'value' : 'spend', signers: n, needed: m };
  if (out.attest === 'spend') return { ok: true, settings: out };
  out.hash = s.hash === 'sha256' ? 'sha256' : 'blake2b';
  out.agree = s.agree === 'close' ? 'close' : 'same';
  if (out.agree === 'close') {
    const t = Number(s.toleranceBps);
    if (!Number.isInteger(t) || t < 0 || t > 10000) return { ok: false, error: 'The tolerance must be a whole number of basis points from 0 to 10000.' };
    out.toleranceBps = t;
    out.settle = SETTLE_RULES.some((r) => r.id === s.settle) ? s.settle : 'middle';
  } else {
    out.toleranceBps = -1;
    out.settle = 'middle';
  }
  const d = Number(s.decimals);
  if (!Number.isInteger(d) || d < 0 || d > 8) return { ok: false, error: 'Decimal places must be from 0 to 8.' };
  out.decimals = d;
  const min = intOrEmpty(s.min);
  const max = intOrEmpty(s.max);
  if (min === null || max === null) return { ok: false, error: 'The lowest and highest accepted values are whole numbers in the covenant\'s units, or empty.' };
  if (min !== '' && max !== '' && max < min) return { ok: false, error: 'The highest accepted value must not be below the lowest.' };
  out.min = min === '' ? -1n : min;
  out.max = max === '' ? -1n : max;
  const from = intOrEmpty(s.fromDaa);
  if (from === null) return { ok: false, error: 'The earliest DAA score is a whole number, or empty.' };
  out.fromDaa = from === '' ? 0n : from;
  const w = intOrEmpty(s.window);
  if (w === null || (w !== '' && w >= 4294967296n)) return { ok: false, error: 'The challenge window is a whole number of DAA below 4294967296.' };
  out.window = w === '' ? 0n : w;
  const refund = intOrEmpty(s.refundDaa);
  if (refund === null) return { ok: false, error: 'The refund DAA score is a whole number, or empty.' };
  out.refundDaa = refund === '' ? 0n : refund;
  if (out.refundDaa && out.fromDaa && out.refundDaa <= out.fromDaa) return { ok: false, error: 'The refund DAA score must come after the earliest DAA score for a result.' };
  const fee = kasToSompi(s.stepFeeKas);
  if (fee === null || fee > 100000000n) return { ok: false, error: 'The most a step may take for its network fee is a KAS amount up to 1 KAS.' };
  out.stepFee = fee;
  if (out.window > 0n) {
    const c = Number(s.conflictNeeded);
    if (!Number.isInteger(c) || c < 1 || c > n) return { ok: false, error: `Signers needed for a conflict must be from 1 to ${n}.` };
    out.conflictNeeded = c;
    out.onConflict = s.onConflict === 'backup' ? 'backup' : 'refund';
    const bs = Number(s.backupSigners || 0);
    const bn = Number(s.backupNeeded || 0);
    const bond = kasToSompi(s.bondKas);
    if (bond === null) return { ok: false, error: 'The challenger bond is a KAS amount, or empty.' };
    out.bond = bond;
    const wantsBackup = out.onConflict === 'backup' || bond > 0n;
    if (wantsBackup) {
      if (!Number.isInteger(bs) || bs < 1 || bs > RES_LIMITS.backup) return { ok: false, error: `Backup signers must be from 1 to ${RES_LIMITS.backup}.` };
      if (!Number.isInteger(bn) || bn < 1 || bn > bs) return { ok: false, error: `Backup signers who must agree must be from 1 to ${bs}.` };
      out.backupSigners = bs;
      out.backupNeeded = bn;
      if (!out.refundDaa) return { ok: false, error: 'A backup signer set needs a refund DAA score, so the coin is never stuck if they do not sign.' };
    } else {
      out.backupSigners = 0;
      out.backupNeeded = 0;
    }
  } else {
    out.conflictNeeded = 0;
    out.onConflict = 'refund';
    out.backupSigners = 0;
    out.backupNeeded = 0;
    out.bond = 0n;
  }
  return { ok: true, settings: out };
}

const SETTLE_CODE = (id) => SETTLE_RULES.find((r) => r.id === id)?.code ?? 0;

function keyNames(prefix, n) {
  return Array.from({ length: n }, (_, i) => `${prefix}_${i + 1}`);
}

function keyFunction(name, keys) {
  const lines = [`    function ${name}(int i) : (pubkey) {`, `        require(i >= 1 && i <= ${keys.length});`, `        pubkey k = ${keys[0]};`];
  keys.slice(1).forEach((k, j) => {
    lines.push(`        if (i == ${j + 2}) {`, `            k = ${k};`, '        }');
  });
  lines.push('        return (k);', '    }');
  return lines.join('\n');
}

function bitFunction(n) {
  const lines = ['    function res_bit(int i) : (int) {', '        int b = 1;'];
  for (let i = 2; i <= n; i += 1) lines.push(`        if (i == ${i}) {`, `            b = ${2 ** (i - 1)};`, '        }');
  lines.push('        return (b);', '    }');
  return lines.join('\n');
}

function numFunction(decimals) {
  const max = RES_LIMITS.textMax + (decimals ? 1 : 0);
  return [
    '    // Reads the signed value text: digits, and a point when the covenant expects decimal places.',
    '    function res_num(byte[] t) : (int) {',
    `        require(t.length >= 1 && t.length <= ${max});`,
    '        int v = 0;',
    '        int frac = -1;',
    `        for (i, 0, t.length, ${max}) {`,
    '            int c = unsigned(t[i]);',
    '            if (c == 46) {',
    '                require(frac == -1);',
    '                frac = 0;',
    '            } else {',
    '                int d = c - 48;',
    '                require(d >= 0 && d <= 9);',
    '                v = v * 10 + d;',
    '                if (frac >= 0) {',
    '                    frac = frac + 1;',
    '                }',
    '            }',
    '        }',
    decimals ? `        require(frac == RES_DECIMALS);` : '        require(frac == -1);',
    '        return (v);',
    '    }',
  ].join('\n');
}

function stepFunction(fields) {
  const extra = fields.map((f) => `, ${f}: ${f}`).join('');
  return [
    '    // Every resolution step keeps this coin going under the same covenant. It may take at most',
    '    // RES_STEP_FEE for the network fee and adds or pays out only what the step says.',
    '    function res_step(int phase, int value, byte[32] challenger, int bond, int added) {',
    '        require(this.activeInputIndex == 0);',
    '        byte[32] cid = OpInputCovenantId(this.activeInputIndex);',
    '        require(OpCovInputCount(cid) == 1);',
    '        require(OpAuthOutputCount(this.activeInputIndex) == 1);',
    '        require(OpAuthOutputIdx(this.activeInputIndex, 0) == 0);',
    '        int want = tx.inputs[0].value + added;',
    '        require(tx.outputs[0].value <= want);',
    '        require(tx.outputs[0].value + RES_STEP_FEE >= want);',
    `        validateOutputState(0, State { res_phase: phase, res_value: value, res_challenger: challenger, res_bond: bond${extra} });`,
    '    }',
  ].join('\n');
}

/** Lines that check `count` signed slots against a key function and leave values v1..vN. */
function slotLines(count, keyFn, total, s, label) {
  const L = [];
  const hash = s.hash === 'sha256' ? 'sha256' : 'blake2b';
  L.push('        int used = 0;');
  if (s.agree === 'same') L.push(`        byte[32] digest = ${hash}(res_prefix + t + res_suffix);`, '        int v = res_num(t).0;');
  for (let i = 1; i <= count; i += 1) {
    L.push(`        // ${label} ${i}`);
    L.push(`        require(w${i} >= 1 && w${i} <= ${total});`);
    L.push(`        int b${i} = res_bit(w${i}).0;`);
    L.push(`        require((used / b${i}) % 2 == 0);`);
    L.push(`        used = used + b${i};`);
    if (s.agree === 'same') {
      L.push(`        require(checkMsgSig(g${i}, digest, ${keyFn}(w${i}).0));`);
    } else {
      L.push(`        require(checkMsgSig(g${i}, ${hash}(res_prefix + t${i} + res_suffix), ${keyFn}(w${i}).0));`);
      L.push(`        int v${i} = res_num(t${i}).0;`);
    }
  }
  return L;
}

/** Lines that check the agreement of v1..vN and set `v` to the settled value (close mode). */
function settleLines(count, s) {
  if (s.agree === 'same') return [];
  const L = [];
  for (let i = 1; i < count; i += 1) L.push(`        require(v${i} <= v${i + 1});`);
  if (count > 1) L.push(`        require((v${count} - v1) * 10000 <= RES_TOLERANCE_BPS * v1);`);
  const rule = s.settle;
  if (rule === 'lowest') L.push('        int v = v1;');
  else if (rule === 'highest') L.push(`        int v = v${count};`);
  else if (rule === 'average') L.push(`        int v = (${Array.from({ length: count }, (_, i) => `v${i + 1}`).join(' + ')}) / ${count};`);
  else L.push(`        int v = v${Math.floor((count + 1) / 2)};`);
  return L;
}

function boundLines(s) {
  const L = [];
  if (s.min >= 0n) L.push('        require(v >= RES_MIN);');
  if (s.max >= 0n) L.push('        require(v <= RES_MAX);');
  return L;
}

function slotParams(count, s) {
  const p = [];
  if (s.agree === 'same') p.push('byte[] t');
  for (let i = 1; i <= count; i += 1) {
    if (s.agree === 'same') p.push(`int w${i}`, `datasig g${i}`);
    else p.push(`int w${i}`, `byte[] t${i}`, `datasig g${i}`);
  }
  return p.join(', ');
}

/** The pieces of the resolution for checked settings `s`. */
export function resolutionPieces(s, { stateFields = [] } = {}) {
  const signers = keyNames('res_signer', s.signers);
  const backups = keyNames('res_backup', s.backupSigners || 0);
  const ctor = [
    ...signers.map((name) => ({ type: 'pubkey', name })),
    ...backups.map((name) => ({ type: 'pubkey', name })),
    ...(s.bond > 0n ? [{ type: 'pubkey', name: 'res_bond_to' }] : []),
    { type: 'byte[]', name: 'res_prefix' },
    { type: 'byte[]', name: 'res_suffix' },
  ];
  const state = [
    '    // The result as the covenant holds it. res_phase: 0 waiting for a result, 1 posted and open to',
    '    // challenge, 2 final, 3 refunds, 4 handed to the backup signers.',
    '    int res_phase = 0;',
    '    int res_value = 0;',
    `    byte[32] res_challenger = ${ZERO32};`,
    '    int res_bond = 0;',
  ].join('\n');
  const constants = [
    `    int constant RES_SIGNERS = ${s.signers};`,
    `    int constant RES_NEEDED = ${s.needed};`,
    `    int constant RES_TOLERANCE_BPS = ${s.toleranceBps};`,
    `    int constant RES_SETTLE = ${SETTLE_CODE(s.settle)};`,
    `    int constant RES_DECIMALS = ${s.decimals};`,
    `    int constant RES_HASH_SHA256 = ${s.hash === 'sha256' ? 1 : 0};`,
    `    int constant RES_MIN = ${s.min};`,
    `    int constant RES_MAX = ${s.max};`,
    `    int constant RES_FROM_DAA = ${s.fromDaa};`,
    `    int constant RES_WINDOW = ${s.window};`,
    `    int constant RES_CONFLICT = ${s.conflictNeeded};`,
    `    int constant RES_ON_CONFLICT = ${s.onConflict === 'backup' ? 1 : 0};`,
    `    int constant RES_BACKUP_SIGNERS = ${s.backupSigners};`,
    `    int constant RES_BACKUP_NEEDED = ${s.backupNeeded};`,
    `    int constant RES_BOND = ${s.bond};`,
    `    int constant RES_REFUND_DAA = ${s.refundDaa};`,
    `    int constant RES_STEP_FEE = ${s.stepFee};`,
  ].join('\n');
  const functions = [
    numFunction(s.decimals),
    keyFunction('res_key', signers),
    ...(backups.length ? [keyFunction('res_backup_key', backups)] : []),
    bitFunction(Math.max(s.signers, s.backupSigners || 0)),
    stepFunction(stateFields),
    [
      '    // Your own entries read the result with these. res_final() passes only once the result is final.',
      '    function res_final() : (int) {',
      '        require(res_phase == 2);',
      '        return (res_value);',
      '    }',
      '',
      '    // res_refunding() passes only once the covenant has moved to refunds.',
      '    function res_refunding() : (int) {',
      '        require(res_phase == 3);',
      '        return (1);',
      '    }',
    ].join('\n'),
  ];
  const entries = [];
  const windowed = s.window > 0n;
  // Post a result.
  entries.push([
    `    // Anyone posts a result signed by ${s.needed} of the ${s.signers} signers.${windowed ? ' It becomes final after the challenge window.' : ' It is final at once.'}`,
    `    entry res_post(${slotParams(s.needed, s)}) {`,
    '        require(res_phase == 0);',
    ...(s.fromDaa > 0n ? ['        require(tx.daa >= RES_FROM_DAA);'] : []),
    ...slotLines(s.needed, 'res_key', 'RES_SIGNERS', s, 'Signer'),
    ...settleLines(s.needed, s),
    ...boundLines(s),
    `        res_step(${windowed ? 1 : 2}, v, ${ZERO32}, 0, 0);`,
    '    }',
  ].join('\n'));
  if (windowed) {
    entries.push([
      '    // After the challenge window has passed with no challenge, anyone makes the posted result final.',
      '    entry res_finalize() {',
      '        require(res_phase == 1);',
      '        require(this.ageDaa >= RES_WINDOW);',
      `        res_step(2, res_value, ${ZERO32}, 0, 0);`,
      '    }',
    ].join('\n'));
    const conflictSettings = { ...s, agree: 'close' };
    const cLines = [];
    for (let i = 1; i <= s.conflictNeeded; i += 1) {
      if (s.agree === 'same') cLines.push(`        require(v${i} != res_value);`);
      else {
        cLines.push(`        int d${i} = v${i} - res_value;`, `        if (d${i} < 0) {`, `            d${i} = 0 - d${i};`, '        }', `        require(d${i} * 10000 > RES_TOLERANCE_BPS * res_value);`);
      }
    }
    entries.push([
      `    // While a posted result waits, ${s.conflictNeeded} ${s.conflictNeeded === 1 ? 'signer who signs' : 'signers who sign'} a different value stop it. The covenant then ${s.onConflict === 'backup' ? 'hands the result to the backup signers' : 'moves to refunds'}.`,
      `    entry res_conflict(${slotParams(s.conflictNeeded, conflictSettings)}) {`,
      '        require(res_phase == 1);',
      ...slotLines(s.conflictNeeded, 'res_key', 'RES_SIGNERS', conflictSettings, 'Conflicting signer'),
      ...cLines,
      `        res_step(${s.onConflict === 'backup' ? 4 : 3}, res_value, ${ZERO32}, 0, 0);`,
      '    }',
    ].join('\n'));
    if (s.bond > 0n) {
      entries.push([
        '    // While a posted result waits, anyone who adds RES_BOND to this coin hands the result to the backup',
        '    // signers. The bond goes back to the challenger key if they decide otherwise or never decide.',
        '    entry res_challenge(byte[32] challenger) {',
        '        require(res_phase == 1);',
        `        require(challenger != ${ZERO32});`,
        '        res_step(4, res_value, challenger, RES_BOND, RES_BOND);',
        '    }',
      ].join('\n'));
    }
    if (s.backupSigners > 0) {
      const agreeLine = s.agree === 'same'
        ? ['        if (v == res_value) {']
        : ['        int gap = v - res_value;', '        if (gap < 0) {', '            gap = 0 - gap;', '        }', '        if (gap * 10000 <= RES_TOLERANCE_BPS * res_value) {'];
      const bondBlock = s.bond > 0n ? [
        '        int paid = 0;',
        '        if (res_bond > 0) {',
        '            // The bond is lost to res_bond_to when the backup signers keep the posted result.',
        '            byte[32] to = res_challenger;',
        ...agreeLine.map((l) => `    ${l}`),
        '                to = byte[32](byte[](res_bond_to));',
        '            }',
        '            byte[36] bond_spk = new ScriptPubKeyP2PK(pubkey(to));',
        '            require(tx.outputs[1].scriptPubKey == byte[](bond_spk));',
        '            require(tx.outputs[1].value == res_bond);',
        '            paid = res_bond;',
        '        }',
      ] : ['        int paid = 0;'];
      entries.push([
        `    // The backup signers decide a result that was challenged: ${s.backupNeeded} of ${s.backupSigners} must sign. It is final at once.`,
        `    entry res_backup(${slotParams(s.backupNeeded, s)}) {`,
        '        require(res_phase == 4);',
        ...slotLines(s.backupNeeded, 'res_backup_key', 'RES_BACKUP_SIGNERS', s, 'Backup signer'),
        ...settleLines(s.backupNeeded, s),
        ...boundLines(s),
        ...bondBlock,
        `        res_step(2, v, ${ZERO32}, 0, 0 - paid);`,
        '    }',
      ].join('\n'));
    }
  }
  if (s.refundDaa > 0n) {
    const phases = s.backupSigners > 0 ? 'res_phase == 0 || res_phase == 4' : 'res_phase == 0';
    entries.push([
      `    // No final result by DAA ${s.refundDaa}: anyone moves the covenant to refunds.${s.bond > 0n ? ' A held bond goes back to its challenger.' : ''}`,
      '    entry res_refund() {',
      `        require(${phases});`,
      '        require(tx.daa >= RES_REFUND_DAA);',
      '        int paid = 0;',
      ...(s.bond > 0n ? [
        '        if (res_bond > 0) {',
        '            byte[36] back_spk = new ScriptPubKeyP2PK(pubkey(res_challenger));',
        '            require(tx.outputs[1].scriptPubKey == byte[](back_spk));',
        '            require(tx.outputs[1].value == res_bond);',
        '            paid = res_bond;',
        '        }',
      ] : []),
      `        res_step(3, res_value, ${ZERO32}, 0, 0 - paid);`,
      '    }',
    ].join('\n'));
  }
  return { ctor, state, constants, functions, entries };
}

const MARK_OPEN = '    // Result settings written by the signature rule in Build. Change them there or edit them here.';

/** A whole contract, for an empty editor. */
export function renderResolutionContract(s, name = 'Resolution') {
  const p = resolutionPieces(s);
  const ctor = p.ctor.map((c) => `${c.type} ${c.name}`).join(', ');
  return [
    'pragma silverscript ^0.1.0;',
    '',
    `contract ${name}(${ctor}) {`,
    MARK_OPEN,
    p.state,
    '',
    p.constants,
    '',
    p.functions.join('\n\n'),
    '',
    p.entries.join('\n\n'),
    '',
    '    // Write your own entries below. Pay out with res_final(), refund with res_refunding().',
    '}',
    '',
  ].join('\n');
}

function stateFieldsOf(body) {
  const out = [];
  const re = /^\s{4}(int|bool|byte|pubkey|string|byte\[\d*\])\s+(\w+)\s*=\s*[^;]+;/gm;
  let m = re.exec(body);
  while (m) {
    if (!/^res_/.test(m[2])) out.push(m[2]);
    m = re.exec(body);
  }
  return out;
}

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

/**
 * Puts the resolution into `source`. An empty buffer becomes a whole contract. An open contract
 * gets the constructor values, state, constants and helpers at its top and the entries at its end,
 * and the state step carries the contract's own state fields unchanged.
 */
export function applyResolution(source, input) {
  const checked = checkResolution(input);
  if (!checked.ok) return { ok: false, error: checked.error, source: String(source || '') };
  const s = checked.settings;
  if (s.attest !== 'value') return { ok: false, error: 'Not a value rule.', source: String(source || '') };
  const src = String(source || '');
  if (!src.trim()) return { ok: true, source: renderResolutionContract(s) };
  if (/\bres_phase\b/.test(src)) return { ok: false, error: 'This contract already has result settings. Remove them first, or change them in the rule.', source: src };
  const span = contractSpan(src);
  if (!span) return { ok: true, source: `${src.trimEnd()}\n\n${renderResolutionContract(s)}` };
  const body = src.slice(span.open + 1, span.close);
  const p = resolutionPieces(s, { stateFields: stateFieldsOf(body) });
  const have = span.m[2].split(',').map((x) => x.trim()).filter(Boolean);
  const names = new Set(have.map((x) => x.split(/\s+/).pop()));
  const clash = p.ctor.find((c) => names.has(c.name));
  if (clash) return { ok: false, error: `The contract already has a value named ${clash.name}.`, source: src };
  const ctor = [...have, ...p.ctor.map((c) => `${c.type} ${c.name}`)].join(', ');
  const head = `contract ${span.m[1]}(${ctor}) {`;
  const top = ['', MARK_OPEN, p.state, '', p.constants, '', p.functions.join('\n\n'), ''].join('\n');
  const tail = ['', p.entries.join('\n\n'), ''].join('\n');
  const before = src.slice(0, span.m.index);
  const out = `${before}${head}${top}${body.replace(/\s+$/, '\n')}${tail}}${src.slice(span.close + 1)}`;
  return { ok: true, source: out };
}

// ---------------------------------------------------------------------------------------------
// Reading the settings back from any source (Details).

function constantOf(src, name) {
  const m = new RegExp(`int\\s+constant\\s+${name}\\s*=\\s*(-?\\d+)\\s*;`).exec(src);
  return m ? BigInt(m[1]) : null;
}

const squash = (t) => String(t || '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();

/**
 * The result settings a source carries, or null when it has none. `matches` is true when every
 * piece the settings imply appears in the code as written, so the plain words are the code's.
 */
export function readResolution(source) {
  const src = String(source || '');
  if (!/\bres_phase\b/.test(src) || constantOf(src, 'RES_SIGNERS') === null) return null;
  const n = Number(constantOf(src, 'RES_SIGNERS'));
  const tol = Number(constantOf(src, 'RES_TOLERANCE_BPS') ?? -1n);
  const settleCode = Number(constantOf(src, 'RES_SETTLE') ?? 0n);
  const s = {
    attest: 'value',
    signers: n,
    needed: Number(constantOf(src, 'RES_NEEDED') ?? 0n),
    hash: constantOf(src, 'RES_HASH_SHA256') === 1n ? 'sha256' : 'blake2b',
    agree: tol < 0 ? 'same' : 'close',
    toleranceBps: tol,
    settle: SETTLE_RULES.find((r) => r.code === settleCode)?.id || 'middle',
    decimals: Number(constantOf(src, 'RES_DECIMALS') ?? 0n),
    min: constantOf(src, 'RES_MIN') ?? -1n,
    max: constantOf(src, 'RES_MAX') ?? -1n,
    fromDaa: constantOf(src, 'RES_FROM_DAA') ?? 0n,
    window: constantOf(src, 'RES_WINDOW') ?? 0n,
    conflictNeeded: Number(constantOf(src, 'RES_CONFLICT') ?? 0n),
    onConflict: constantOf(src, 'RES_ON_CONFLICT') === 1n ? 'backup' : 'refund',
    backupSigners: Number(constantOf(src, 'RES_BACKUP_SIGNERS') ?? 0n),
    backupNeeded: Number(constantOf(src, 'RES_BACKUP_NEEDED') ?? 0n),
    bond: constantOf(src, 'RES_BOND') ?? 0n,
    refundDaa: constantOf(src, 'RES_REFUND_DAA') ?? 0n,
    stepFee: constantOf(src, 'RES_STEP_FEE') ?? 0n,
  };
  let matches = false;
  try {
    const span = contractSpan(src);
    const body = span ? src.slice(span.open + 1, span.close) : src;
    const p = resolutionPieces(s, { stateFields: stateFieldsOf(body) });
    const code = squash(src);
    matches = [p.state, p.constants, ...p.functions, ...p.entries].every((piece) => code.includes(squash(piece)));
  } catch {
    matches = false;
  }
  return { settings: s, matches };
}
