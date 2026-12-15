// R1-G7, R1-G8, R2-G1, R1-G11 wiring in Studio. Node render, no browser.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArgInput, checkEntryArgs } from '../studioTools.jsx';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('typed argument fields (R1-G7)', () => {
  it('renders one control per kind', () => {
    const html = (type, value) => renderToStaticMarkup(<ArgInput type={type} value={value} onChange={() => {}} label="x" stateFields={[{ name: 'amount', type: 'int' }, { name: 'owner', type: 'fixed_bytes(32)' }]} />);
    expect(html('sig')).toContain('Your wallet fills this signature');
    expect(html('sig')).not.toContain('<input');
    expect(html('bool')).toContain('<select');
    expect(html('int')).toContain('inputMode="numeric"');
    expect(html('pubkey')).toContain('placeholder="32 bytes as hex"');
    expect(html('fixed_bytes(9)')).toContain('maxLength="20"');
    expect(html('array(int)', ['1', '2']).match(/data-arg-kind="int"/g)).toHaveLength(2);
    expect(html('array(int)')).toContain('Add item');
    expect(html('array(int,3)').match(/data-arg-kind="int"/g)).toHaveLength(3);
    expect(html('State', {})).toContain('data-arg-kind="state"');
    expect(html('State', {})).toContain('amount (whole number)');
  });
  it('checks values before a request is prepared', () => {
    const params = [{ name: 's', type: 'sig' }, { name: 'next', type: 'fixed_bytes(9)' }, { name: 'xs', type: 'array(int)' }];
    expect(checkEntryArgs(params, { next: '00' })).toEqual({ ok: false, reason: 'next: Enter exactly 9 bytes (18 hex characters).' });
    expect(checkEntryArgs(params, { next: '00'.repeat(9), xs: ['4'] })).toEqual({ ok: true, args: { next: '00'.repeat(9), xs: '["4"]' } });
    const tools = read('lib/studioTools.jsx');
    expect(tools).toContain('const typed = checkEntryArgs(params, args, stateFields);');
  });
});

describe('labels and state in Studio (R1-G8, R2-G1, R1-G11)', () => {
  const canvas = read('pages/StudioCanvas.jsx');
  const tools = read('lib/studioTools.jsx');
  it('shows readable entry names and keeps the raw name in the request', () => {
    expect(canvas).toContain('const human = humanEntryLabel(entry.name);');
    expect(canvas).toContain('data-entry-label>{human.label}</p>');
    expect(canvas).toContain('data-entry-add={entry.name}');
    expect(tools).toContain('entry: entry.name,');
  });
  it('never falls back to the raw entry name for button text', () => {
    expect(tools).toContain('const text = checked.ok ? checked.label : defaultEntryButtonText(entry.name);');
    expect(tools).not.toContain('checked.ok ? checked.label : entry.name');
    expect(canvas).toContain('label: defaultEntryButtonText(entryName)');
  });
  it('has a state view and the opcode listing per lock', () => {
    expect(canvas).toContain('data-state-view={lock.index + 1}');
    expect(canvas).toContain('<OpcodeListing hex={lock.redeem_hex}');
  });
});

describe("Code tab preview is dark", () => {
  it("starts the preview document and frame on the dark canvas", () => {
    expect(read("studio-code/codeSandbox.js")).toContain("<style>:root{color-scheme:dark}html,body{background:#05050a;color:#f3f5f8}</style>");
    expect(read("studio-code/code-workspace.css")).not.toContain("background: #fff;");
  });
});
