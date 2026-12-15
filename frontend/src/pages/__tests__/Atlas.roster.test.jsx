import { describe, it, expect } from 'vitest';
import { createElement as e } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import Atlas from '../Atlas.jsx';
import CORE from '../../generated/covenant-atlas.core.json';
import FULL from '../../generated/covenant-atlas.json';
import { kindAliases, mainnetPinReconciliation } from '../../lib/atlas.js';

// THE /atlas PAGE IS RENDERED FROM THE COVENANT ATLAS, NEVER TRANSCRIBED FROM IT, and this
// suite is the half of that claim a gate cannot make: that what reaches a reader is the whole
// roster, that the page's mainnet list IS the deploy pin, and that a "no" is rendered as a no.
//
// Nothing below names a covenant kind. Every expectation is read out of the document, so the
// day the roster grows to fourteen kinds this file demands fourteen without an edit.
//
// NON-VACUITY IS TESTED HERE, PERMANENTLY, not just once by hand: `expectRendersEveryKind`
// is run a second time against a roster carrying a planted extra kind, and is required to
// throw. An assertion that cannot fail is decoration (AGENTS.md rule 6).

const HERE = dirname(fileURLToPath(import.meta.url));           // src/pages/__tests__
const REPO = resolve(HERE, '..', '..', '..', '..');             // repo root

// No jsdom in this project: pages are server-rendered to static markup and read as text.
const render = (props = {}) =>
  renderToStaticMarkup(e(MemoryRouter, null, e(Atlas, props)));
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/\s+/g, ' ');

/** Every kind in `atlas`'s roster must be visible in `text`, by its label and by the kind-id
 *  format a builder would see on chain. Split out so it can be pointed at a MUTATED roster and
 *  required to fail. */
function expectRendersEveryKind(text, atlas) {
  const kinds = atlas.kind_roster.kinds;
  expect(kinds.length).toBeGreaterThan(0);
  for (const kind of kinds) {
    expect(text, `roster kind ${kind.id} is missing its label`).toContain(kind.label);
    expect(text, `roster kind ${kind.id} is missing its kind id format`).toContain(kind.kind_id_format);
  }
}

describe('/atlas renders the covenant Atlas, whole', () => {
  const html = render();
  const text = textOf(html);

  it('renders every kind in the roster', () => {
    expectRendersEveryKind(text, CORE);
  });

  it('goes red when a kind is missing from the page (the assertion above is not vacuous)', () => {
    // A roster with one extra kind planted in it. The page still renders the REAL document, so
    // the planted kind cannot be on the page, and the assertion must notice. If this ever stops
    // throwing, the check above has stopped grading the roster.
    const planted = {
      ...CORE,
      kind_roster: {
        ...CORE.kind_roster,
        kinds: [
          ...CORE.kind_roster.kinds,
          {
            id: 'planted-by-this-test',
            variant: 'PlantedByThisTest',
            label: 'A kind that is not in the roster',
            kind_id_format: 'planted-by-this-test:{never}',
            params: [],
            branches: [],
            status: {},
          },
        ],
      },
    };
    expect(() => expectRendersEveryKind(text, planted)).toThrow();
  });

  it('renders every kind parameter, spend branch and branch condition', () => {
    for (const kind of CORE.kind_roster.kinds) {
      for (const param of kind.params ?? []) {
        const name = param.role ?? param.role_format;
        expect(text, `${kind.id} parameter ${name} is missing`).toContain(name);
      }
      for (const branch of kind.branches ?? []) {
        expect(text, `${kind.id} branch ${branch.name} is missing`).toContain(branch.name);
        expect(text, `${kind.id} branch condition for ${branch.name} is missing`).toContain(branch.condition);
      }
    }
  });

  it('renders the enforcement reality sentence for every kind, unedited', () => {
    for (const reality of new Set(CORE.kind_roster.kinds.map((k) => k.reality))) {
      expect(text).toContain(reality);
    }
  });

  it('states the roster size from the document, never from a typed number', () => {
    // The heading counts the whole roster; the source of that number is the document's own count.
    expect(CORE.kind_roster.count).toBe(CORE.kind_roster.kinds.length);
    expect(text).toContain(`of the ${CORE.kind_roster.count} covenant kinds`);
  });
});

describe('/atlas mainnet list is the deploy pin, exactly', () => {
  const text = textOf(render());
  const pin = CORE.mainnet_pin.kinds;
  const reconciliation = mainnetPinReconciliation(CORE);

  it('accounts for every pin entry, covered or named as unmatched', () => {
    const accounted = pin.filter((entry) => reconciliation.covered.includes(entry) || reconciliation.unlisted.includes(entry));
    expect(accounted).toEqual(pin);
    expect(reconciliation.covered.filter((entry) => reconciliation.unlisted.includes(entry))).toEqual([]);
  });

  it('claims no capability the pin does not grant', () => {
    expect(reconciliation.unpinned).toEqual([]);
  });

  it('shows every pin entry on the page', () => {
    for (const entry of pin) expect(text).toContain(entry);
  });

  it('shows the pin as the count of mainnet-capable kinds, from the document', () => {
    const capable = CORE.kind_roster.kinds.filter((k) => k.status.mainnet_capable === true);
    // Pin tokens can be aliases for one decoded kind (oracle_enforced is multisig), so the
    // human-facing kind count comes from distinct roster rows, not raw pin tokens.
    expect(capable).toHaveLength(CORE.kind_roster.status_counts.mainnet_capable.yes);
    expect(text).toContain(`${capable.length} of the ${CORE.kind_roster.count} covenant kinds are allowed on the live network`);
  });

  it('every mainnet-capable kind resolves to a pin entry through the Atlas own alias rule', () => {
    // The roster id and the pin token are not always the same string; the Atlas resolves one to
    // the other through the builder variant. If that rule ever stops matching, the page would
    // quietly show a shorter mainnet list, so it is asserted rather than assumed.
    for (const kind of CORE.kind_roster.kinds.filter((k) => k.status.mainnet_capable === true)) {
      expect(kindAliases(kind).some((alias) => pin.includes(alias)), `${kind.id} matches no pin entry`).toBe(true);
    }
  });

  it('says out loud that everything else is refused, in the pin document own words', () => {
    expect(CORE.mainnet_pin.rule).toBeTruthy();
    expect(text).toContain(CORE.mainnet_pin.rule);
  });

  it('names the count of kinds the live network refuses, from the document', () => {
    const refused = CORE.kind_roster.status_counts.mainnet_capable.no;
    const capableCount = CORE.kind_roster.kinds.filter((k) => k.status.mainnet_capable === true).length;
    expect(refused).toBe(CORE.kind_roster.kinds.length - capableCount);
    expect(text).toContain(`${refused} more covenant kinds`);
  });
});

describe('/atlas does not soften a no', () => {
  const html = render();
  const text = textOf(html);

  it('renders a no for every false status the document records', () => {
    const noes = CORE.kind_roster.kinds.flatMap((k) =>
      Object.entries(k.status).filter(([, v]) => v !== true),
    );
    const yeses = CORE.kind_roster.kinds.flatMap((k) =>
      Object.entries(k.status).filter(([, v]) => v === true),
    );
    expect(noes.length).toBeGreaterThan(0);
    // Every status cell carries data-atlas-status, so the two are countable in the markup
    // rather than inferred from prose. The builder-variant table adds more cells of both
    // kinds, which is why these are floors and not equalities.
    const rendered = (n) => (html.match(new RegExp(`data-atlas-status="${n}"`, 'g')) ?? []).length;
    expect(rendered('no')).toBeGreaterThanOrEqual(noes.length);
    expect(rendered('yes')).toBeGreaterThanOrEqual(yeses.length);
    expect(text).toContain('no');
  });

  it('renders the whole status row for every kind, with the document own column set', () => {
    const columns = Object.keys(CORE.kind_roster.status_column_rules);
    expect(columns.length).toBeGreaterThan(0);
    for (const column of columns) {
      const heading = column.split('_').map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
      expect(text, `status column ${column} is not on the page`).toContain(heading);
    }
  });
});

describe('/atlas opcode table is the whole table, loaded on demand', () => {
  it('is not in the eagerly imported core document', () => {
    // The seam that keeps the route chunk small: the core file carries the opcode COUNT and the
    // rules, and none of the rows.
    expect(CORE.opcodes.table).toBeUndefined();
    expect(CORE.opcodes.count).toBeGreaterThan(0);
  });

  it('the dynamically imported copy carries every row the count promises', async () => {
    const mod = await import('../../generated/covenant-atlas.json');
    const table = (mod.default ?? mod).opcodes.table;
    expect(table).toHaveLength(CORE.opcodes.count);
    expect(table.filter((r) => r.engine_executable === true).length).toBeGreaterThan(0);
    expect(table.filter((r) => r.engine_executable !== true).length).toBeGreaterThan(0);
  });

  it('the collapsed page states the row count without shipping the rows', () => {
    const text = textOf(render());
    expect(text).toContain(`All ${CORE.opcodes.count} bytes`);
  });
});

describe('/atlas reads one document, and it is the repository one', () => {
  it('the generated copy is the Atlas source, deep equal', () => {
    const source = JSON.parse(readFileSync(join(REPO, 'docs', 'covenant-lab', 'covenant-atlas.json'), 'utf8'));
    expect(FULL).toEqual(source);
  });

  it('the core projection plus the opcode table recombine into the source', () => {
    const recombined = JSON.parse(JSON.stringify(CORE));
    recombined.opcodes.table = FULL.opcodes.table;
    expect(recombined).toEqual(FULL);
  });

  it('renders the payload grammar and engine version a reader needs to verify a deployment', () => {
    const text = textOf(render());
    expect(text).toContain(CORE.engine.dependency);
    expect(text).toContain(CORE.payload_grammar.deploy_payload.prefix_hex);
    expect(text).toContain(CORE.payload_grammar.deploy_payload.rule);
    expect(text).toContain(CORE.payload_grammar.p2sh_wrapper.rule);
  });

  it('renders every builder variant, including the ones with no verified decode path', () => {
    const text = textOf(render());
    for (const variant of CORE.builder_variants.variants) {
      expect(text, `builder variant ${variant.variant} is missing`).toContain(variant.variant);
    }
    expect(CORE.builder_variants.variants.some((v) => v.decompile_recognized !== true)).toBe(true);
  });
});
