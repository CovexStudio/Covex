import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { deriveAbiPanel, DECLARED_LOGIC_WORDING, KNOWN_ABI_FIELDS } from '../deriveAbiPanel.js';
import DeclaredLogicPanel from '../../../components/DeclaredLogicPanel.jsx';

// Tier B oracle (Atlas phase 4):
//  1. GOLDEN derivation - the fixture silverc document (captured byte-true from the real
//     toolchain, see the fixture's _captured note) derives to an expected panel model,
//     byte-stable. Regenerate deliberately with UPDATE_GOLDEN=1 and review the diff.
//  2. Strings level - the declared-logic wording is present on the rendered surface and
//     the forbidden certainty words are absent.
//  3. Unknown abi types render inert - never a guessed field (dedicated spec).

const at = (rel) => fileURLToPath(new URL(rel, import.meta.url));
// LF-normalize on read: a Windows checkout can materialize committed JSON with CRLF, and a
// byte comparison must grade CONTENT, not the checkout's line-ending policy (the exact
// trap that aborted this phase's first land; the fixtures are also eol-pinned now).
const readLf = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const FIXTURE = JSON.parse(readLf(at('./fixtures/neutral-silverc-doc.json')));
const GOLDEN_PATH = at('./fixtures/neutral-panel-model.golden.json');

describe('deriveAbiPanel - golden derivation', () => {
  it('derives the captured toolchain document to the committed golden model, byte-stable', () => {
    const model = deriveAbiPanel(FIXTURE.silverc_doc);
    const bytes = JSON.stringify(model, null, 2) + '\n';
    if (process.env.UPDATE_GOLDEN === '1' || !existsSync(GOLDEN_PATH)) {
      writeFileSync(GOLDEN_PATH, bytes);
    }
    expect(bytes).toBe(readLf(GOLDEN_PATH));
    // Non-vacuous: the fixture carries two entrypoints with typed args.
    expect(model.actions.map((a) => a.name)).toEqual(['settle', 'refund']);
    expect(model.actions[1].args.map((a) => a.type_name)).toEqual(['int', 'int']);
    expect(model.actions.every((a) => a.composable)).toBe(true);
    expect(model.unknown_types).toEqual([]);
  });

  it('derives nothing from a document without an abi array', () => {
    expect(deriveAbiPanel(null)).toBeNull();
    expect(deriveAbiPanel({})).toBeNull();
    expect(deriveAbiPanel({ abi: 'not-an-array' })).toBeNull();
  });

  it('reads one portable silverc contract and reads a signature argument as signed by the wallet', () => {
    const doc = {
      schema_version: 1,
      compiler_version: '0.1.0',
      contracts: {
        HashLock: {
          entries: {
            spend: {
              params: [
                { name: 's', type: { kind: 'sig' } },
                { name: 'pre', type: { kind: 'bytes' } },
              ],
            },
          },
        },
        Other: { entries: {} },
      },
    };
    expect(deriveAbiPanel(doc)).toBeNull();
    delete doc.contracts.Other;
    const model = deriveAbiPanel(doc);
    expect(model.contract_name).toBe('HashLock');
    expect(model.compiler_version).toBe('0.1.0');
    expect(model.actions.map((action) => action.name)).toEqual(['spend']);
    expect(model.actions[0].args.map((arg) => arg.type_name)).toEqual(['sig', 'bytes']);
    expect(model.actions[0].composable).toBe(false);
    expect(model.unknown_types).toEqual(['sig']);
    expect(model.actions[0].args[1].field).toBe('hex');
    const html = renderToStaticMarkup(<DeclaredLogicPanel silvercDoc={doc} />);
    expect(html).toContain('data-testid="declared-signed-arg-s"');
    expect(html).toContain(DECLARED_LOGIC_WORDING);
    const plain = {
      compiler_version: '0.1.0',
      contracts: {
        Counter: {
          entries: {
            bump: { params: [{ name: 'n', type: { kind: 'int' } }] },
          },
        },
      },
    };
    const counter = deriveAbiPanel(plain);
    expect(counter.actions[0].composable).toBe(true);
    expect(counter.actions[0].args[0].field).toBe('number');
  });
});

describe('DeclaredLogicPanel - the declared-logic wording, everywhere, every time', () => {
  const html = renderToStaticMarkup(<DeclaredLogicPanel silvercDoc={FIXTURE.silverc_doc} />);

  it('carries the exact declared-logic wording', () => {
    expect(html).toContain(DECLARED_LOGIC_WORDING);
    expect(html).toContain('data-testid="declared-logic-wording"');
  });

  it('renders one derived action per entrypoint with typed fields', () => {
    expect(html).toContain('data-testid="declared-action-settle"');
    expect(html).toContain('data-testid="declared-action-refund"');
    expect(html).toContain('declared: settle');
    expect(html).toContain('Preview declared call');
  });

  it('speaks no certainty vocabulary on any derived control', () => {
    expect(html).not.toMatch(/guaranteed|trustless|verified[ -]?on[ -]?chain|consensus[ -]?enforced|risk[ -]?free/i);
    // The wording sentence mentions what the chain enforces about the WRAPPER; no other
    // enforcement claim may appear.
    const enforceHits = html.match(/enforc/gi) || [];
    expect(enforceHits.length).toBe((DECLARED_LOGIC_WORDING.match(/enforc/gi) || []).length);
  });
});

describe('DeclaredLogicPanel - unknown abi types render inert (dedicated spec)', () => {
  it('an argument type this build does not speak makes its action inert, never a guessed field', () => {
    const doc = JSON.parse(JSON.stringify(FIXTURE.silverc_doc));
    doc.abi[0].inputs[0].type_name = 'fr_le37_future_type';
    const model = deriveAbiPanel(doc);
    expect(model.unknown_types).toEqual(['fr_le37_future_type']);
    expect(model.actions[0].composable).toBe(false);
    expect(model.actions[1].composable).toBe(true);
    const html = renderToStaticMarkup(<DeclaredLogicPanel silvercDoc={doc} />);
    expect(html).toContain('data-testid="declared-inert-arg-amount"');
    expect(html).toContain('does not speak');
    expect(html).toContain('data-testid="declared-inert-settle"');
    // The inert action has no preview control; the healthy one keeps its own.
    expect(html).not.toContain('data-testid="declared-preview-settle"');
    expect(html).toContain('data-testid="declared-preview-refund"');
  });

  it('the known-field table is the only door: every mapped type has a field kind', () => {
    for (const [t, kind] of Object.entries(KNOWN_ABI_FIELDS)) {
      expect(typeof t).toBe('string');
      expect(['number', 'checkbox', 'hex']).toContain(kind);
    }
  });
});
