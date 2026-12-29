import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import OpcodeCookbook from '../OpcodeCookbook.jsx';
import { BUTTON_OPCODE_NAMES } from '../../lib/studioOpcodeKit.js';

const SRC = readFileSync(fileURLToPath(new URL('../OpcodeCookbook.jsx', import.meta.url)), 'utf8');
const APP = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');

describe('opcode cookbook', () => {
  it('is a Learn route with ten protocol machines and closed-path honesty', () => {
    expect(APP).toContain("const OpcodeCookbook = lazy(() => import('./pages/OpcodeCookbook'))");
    expect(APP).toContain('path="/opcodes"');
    expect(APP).toContain('<Route path="/cookbook" element={<Navigate to="/opcodes" replace />} />');
    expect(readFileSync(fileURLToPath(new URL('../../components/LearnMenu.jsx', import.meta.url)), 'utf8')).toContain("['Opcodes', '/opcodes']");
    expect(SRC).toContain('Every opcode Kaspa');
    expect(SRC).toContain('text-kaspa-green light:text-teal-700">names');
    expect(SRC).toContain('Ten compiling locks');
    expect(SRC).toContain('displayedOpcodeName');
    expect(SRC).toContain("data-compiles={row.button ? 'yes' : 'no'}");
    expect(SRC).toContain('applyBuildFunction');
    expect(SRC).toContain('Open on Build');
    expect(SRC).toContain('/sandbox?rule=');
    expect(SRC).toContain("rule: 'signature'");
    expect(SRC).toContain("rule: 'deadline'");
    expect(SRC).toContain("rule: 'age'");
    expect(SRC).toContain("rule: 'blake2b'");
    expect(SRC).toContain("rule: 'both'");
    expect(SRC).toContain("rule: 'two-of-3'");
    expect(SRC).toContain("rule: 'owner'");
    expect(SRC).toContain('Single-key');
    expect(SRC).toContain('Absolute DAA lock');
    expect(SRC).toContain('Relative lock');
    expect(SRC).toContain('Hashlock');
    expect(SRC).toContain('HTLC / sealed payment');
    expect(SRC).toContain('2-of-2 channel');
    expect(SRC).toContain('Multisig threshold');
    expect(SRC).toContain('Dead-man switch');
    expect(SRC).toContain('Time decay');
    expect(SRC).toContain('Conditional outcome');
    expect(SRC).toContain('Closed on this compiler');
    // G13 (details stream 2026-12-10): a renewing lock and a member list compile today, so the page no longer calls them closed.
    expect(SRC).not.toContain('A pay list and a refreshing lock');
    expect(SRC).not.toContain('It cannot remember an open roster');
    expect(SRC).toContain('validateOutputState');
    expect(SRC).toContain('Merkle root');
    expect(SRC).toContain('#compiler-limits');
    expect(SRC).toContain('lockingBytecode');
    expect(SRC).not.toContain('ticket-draw');
    expect(SRC).not.toContain('append-one');
    expect(SRC).not.toContain('Twelve compiling rules');
    expect(SRC).not.toContain('Lucky Kaspian');
    expect(SRC).not.toContain('Raffle King');
    expect(SRC).not.toContain('50-seat');
    expect(SRC).not.toContain('10-ticket');
    expect(SRC).not.toContain('1,000-ticket');
    expect(SRC).not.toContain('10,000-seat');
    expect(SRC).not.toContain('parimutuel');
    expect(SRC).not.toContain('daaToApproxDuration');
    expect(SRC).toContain('compilingOpcodeButtons');
    expect(SRC).toContain('Every opcode Kaspa <span className="text-kaspa-green light:text-teal-700">names</span>.');
    expect(SRC).toContain('Does not run');
    expect(SRC).toContain('data-testid="cookbook-opcodes"');
    // A missing emission in the checked corpus cannot prove the compiler
    // will never emit that byte. Show evidence per instruction instead.
    expect(SRC).not.toContain('Production silverc v1.0.0 does not emit that byte');
    expect(SRC).toContain('No direct example in the checked sources');
    expect(SRC).toContain('This example uses other instructions.');
    expect(SRC).toContain('<OpcodeEvidence row={row} />');
    expect(SRC).toContain('<OpcodeProbes row={row} />');
  });

  it('distinguishes the reference node from historical inspection in Covex', () => {
    const matrix = JSON.parse(readFileSync(new URL('../../../../docs/opcode-capabilities.json', import.meta.url), 'utf8'));
    const available = matrix.instructions.filter(row => row.canSucceedWhenReached).length;
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(OpcodeCookbook)));
    const text = part => part.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const hero = text(html.match(/<header class="lx-hero">[\s\S]*?<\/header>/)[0]);
    const legend = text(html.match(/<div class="lx-legend">[\s\S]*?<\/div>/)[0]);
    expect(available).toBe(205);
    expect(hero).toContain(available + ' can run in Rusty Kaspa v' + matrix.network.node);
    expect(hero).toContain('The node count includes 0xa6. Covex keeps that byte for historical inspection only.');
    expect(legend).toContain('Historical inspection only 1');
    expect(legend).toContain('Does not run 46');
    expect(legend).toContain('Fails if run 5');
    expect(html).toMatch(/id="op-OpZkPrecompile"[^>]*data-compiles="no"[^>]*data-status="off"/);
  });

  it('counts each byte once in the legend and distinguishes rendered rows from all Build emissions', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(OpcodeCookbook)));
    const legend = html.match(/<div class="lx-legend">[\s\S]*?<\/div>/)[0];
    const counts = [...legend.matchAll(/(\d+)<\/span>/g)].map(match => Number(match[1]));
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(256);
    expect(legend).toContain('Build rule 81');
    expect(html).toMatch(/id="op-OpReturn"[^>]*data-compiles="yes"[^>]*data-status="warn"/);
    expect(html).toContain('82</p><p class="lx-stat-label">emitted by Build rules');
    const visible = (html.match(/class="lx-op-hit"/g) || []).length;
    expect(visible).toBeLessThan(256);
    expect(html).toContain(visible + ' of 256 shown');
  });

  it('lists every opcode Kaspa names', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(OpcodeCookbook)));
    const count = Number(html.match(/data-opcode-count="(\d+)"/)?.[1]);
    expect(count).toBe(256);
    expect(count).toBeGreaterThan(BUTTON_OPCODE_NAMES.length);
    expect(html).toContain('data-compiles="yes"');
    expect(html).toContain('data-compiles="no"');
    expect(html).toContain('data-executes="no"');
    expect(html).toContain('OpCheckSig');
    expect(html).toContain('OpLeft');
    expect(html).toContain('>OpData1<');
    expect(html).toContain('data-testid="cookbook-machine"');
    expect(html).toContain('id="op-OpCheckSig"');
    expect(html).toContain('sig key → bool');
    expect(html).toContain('data-status="studio"');
    expect(html).toContain('data-status="same"');
    expect(html).toContain('Compiles in Studio');
    expect(html).toContain('Same logic compiles');
    expect(html).toMatch(/id="op-OpInputCovenantId"[^>]*data-status="studio"/);
    expect(html).toMatch(/id="op-OpCheckMultiSig"[^>]*data-status="same"/);
  });
});
