// An optional operator-supplied pack of already published Chess programs.
// Only a matching source is passed to the public source generator. Constructor
// fixtures remain build inputs. See backend/src/chess_tables.rs for table layout.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const digest = /^[a-f0-9]{64}$/;
const bytes = /^(?:[a-f0-9]{2})+$/;
const roles = ['pawn', 'knight', 'vert', 'horiz', 'diag', 'king', 'castle', 'castle_challenge'];

function requireMatch(ok, message) {
  if (!ok) throw new Error('Chess source verification failed. ' + message);
}

function readFile(directory, name) {
  const file = path.join(directory, name);
  const stat = fs.lstatSync(file);
  requireMatch(stat.isFile() && stat.size <= 1024 * 1024, 'Expected a regular program or constructor file.');
  return fs.readFileSync(file);
}

function sourceFor(directory, names, stem, pin) {
  const versions = new RegExp('^' + stem + '(?:_v[0-9]+)?\\.sil$');
  for (const name of names.filter((file) => versions.test(file))) {
    const source = readFile(directory, name);
    if (createHash('sha256').update(source).digest('hex') === pin) {
      return { file: name, original: source.toString('utf8') };
    }
  }
  throw new Error('Chess source verification failed. Missing pinned program for ' + stem + '.');
}

function validate(tables) {
  requireMatch(Array.isArray(tables) && tables.length > 0, 'No tables in the registry.');
  const seen = new Set();
  for (const t of tables) {
    requireMatch(t.open?.template_hash === t.template_hash && !seen.has(t.template_hash), 'Incorrect or duplicate opening template.');
    seen.add(t.template_hash);
    requireMatch(Number.isSafeInteger(t.clock_initial) && t.clock_initial > 0, 'Missing initial clock.');
    requireMatch(Array.isArray(t.routes) && t.routes.length === roles.length &&
      t.routes.every((r, i) => r.selector === i && r.role === roles[i]) &&
      t.route_templates_hex === t.routes.map((r) => r.template_hash).join(''),
    'Expected the eight registered worker hashes in selector order.');
    for (const m of [t.open, t.mux, ...t.routes]) {
      requireMatch(digest.test(m?.source_sha256) && digest.test(m.template_hash) &&
        bytes.test(m.prefix_hex) && bytes.test(m.suffix_hex), 'Incomplete program pins.');
    }
  }
}

export function chessKind(reg, directory, version, pickFee) {
  validate(reg.tables);
  requireMatch(fs.lstatSync(directory).isDirectory(), 'Expected a source directory.');
  const names = fs.readdirSync(directory).sort();
  const cache = new Map();
  function program(m, stem, role, openingCtor) {
    const key = JSON.stringify([stem, m.template_hash, m.source_sha256, m.prefix_hex, m.suffix_hex, m.state_len, openingCtor]);
    if (cache.has(key)) return cache.get(key);
    const { file, original } = sourceFor(directory, names, stem, m.source_sha256);
    const ctor = openingCtor ?? JSON.parse(readFile(directory, stem + '.ctor.json').toString('utf8'));
    requireMatch(Array.isArray(ctor) && ctor.length > 0, 'Missing constructor for ' + stem + '.');
    const { source_sha256, template_hash, suffix_hex, prefix_hex } = m;
    const c = version(file, { source_sha256, ctor, template_hash, suffix_hex, prefix_hex }, role, original);
    requireMatch(c.verified && c.compiled_template_hash === template_hash &&
      c.suffix_hex === suffix_hex && c.prefix_hex === prefix_hex &&
      (m.state_len === undefined || c.state_len === m.state_len), 'Recompiled program differs for ' + stem + '.');
    const result = { ...c, template_hash };
    cache.set(key, result);
    return result;
  }

  const b = (hex) => ({ kind: 'bytes', value: [...Buffer.from(hex, 'hex')] });
  const z = () => b('00'.repeat(32));
  const versions = reg.tables.map((t) => {
    // Constructor state is illustrative. Only immutable program bytes and the
    // template hash are verified here. A live outpoint requires its own check.
    const ctor = [{ kind: 'int', value: t.clock_initial }, b(t.mux.template_hash), b(t.route_templates_hex),
      z(), z(), { kind: 'int', value: 50000000 }, { kind: 'int', value: 200 }, z(), z(), z()];
    const main = program(t.open, 'chess_open', 'main', ctor);
    const linked = [
      program(t.mux, 'chess_mux', 'router (ChessMux)'),
      ...t.routes.map((r) => program(r, 'chess_' + r.role, 'move worker: ' + r.role)),
    ];
    const { name, clock_initial, clock_mode, deposit_rule, seat } = t;
    const table = { name, clock_initial, clock_mode, deposit_rule, seat: seat && {
      forfeit_after_daa: seat.forfeit_after_daa, reveal_fee_cap_sompi: seat.reveal_fee_cap_sompi, rule: seat.rule,
    } };
    return { ...main, legacy: t.listed !== true, create_closed: t.listed !== true, table, fee: pickFee(t.fee), linked };
  });
  return { kind: 'chess', title: 'Kaspa Chess', contract: 'ChessOpen', shared_template: true, fee: pickFee(reg.tables[0].fee), versions, linked: [] };
}
