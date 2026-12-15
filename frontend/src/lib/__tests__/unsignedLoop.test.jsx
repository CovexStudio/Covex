import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { blake2b } from '@noble/hashes/blake2b';
import UnsignedLoopPanel from '../../components/UnsignedLoopPanel.jsx';
import { applyBuildFunction } from '../buildFunctions.js';
import { compileContinuation, DRAW_SOURCE } from '../continuationCompile.js';
import { HASHLOCK_RULE_ID, p0RuleIdForSource, RELATIVE_RULE_ID, SIGNATURE_RULE_ID, TIMELOCK_RULE_ID } from '../p0RuleRow.js';
import {
  CHANNEL_SOURCE,
  DEADMAN_SOURCE,
  HASHLOCK_SOURCE,
  HTLC_SOURCE,
  BINARY_SOURCE,
  RELATIVE_SOURCE,
  TIMELOCK_SOURCE,
} from '../studioAuthoring.js';
import { LABEL_UNCHECKED, LABEL_VERIFIED } from '../execVerify.js';
import { ADDRESS_VERSION, decodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import {
  CLOSED_PLAN_REASON,
  FUND_NOTE,
  SIGHASH_SLOT,
  SPEND_NOTE,
  STALE_PLAN_REASON,
  WITNESS_LIST_NOTE,
  fundAmountLine,
  sompiKasLabel,
  witnessSlots,
  unsignedPlan,
} from '../unsignedLoop.js';
import { resolveSilverc } from '../testPinnedBinaries.js';

const SILVERC = resolveSilverc();

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function compileSampleSource(source) {
  const bin = SILVERC;
  const sha = createHash('sha256').update(readFileSync(bin)).digest('hex');
  const dir = mkdtempSync(join(tmpdir(), 'covex-unsigned-'));
  try {
    const file = join(dir, 'source.sil');
    const out = join(dir, 'out.json');
    writeFileSync(file, source);
    const ran = spawnSync(bin, [file, '-o', out], { encoding: 'utf8' });
    const artifact = ran.status === 0 ? JSON.parse(readFileSync(out, 'utf8')) : null;
    return { status: ran.status, sha, stderr: ran.stderr, stdout: ran.stdout, artifact };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function compileSample(kind) {
  const bin = SILVERC;
  const sha = createHash('sha256').update(readFileSync(bin)).digest('hex');
  const root = fileURLToPath(new URL(`../../../../backend/toccata-engine/samples/phase1/${kind}/`, import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'covex-unsigned-'));
  try {
    const out = join(dir, 'out.json');
    const ctor = join(root, 'ctor.json');
    const args = [join(root, 'source.sil'), '-o', out];
    try {
      readFileSync(ctor);
      args.splice(1, 0, '--constructor-args', ctor);
    } catch {
      // A sample with no constructor file compiles from the source alone.
    }
    const ran = spawnSync(bin, args, { encoding: 'utf8' });
    const artifact = ran.status === 0 ? JSON.parse(readFileSync(out, 'utf8')) : null;
    return { status: ran.status, sha, stderr: ran.stderr, stdout: ran.stdout, artifact };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function redeemHex(artifact) {
  const name = Object.keys(artifact.contracts)[0];
  return artifact.contracts[name].compiled.bytecode
    .map((byte) => Number(byte).toString(16).padStart(2, '0'))
    .join('');
}

const P0 = Object.freeze({
  singlesig: [['spend', 's', 'sig']],
  hashlock: [['spend', 's', 'sig'], ['spend', 'pre', 'bytes']],
  timelock: [['withdraw', 's', 'sig']],
  relative_timelock: [['withdraw', 's', 'sig']],
  htlc: [['claim', 's', 'sig'], ['claim', 'pre', 'bytes'], ['refund', 's', 'sig']],
  channel: [['coop', 'sa', 'sig'], ['coop', 'sb', 'sig'], ['timeout', 's', 'sig']],
  deadman: [['claim', 's', 'sig'], ['inherit', 's', 'sig']],
  binary_oracle_select: [
    ['outcomeA', 's', 'sig'],
    ['outcomeA', 'pre', 'bytes'],
    ['outcomeB', 's', 'sig'],
    ['outcomeB', 'pre', 'bytes'],
    ['refund', 's', 'sig'],
  ],
});

describe('unsigned plan', () => {
  it('names no address for a covenant template', () => {
    const plan = unsignedPlan({
      compile: {
        success: true,
        covenant_template: true,
        language: 'silverscript',
        script_hex: '51',
        p2sh_script_hex: 'aa20' + 'ab'.repeat(32) + '87',
        address: 'kaspa:qqtemplatedoesnotlock',
        exec_verified: true,
      },
    });
    expect(plan.ok).toBe(false);
    expect(plan.address).toBe(null);
    expect(plan.p2sh_script_hex).toBe(null);
    expect(plan.reason).toContain('does not show a lock address');
    expect(plan.broadcast).toBe(false);
    expect(plan.exec_verified).toBe(false);
  });

  it.skipIf(!SILVERC)('binds every P0 sample from production silverc without signing or posting', () => {
    for (const [kind, expectSlots] of Object.entries(P0)) {
      const ran = compileSample(kind);
      expect(ran.sha.startsWith('1548bbdd'), ran.stderr || ran.stdout).toBe(true);
      expect(ran.status, `${kind} ${ran.stderr || ran.stdout}`).toBe(0);
      const hex = redeemHex(ran.artifact);
      const plan = unsignedPlan({
        compile: {
          success: true,
          language: 'silverscript',
          script_hex: hex,
          abi: ran.artifact,
          exec_verified: true,
          verification: 'exec-verified',
          preflight: 'on',
        },
        amountSompi: '100000000',
      });
      expect(plan.ok, kind).toBe(true);
      expect(plan.signed).toBe(false);
      expect(plan.broadcast).toBe(false);
      expect(plan.exec_verified).toBe(false);
      expect(plan.verification).toBe('unchecked');
      expect(plan.prepare_spend_called).toBe(false);
      expect(plan.submitted).toBe(false);
      expect(plan.label).toBe(LABEL_UNCHECKED);
      expect(plan.label).not.toBe(LABEL_VERIFIED);
      expect(plan.redeem_hex).toBe(hex);
      expect(plan.address.startsWith('kaspa:')).toBe(true);
      expect(plan.p2sh_script_hex.startsWith('aa20')).toBe(true);
      expect(plan.p2sh_script_hex.endsWith('87')).toBe(true);
      const decoded = decodeKaspaAddress(plan.address);
      expect(decoded.version).toBe(ADDRESS_VERSION.SCRIPT_HASH);
      const hash = blake2b(Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16))), { dkLen: 32 });
      expect([...decoded.payload]).toEqual([...hash]);
      expect(plan.fund.submitted).toBe(false);
      expect(plan.fund.amount_sompi).toBe('100000000');
      expect(plan.spend.prepare_spend_called).toBe(false);
      expect(plan.witness.map((slot) => [slot.entry, slot.name, slot.type_name])).toEqual(expectSlots);
      for (const slot of plan.witness) {
        expect(slot.holds_key).toBe(false);
        expect(slot.value).toBe(null);
        if (slot.type_name === 'sig') expect(slot.text).toBe(SIGHASH_SLOT);
      }
      expect(JSON.stringify(plan)).not.toMatch(/seed|wif|mnemonic|private_key|xprv/i);
    }
  });

  it('keeps a bad amount, a secret field, and a bare 0xa6 off the success path', () => {
    const compile = {
      success: true,
      language: 'silverscript',
      script_hex: '51',
      abi: { abi: [{ name: 'spend', inputs: [{ name: 's', type_name: 'sig' }] }] },
    };
    const open = unsignedPlan({ compile, amountSompi: '' });
    expect(open.ok).toBe(true);
    expect(open.fund.amount_sompi).toBe(null);
    expect(open.fund.ok).toBe(true);
    expect(open.witness[0].text).toBe(SIGHASH_SLOT);

    const bad = unsignedPlan({ compile, amountSompi: '0' });
    expect(bad.ok).toBe(true);
    expect(bad.fund.ok).toBe(false);
    expect(bad.fund.submitted).toBe(false);
    expect(bad.fund.amount_sompi).toBe(null);

    const secret = unsignedPlan({
      compile: {
        ...compile,
        abi: { abi: [{ name: 'spend', inputs: [{ name: 'wif', type_name: 'bytes' }] }] },
      },
    });
    expect(secret.ok).toBe(false);
    expect(secret.redeem_hex).toBe(null);
    expect(secret.prepare_spend_called).toBe(false);

    const bare = unsignedPlan({ compile: { ...compile, script_hex: 'a6' } });
    expect(bare.ok).toBe(false);
    expect(bare.reason).toContain('0xa6');

    const closed = unsignedPlan({});
    expect(closed.reason).toBe(CLOSED_PLAN_REASON);
    const stale = unsignedPlan({ compile, blockedReason: STALE_PLAN_REASON });
    expect(stale.reason).toBe(STALE_PLAN_REASON);
    expect(stale.redeem_hex).toBe(null);

    const clash = unsignedPlan({
      compile: { ...compile, p2sh_script_hex: `aa20${'00'.repeat(32)}87` },
    });
    expect(clash.ok).toBe(true);
    expect(clash.address).toBe(null);
    expect(clash.p2sh_script_hex).toBe(null);
    expect(witnessSlots(null).ok).toBe(false);
  });

  it('names the continuation draw only when the compiled lock matches the redeem', () => {
    const compiled = compileContinuation(DRAW_SOURCE);
    const plan = unsignedPlan({ compile: compiled });
    expect(plan.ok).toBe(true);
    expect(plan.address).toBe(compiled.address);
    expect(plan.p2sh_script_hex).toBe(compiled.p2sh_script_hex);
    expect(plan.witness_note).toContain('no ABI');
    expect(plan.exec_verified).toBe(false);
    expect(plan.spend.note).toBe(SPEND_NOTE);
  });

  it('renders the sighash placeholder and no verified label', () => {
    const html = renderToStaticMarkup(
      <UnsignedLoopPanel
        compile={{
          success: true,
          language: 'silverscript',
          script_hex: '51',
          exec_verified: true,
          abi: { abi: [{ name: 'spend', inputs: [{ name: 's', type_name: 'sig' }] }] },
        }}
      />,
    );
    expect(html).toContain('data-unsigned-plan="open"');
    expect(html).toContain('data-p0-row="closed"');
    expect(html).toContain('data-prepare-spend="false"');
    expect(html).toContain('data-broadcast="false"');
    expect(html).toContain('data-exec-verified="false"');
    expect(html).toContain(SIGHASH_SLOT);
    expect(html).toContain(WITNESS_LIST_NOTE);
    expect(html).toContain('Entry spend');
    expect(html).toContain('Redeem script');
    expect(html).toContain('aria-label="Copy Redeem script"');
    expect(html).toContain('P2SH address');
    expect(html).toContain('Lock script');
    expect(html).toContain('data-redeem-hex="true"');
    expect(html).toContain(LABEL_UNCHECKED);
    expect(html).not.toContain(LABEL_VERIFIED);
    expect(html).toContain('aria-label="Fund amount in sompi"');
    expect(html).not.toMatch(/type="password"|type="file"|seed|wif|mnemonic/i);
    const closed = renderToStaticMarkup(<UnsignedLoopPanel />);
    expect(closed).toContain('data-unsigned-plan="closed"');
    expect(closed).toContain(CLOSED_PLAN_REASON);
    expect(closed).not.toContain(LABEL_VERIFIED);
    expect(read('../../components/SilverTerminal.jsx')).toContain('UnsignedLoopPanel');
    expect(read('../../components/SilverTerminal.jsx')).toContain('STALE_PLAN_REASON');
  });

  it.skipIf(!SILVERC)('binds the signature rule as an unsigned plan and leaves a nearby edit untagged', () => {
    const source = applyBuildFunction('', SIGNATURE_RULE_ID);
    expect(p0RuleIdForSource(source)).toBe('signature');
    expect(p0RuleIdForSource(`${source}\nrequire(true);`)).toBe('');
    expect(p0RuleIdForSource('')).toBe('');
    const ran = compileSampleSource(source);
    expect(ran.sha.startsWith('1548bbdd'), ran.stderr || ran.stdout).toBe(true);
    expect(ran.status, ran.stderr || ran.stdout).toBe(0);
    const hex = redeemHex(ran.artifact);
    const plan = unsignedPlan({
      compile: {
        success: true,
        language: 'silverscript',
        script_hex: hex,
        abi: ran.artifact,
        exec_verified: true,
        verification: 'exec-verified',
        preflight: 'on',
      },
      amountSompi: '100000000',
    });
    expect(plan.ok).toBe(true);
    expect(plan.signed).toBe(false);
    expect(plan.broadcast).toBe(false);
    expect(plan.exec_verified).toBe(false);
    expect(plan.prepare_spend_called).toBe(false);
    expect(plan.submitted).toBe(false);
    expect(plan.label).toBe(LABEL_UNCHECKED);
    expect(plan.witness.map((slot) => [slot.entry, slot.name, slot.type_name])).toEqual([
      ['spend', 's', 'sig'],
      ['spend', 'owner', 'pubkey'],
    ]);
    const html = renderToStaticMarkup(
      <UnsignedLoopPanel
        ruleId="signature"
        compile={{
          success: true,
          language: 'silverscript',
          script_hex: hex,
          abi: ran.artifact,
        }}
      />,
    );
    expect(html).toContain('data-p0-row="signature"');
    expect(html).toContain('data-p0-note="signature"');
    expect(html).toContain('data-prepare-spend="false"');
    expect(html).toContain('data-broadcast="false"');
    expect(html).toContain('data-exec-verified="false"');
    expect(html).toContain(SIGHASH_SLOT);
    expect(html).not.toContain(LABEL_VERIFIED);
    expect(read('../../components/SilverTerminal.jsx')).toContain('p0RuleIdForSource');
  });

  it.skipIf(!SILVERC)('binds the hashlock sample as an unsigned plan and leaves a nearby edit untagged', () => {
    const phase1 = read('../../../../backend/toccata-engine/samples/phase1/hashlock/source.sil');
    expect(p0RuleIdForSource(HASHLOCK_SOURCE)).toBe(HASHLOCK_RULE_ID);
    expect(p0RuleIdForSource(phase1)).toBe('hashlock');
    expect(p0RuleIdForSource(`${HASHLOCK_SOURCE}\nrequire(true);`)).toBe('');
    expect(p0RuleIdForSource(applyBuildFunction('', SIGNATURE_RULE_ID))).toBe('signature');
    const ran = compileSample('hashlock');
    expect(ran.sha.startsWith('1548bbdd'), ran.stderr || ran.stdout).toBe(true);
    expect(ran.status, ran.stderr || ran.stdout).toBe(0);
    const hex = redeemHex(ran.artifact);
    const plan = unsignedPlan({
      compile: {
        success: true,
        language: 'silverscript',
        script_hex: hex,
        abi: ran.artifact,
        exec_verified: true,
        verification: 'exec-verified',
        preflight: 'on',
      },
      amountSompi: '100000000',
    });
    expect(plan.ok).toBe(true);
    expect(plan.signed).toBe(false);
    expect(plan.broadcast).toBe(false);
    expect(plan.exec_verified).toBe(false);
    expect(plan.prepare_spend_called).toBe(false);
    expect(plan.submitted).toBe(false);
    expect(plan.label).toBe(LABEL_UNCHECKED);
    expect(plan.witness.map((slot) => [slot.entry, slot.name, slot.type_name])).toEqual([
      ['spend', 's', 'sig'],
      ['spend', 'pre', 'bytes'],
    ]);
    const html = renderToStaticMarkup(
      <UnsignedLoopPanel
        ruleId="hashlock"
        compile={{
          success: true,
          language: 'silverscript',
          script_hex: hex,
          abi: ran.artifact,
        }}
      />,
    );
    expect(html).toContain('data-p0-row="hashlock"');
    expect(html).toContain('data-p0-note="hashlock"');
    expect(html).toContain('data-prepare-spend="false"');
    expect(html).toContain('data-broadcast="false"');
    expect(html).toContain('data-exec-verified="false"');
    expect(html).toContain('data-signed="false"');
    expect(html).toContain(SIGHASH_SLOT);
    expect(html).toContain('witness bytes, not a key');
    expect(html).not.toContain(LABEL_VERIFIED);
    expect(html).not.toMatch(/type="password"|type="file"|seed|wif|mnemonic|private_key|xprv/i);
  });

  it.skipIf(!SILVERC)('binds the timelock sample as an unsigned plan and leaves a nearby edit untagged', () => {
    const phase1 = read('../../../../backend/toccata-engine/samples/phase1/timelock/source.sil');
    expect(p0RuleIdForSource(TIMELOCK_SOURCE)).toBe(TIMELOCK_RULE_ID);
    expect(p0RuleIdForSource(phase1)).toBe('timelock');
    expect(p0RuleIdForSource(`${TIMELOCK_SOURCE}\nrequire(true);`)).toBe('');
    expect(p0RuleIdForSource(HASHLOCK_SOURCE)).toBe('hashlock');
    expect(p0RuleIdForSource(applyBuildFunction('', SIGNATURE_RULE_ID))).toBe('signature');
    const ran = compileSample('timelock');
    expect(ran.sha.startsWith('1548bbdd'), ran.stderr || ran.stdout).toBe(true);
    expect(ran.status, ran.stderr || ran.stdout).toBe(0);
    const hex = redeemHex(ran.artifact);
    const plan = unsignedPlan({
      compile: {
        success: true,
        language: 'silverscript',
        script_hex: hex,
        abi: ran.artifact,
        exec_verified: true,
        verification: 'exec-verified',
        preflight: 'on',
      },
      amountSompi: '100000000',
    });
    expect(plan.ok).toBe(true);
    expect(plan.signed).toBe(false);
    expect(plan.broadcast).toBe(false);
    expect(plan.exec_verified).toBe(false);
    expect(plan.prepare_spend_called).toBe(false);
    expect(plan.submitted).toBe(false);
    expect(plan.label).toBe(LABEL_UNCHECKED);
    expect(plan.witness.map((slot) => [slot.entry, slot.name, slot.type_name])).toEqual([
      ['withdraw', 's', 'sig'],
    ]);
    const html = renderToStaticMarkup(
      <UnsignedLoopPanel
        ruleId="timelock"
        compile={{
          success: true,
          language: 'silverscript',
          script_hex: hex,
          abi: ran.artifact,
        }}
      />,
    );
    expect(html).toContain('data-p0-row="timelock"');
    expect(html).toContain('data-p0-note="timelock"');
    expect(html).toContain('The score stays in the script.');
    expect(html).toContain('data-prepare-spend="false"');
    expect(html).toContain('data-broadcast="false"');
    expect(html).toContain('data-exec-verified="false"');
    expect(html).toContain('data-signed="false"');
    expect(html).toContain(SIGHASH_SLOT);
    expect(html).not.toContain(LABEL_VERIFIED);
    expect(html).not.toMatch(/type="password"|type="file"|seed|wif|mnemonic|private_key|xprv/i);
  });

  it.skipIf(!SILVERC)('binds the relative timelock sample as an unsigned plan and leaves a nearby edit untagged', () => {
    const phase1 = read('../../../../backend/toccata-engine/samples/phase1/relative_timelock/source.sil');
    expect(p0RuleIdForSource(RELATIVE_SOURCE)).toBe(RELATIVE_RULE_ID);
    expect(p0RuleIdForSource(phase1)).toBe('relative_timelock');
    expect(p0RuleIdForSource(`${RELATIVE_SOURCE}\nrequire(true);`)).toBe('');
    expect(p0RuleIdForSource(TIMELOCK_SOURCE)).toBe('timelock');
    expect(p0RuleIdForSource(HASHLOCK_SOURCE)).toBe(HASHLOCK_RULE_ID);
    const ran = compileSample('relative_timelock');
    expect(ran.sha.startsWith('1548bbdd'), ran.stderr || ran.stdout).toBe(true);
    expect(ran.status, ran.stderr || ran.stdout).toBe(0);
    const hex = redeemHex(ran.artifact);
    const plan = unsignedPlan({
      compile: {
        success: true,
        language: 'silverscript',
        script_hex: hex,
        abi: ran.artifact,
        exec_verified: true,
        verification: 'exec-verified',
        preflight: 'on',
      },
      amountSompi: '100000000',
    });
    expect(plan.ok).toBe(true);
    expect(plan.signed).toBe(false);
    expect(plan.broadcast).toBe(false);
    expect(plan.exec_verified).toBe(false);
    expect(plan.prepare_spend_called).toBe(false);
    expect(plan.submitted).toBe(false);
    expect(plan.label).toBe(LABEL_UNCHECKED);
    expect(plan.witness.map((slot) => [slot.entry, slot.name, slot.type_name])).toEqual([
      ['withdraw', 's', 'sig'],
    ]);
    const html = renderToStaticMarkup(
      <UnsignedLoopPanel
        ruleId="relative_timelock"
        compile={{
          success: true,
          language: 'silverscript',
          script_hex: hex,
          abi: ran.artifact,
        }}
      />,
    );
    expect(html).toContain('data-p0-row="relative_timelock"');
    expect(html).toContain('data-p0-note="relative_timelock"');
    expect(html).toContain('The output age stays in the script.');
    expect(html).toContain('data-prepare-spend="false"');
    expect(html).toContain('data-broadcast="false"');
    expect(html).toContain('data-exec-verified="false"');
    expect(html).toContain('data-signed="false"');
    expect(html).toContain(SIGHASH_SLOT);
    expect(html).not.toContain(LABEL_VERIFIED);
    expect(html).not.toMatch(/type="password"|type="file"|seed|wif|mnemonic|private_key|xprv/i);
  });

  it.skipIf(!SILVERC)('binds the remaining P0 samples as unsigned plans and leaves a nearby edit untagged', () => {
    const rows = [
      {
        id: 'htlc',
        source: HTLC_SOURCE,
        note: 'The score stays in the script.',
        slots: [['claim', 's', 'sig'], ['claim', 'pre', 'bytes'], ['refund', 's', 'sig']],
      },
      {
        id: 'channel',
        source: CHANNEL_SOURCE,
        note: 'The score stays in the script.',
        slots: [['coop', 'sa', 'sig'], ['coop', 'sb', 'sig'], ['timeout', 's', 'sig']],
      },
      {
        id: 'deadman',
        source: DEADMAN_SOURCE,
        note: 'The score stays in the script.',
        slots: [['claim', 's', 'sig'], ['inherit', 's', 'sig']],
      },
      {
        id: 'binary_oracle_select',
        source: BINARY_SOURCE,
        note: 'The output age stays in the script.',
        slots: [
          ['outcomeA', 's', 'sig'],
          ['outcomeA', 'pre', 'bytes'],
          ['outcomeB', 's', 'sig'],
          ['outcomeB', 'pre', 'bytes'],
          ['refund', 's', 'sig'],
        ],
      },
    ];
    for (const row of rows) {
      const phase1 = read(`../../../../backend/toccata-engine/samples/phase1/${row.id}/source.sil`);
      expect(p0RuleIdForSource(row.source), row.id).toBe(row.id);
      expect(p0RuleIdForSource(phase1), row.id).toBe(row.id);
      expect(p0RuleIdForSource(`${row.source}\nrequire(true);`), row.id).toBe('');
      const ran = compileSample(row.id);
      expect(ran.sha.startsWith('1548bbdd'), `${row.id} ${ran.stderr || ran.stdout}`).toBe(true);
      expect(ran.status, `${row.id} ${ran.stderr || ran.stdout}`).toBe(0);
      const hex = redeemHex(ran.artifact);
      const plan = unsignedPlan({
        compile: {
          success: true,
          language: 'silverscript',
          script_hex: hex,
          abi: ran.artifact,
          exec_verified: true,
          verification: 'exec-verified',
          preflight: 'on',
        },
        amountSompi: '100000000',
      });
      expect(plan.ok, row.id).toBe(true);
      expect(plan.signed, row.id).toBe(false);
      expect(plan.broadcast, row.id).toBe(false);
      expect(plan.exec_verified, row.id).toBe(false);
      expect(plan.prepare_spend_called, row.id).toBe(false);
      expect(plan.submitted, row.id).toBe(false);
      expect(plan.label, row.id).toBe(LABEL_UNCHECKED);
      expect(plan.witness.map((slot) => [slot.entry, slot.name, slot.type_name]), row.id).toEqual(row.slots);
      const html = renderToStaticMarkup(
        <UnsignedLoopPanel
          ruleId={row.id}
          compile={{
            success: true,
            language: 'silverscript',
            script_hex: hex,
            abi: ran.artifact,
          }}
        />,
      );
      expect(html, row.id).toContain(`data-p0-row="${row.id}"`);
      expect(html, row.id).toContain(`data-p0-note="${row.id}"`);
      expect(html, row.id).toContain(row.note);
      expect(html, row.id).toContain('data-prepare-spend="false"');
      expect(html, row.id).toContain('data-broadcast="false"');
      expect(html, row.id).toContain('data-exec-verified="false"');
      expect(html, row.id).toContain('data-signed="false"');
      expect(html, row.id).toContain(SIGHASH_SLOT);
      expect(html, row.id).not.toContain(LABEL_VERIFIED);
      expect(html, row.id).not.toMatch(/type="password"|type="file"|seed|wif|mnemonic|private_key|xprv/i);
    }
    expect(p0RuleIdForSource(TIMELOCK_SOURCE)).toBe('timelock');
    expect(p0RuleIdForSource(RELATIVE_SOURCE)).toBe(RELATIVE_RULE_ID);
    expect(p0RuleIdForSource(HASHLOCK_SOURCE)).toBe(HASHLOCK_RULE_ID);
    expect(p0RuleIdForSource(applyBuildFunction('', SIGNATURE_RULE_ID))).toBe('signature');
  });

  it('names an exact KAS amount and leaves a bad count blank', () => {
    expect(sompiKasLabel(null)).toBe('');
    expect(sompiKasLabel('')).toBe('');
    expect(sompiKasLabel('0')).toBe('');
    expect(sompiKasLabel('1.5')).toBe('');
    expect(sompiKasLabel('100000000')).toBe('1 KAS');
    expect(sompiKasLabel('150000000')).toBe('1.5 KAS');
    expect(sompiKasLabel('1')).toBe('0.00000001 KAS');
    expect(sompiKasLabel('101')).toBe('0.00000101 KAS');
    const named = fundAmountLine(
      { ok: true, amount_sompi: '100000000', note: FUND_NOTE, reason: '' },
      sompiKasLabel('100000000'),
    );
    expect(named).toBe('Fund intent only. Nothing is posted. 100000000 sompi (1 KAS).');
    expect(fundAmountLine({ ok: true, amount_sompi: null, note: FUND_NOTE, reason: '' }, '')).toBe(FUND_NOTE);
    expect(fundAmountLine({ ok: false, amount_sompi: null, note: FUND_NOTE, reason: 'closed' }, '1 KAS')).toBe('closed');
  });
});
