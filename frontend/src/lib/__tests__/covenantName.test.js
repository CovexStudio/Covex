import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { covenantDisplayName, humanCovenantName, hasHumanName, isMachineTypeId, pageTitleFromConfig, withStudioPageConfig } from '../covenantName.js';

// THE DISPLAY-NAME CONTRACT.
//
// The defect this closes was visible in one screenshot: the covenant page H1 read
// `timelock:112640000` while the explorer card that linked to it and the creator's own
// hero, 500px below on the same screenful, both read `Meridian Vesting Vault`. Three
// surfaces, three answers, one covenant. The cause was three different local helpers,
// and the fix is that there is now exactly one function and every surface calls it.
//
// The three things it may NEVER return are asserted against the real production row
// shapes, taken from the backend serializer and the archival import:
//   - the word `unknown` (covenant_summary_json sets "name" to covenant_type, and an
//     imported row's covenant_type is literally `unknown`)
//   - a raw stem:parameter machine id (`timelock:112640000`, `multisig:3`, `htlc:86400`)
//   - an empty string

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

// The dominant production row: an imported, indexed UTXO lock. Every field here is a
// column default from 0001_schema.sql or a literal from the archival import.
const importedLock = {
  tx_id: 'a1b2c3',
  covenant_type: 'unknown',
  name: 'unknown',
  category: 'P2SH Commitments',
  creator_addr: '',
  block_daa_score: 0,
  source: 'import',
  interactive: false,
  custom_ui_config: { expanded: false, priority: 0, label: 'FREE' },
};

// A deploy record: covenant_type is a stem:parameter kind and name echoes it.
const deployRecord = {
  tx_id: 'd00d',
  covenant_type: 'timelock:112640000',
  name: 'timelock:112640000',
  category: 'Vesting & Timelocks',
};

// The same deploy record after its creator published a page for it.
const namedRecord = {
  ...deployRecord,
  custom_ui_config: { name: 'Meridian Vesting Vault', description: 'Quarterly contributor vesting.' },
};

describe('covenantDisplayName - the three things it may never return', () => {
  const rows = [
    importedLock,
    deployRecord,
    namedRecord,
    { covenant_type: 'p2sh-commitment', name: 'p2sh-commitment' },
    { covenant_type: '', name: '' },
    { covenant_type: 'multisig:3', name: 'multisig:3' },
    { covenant_type: 'htlc:86400', name: 'htlc:86400' },
    { covenant_type: 'winner_bound:1', name: 'winner_bound:1' },
    { covenant_type: 'inscription', name: 'inscription' },
    { covenant_type: 'vault_v1', name: 'vault_v1' },
    { covenant_type: 'deadman', name: 'deadman' },
    {},
    null,
    undefined,
  ];

  it('never returns the word unknown, in any casing', () => {
    for (const row of rows) {
      expect(covenantDisplayName(row).toLowerCase(), JSON.stringify(row)).not.toBe('unknown');
    }
  });

  it('never returns a raw stem:parameter machine id', () => {
    for (const row of rows) {
      expect(covenantDisplayName(row), JSON.stringify(row)).not.toMatch(/^[a-z][a-z0-9_-]*:[a-z0-9_-]+$/i);
    }
  });

  it('never returns an empty string', () => {
    for (const row of rows) {
      expect(covenantDisplayName(row).trim().length, JSON.stringify(row)).toBeGreaterThan(0);
    }
  });
});

describe('covenantDisplayName - what it returns instead', () => {
  it('gives an unnamed hashed script the true phrase for what it is', () => {
    // A hashed script whose contents stay undisclosed until it is spent IS a script
    // commitment. That is a fact about the covenant, not a placeholder for a name.
    expect(covenantDisplayName(importedLock)).toBe('Script Commitment');
    expect(covenantDisplayName({ covenant_type: 'p2sh', name: 'p2sh' })).toBe('Script Commitment');
  });

  it('gives a deploy record its primitive name, not its parameter', () => {
    expect(covenantDisplayName(deployRecord)).toBe('Time lock');
    expect(covenantDisplayName({ covenant_type: 'multisig:3', name: 'multisig:3' })).toBe('3-Key Multisig');
    expect(covenantDisplayName({ covenant_type: 'deadman', name: 'deadman' })).toBe('Owner or heir');
  });

  it('prefers the name a person actually wrote', () => {
    expect(covenantDisplayName(namedRecord)).toBe('Meridian Vesting Vault');
    expect(covenantDisplayName({ covenant_type: 'multisig:3', name: 'Harbor 2-of-3 Escrow' }))
      .toBe('Harbor 2-of-3 Escrow');
  });

  it('gives an archival classification its per-template identity', () => {
    // Rows written by deploy/reclassify-covenants.sh: the type IS the identity.
    expect(covenantDisplayName({ covenant_type: 'krc-721-transfer', name: 'krc-721-transfer' }))
      .toBe('KRC-721 Transfer');
    expect(covenantDisplayName({ covenant_type: 'kns-create', name: 'kns-create' }))
      .toBe('KNS Registration');
    expect(covenantDisplayName({ covenant_type: 'krc-20-mint', name: 'krc-20-mint' }))
      .toBe('KRC-20 Mint');
  });

  it('lets the three single-word sanctioned labels through instead of flattening them', () => {
    // 'Multisig', 'Hashlock' and 'Inscription' lowercase onto their own map keys, and
    // the machine-id belt used to send these honest labels to the 'Covenant' fallback.
    expect(covenantDisplayName({ covenant_type: 'inscription', name: 'inscription' })).toBe('Inscription');
    expect(covenantDisplayName({ covenant_type: 'multisig', name: 'multisig' })).toBe('Several keys');
    expect(covenantDisplayName({ covenant_type: 'hashlock', name: 'hashlock' })).toBe('Hashlock');
  });

  it('reads a CoverStage title from a published Studio page when the list name is a type', () => {
    const published = {
      covenant_type: 'p2sh-silverscript',
      name: 'p2sh-silverscript',
      custom_ui_config: {
        name: 'Lucky Kaspian',
        puck_data: {
          root: { props: { title: 'Lucky Kaspian' } },
          content: [{ type: 'CoverStage', props: { title: 'Lucky Kaspian' } }],
        },
      },
    };
    expect(pageTitleFromConfig(published.custom_ui_config)).toBe('Lucky Kaspian');
    expect(covenantDisplayName(published)).toBe('Lucky Kaspian');
    expect(covenantDisplayName(withStudioPageConfig(
      { covenant_type: 'p2sh-silverscript', name: 'p2sh-silverscript' },
      published.custom_ui_config,
    ))).toBe('Lucky Kaspian');
  });
  it('prefers a Coin cover or root page title over a stale recorded name', () => {
    const cfg = {
      name: 'Time capsule',
      puck_data: {
        root: { props: { title: 'Block score capsule' } },
        content: [{ type: 'CoinCover', props: { art: 'ledger', title: 'Block score capsule' } }],
      },
    };
    expect(pageTitleFromConfig(cfg)).toBe('Block score capsule');
    expect(covenantDisplayName({
      covenant_type: 'p2sh-timelock',
      name: 'p2sh-timelock',
      custom_ui_config: cfg,
    })).toBe('Block score capsule');
    expect(pageTitleFromConfig({
      name: 'Time capsule',
      puck_data: { root: { props: { title: 'Age capsule' } }, content: [{ type: 'Text', props: { text: 'Resting.' } }] },
    })).toBe('Age capsule');
  });



  it('reads a creator config that arrives as a JSON string, not only as an object', () => {
    const asString = { covenant_type: 'timelock:1', name: 'timelock:1', custom_ui_config: JSON.stringify({ name: 'Beacon Recovery Vault' }) };
    expect(covenantDisplayName(asString)).toBe('Beacon Recovery Vault');
    expect(covenantDisplayName({ ...asString, custom_ui_config: '{not json' })).toBe('Time lock');
  });
});

describe('hasHumanName - the predicate a card uses to decide whether it has a title', () => {
  it('is false whenever the name is only the serializer echoing covenant_type', () => {
    expect(hasHumanName(importedLock)).toBe(false);
    expect(hasHumanName(deployRecord)).toBe(false);
    expect(humanCovenantName(importedLock)).toBe('');
  });

  it('is true only when a person supplied the name', () => {
    expect(hasHumanName(namedRecord)).toBe(true);
    expect(hasHumanName({ covenant_type: 'deadman', name: 'Beacon Recovery Vault' })).toBe(true);
  });
});

describe('isMachineTypeId', () => {
  it('recognises every machine shape the backend can serve', () => {
    for (const id of ['unknown', 'p2sh-commitment', '', 'timelock:112640000', 'multisig:3', 'krc-20', 'vault_v1']) {
      expect(isMachineTypeId(id), id).toBe(true);
    }
  });

  it('does not misclassify a human name or a rendered type phrase', () => {
    for (const s of ['Meridian Vesting Vault', 'Script Commitment', 'Time lock', '3-Key Multisig', 'Owner or heir']) {
      expect(isMachineTypeId(s), s).toBe(false);
    }
  });
});

describe('one function, every surface', () => {
  // The whole point of the module is that no surface answers this question locally.
  // A surface that reimplements it is how the three-way disagreement happened, so the
  // import is asserted and the retired local shapes are forbidden by pattern.
  const SURFACES = ['../../pages/Explorer.jsx', '../../pages/CovenantInteractive.jsx', '../../pages/CovenantEmbed.jsx'];

  it('the explorer card and the covenant page both resolve the name through this module', () => {
    for (const rel of SURFACES) {
      const src = read(rel);
      expect(src, `${rel} must import lib/covenantName.js`).toMatch(/from '\.\.\/lib\/covenantName\.js'/);
      expect(src, `${rel} must call covenantDisplayName`).toContain('covenantDisplayName(');
    }
  });

  it('no surface falls back to the raw name or the raw covenant_type for a title any more', () => {
    for (const rel of SURFACES) {
      const src = read(rel);
      // The exact retired expressions, in the shapes they shipped in.
      expect(src).not.toMatch(/paidMetadata\?\.name \|\| c\.name \|\| typeLabel/);
      expect(src).not.toMatch(/OPAQUE_TYPES\.has\(raw\.toLowerCase\(\)\)/);
    }
  });
});

describe('covenantDisplayName - compiled silverscript locks (L1-G5)', () => {
  it('reads the contract name when present and never returns P2sh Silverscript', () => {
    expect(covenantDisplayName({
      covenant_type: 'p2sh-silverscript',
      name: 'p2sh-silverscript',
    })).toBe('Compiled Contract');

    expect(covenantDisplayName({
      covenant_type: 'p2sh-silverscript',
      name: 'p2sh-silverscript',
      contract_name: 'LiveProbe',
    })).toBe('LiveProbe');

    expect(covenantDisplayName({
      covenant_type: 'p2sh-silverscript',
      name: 'p2sh-silverscript',
      abi: { contracts: { LiveFirst: { compiled: {} } } },
    })).toBe('LiveFirst');
  });
});
