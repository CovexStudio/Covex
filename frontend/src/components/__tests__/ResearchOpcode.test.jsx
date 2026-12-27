import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { listOpcodes } from '../../lib/opcodeListing.js';
import { assertOpcodeOperation, OPCODE_OPERATIONS } from '../../lib/opcodePolicy.js';
import roadmap from '../../lib/roadmap.json';
import ResearchOpcode from '../ResearchOpcode.jsx';

function render(byte) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/opcodes?enabled=1&score=501&release=active']}>
      <ResearchOpcode byte={byte} />
    </MemoryRouter>,
  );
}

describe('OP1b read-only Atlas observations', () => {
  it.each(roadmap.opcodes)('explains why $name stays unavailable without reinterpreting historical bytes', op => {
    const byte = op.byte.slice(2).toLowerCase();
    const hex = '01' + byte + byte;
    const html = render('0x' + byte);
    expect(html).toMatch(/<details[^>]*>.*<summary[^>]*>Why is this unavailable on mainnet\?<\/summary>/);
    expect(html).toContain('research branch');
    expect(html).toContain('no activation date');
    expect(html).toContain('fictional');
    expect(html).toMatch(/499.*500/);
    expect(html).toMatch(/out of sync.*fresh/i);
    expect(html).toMatch(/synchronized.*500.*501/);
    expect(html).toContain('never enables');
    expect(html).toContain(roadmap.sources.parameters);
    expect(html).not.toMatch(/<(form|button|input|select)\b|href="\/(sandbox|wallet|studio)/);
    const history = html.split('Historical decode')[1];
    expect(history).toContain(roadmap.reference);
    expect(history).toContain(hex);
    expect(history).toContain(op.released);
    expect(history).not.toContain(op.name + '</code>');
    expect(listOpcodes(hex)).toMatchObject({
      cut:false, bytes:3,
      rows:[{kind:'push', offset:0, data:byte}, {kind:'op', offset:2, name:op.released, byte:Number(op.byte)}],
    });
    for (const operation of OPCODE_OPERATIONS) {
      const check = () => assertOpcodeOperation(hex, {operation, network:'mainnet', enabled:true, score:501});
      if (['inspect','reconcile','decode'].includes(operation)) expect(check).not.toThrow();
      else expect(check).toThrow(/at byte 2/);
    }
  });

  it('keeps the original bytes if the historical reference disagrees with the local decoder', () => {
    const row = roadmap.opcodes[0];
    const released = row.released;
    try {
      row.released = row.name;
      const history = render(row.byte).split('Historical decode')[1];
      expect(history).toContain('01dbdb');
      expect(history).toContain('check the matching release');
      expect(history).not.toContain('The final byte is');
    } finally {
      row.released = released;
    }
  });

  it.each(['0xa6','0xde','0x51','0xdbdb',undefined])('does not attach a proposal to %s', byte => {
    expect(render(byte)).toBe('');
  });
});
