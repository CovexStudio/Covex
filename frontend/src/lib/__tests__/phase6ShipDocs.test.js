import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('Phase 6 public docs are markdown, not an app shell', () => {
  const ship = read('../../../../SHIP.md');
  const gap = read('../../../public/GAP.md');
  const changelog = read('../../../public/changelog.md');

  it('serves a real gap file and a real changelog', () => {
    expect(gap.startsWith('# GAP')).toBe(true);
    expect(changelog.startsWith('# Changelog')).toBe(true);
    for (const text of [gap, changelog, ship]) {
      expect(text).not.toContain('<div id="root"');
      expect(text.trimStart().startsWith('<!')).toBe(false);
    }
    expect(gap).toContain('210');
    expect(gap).toContain('HUMAN-GATED');
    expect(changelog).toContain('c1147db700c61628487cdfc45d0ea1ff544190b1');
    expect(changelog).toContain('4f2ead8f888840d1cfa2b979dd1feadc13f3d905');
  });

  it('records the handoff without turning the preflight flag on', () => {
    expect(ship.startsWith('# SHIP')).toBe(true);
    expect(ship).toContain('099b9214a20aca9e27bf595756827fb38c020264');
    expect(ship).toContain('c1147db700c61628487cdfc45d0ea1ff544190b1');
    expect(ship).toContain('4f2ead8f888840d1cfa2b979dd1feadc13f3d905');
    expect(ship).toContain('HUMAN-GATED');
    expect(ship).toContain('defaults off');
    expect(ship).toContain('210');
    expect(ship).toContain('OpLeft');
    expect(ship).toContain('38 reserved-unknown');
    expect(ship).toContain('OpVerIf');
    expect(ship).not.toMatch(/COVEX_TOCCATA_PREFLIGHT` on by default|defaults on/i);
    expect(ship).not.toContain('Live still `c1147db`: YES');
    expect(ship).not.toContain('Live still c1147db: YES');
  });

  it('covers the same full stack in the handoff, the public gap, and the changelog', () => {
    const shared = [
      '## Full stack',
      '099b9214a20aca9e27bf595756827fb38c020264',
      '4f2ead8f888840d1cfa2b979dd1feadc13f3d905',
      'Live still c1147db: NO',
      '/assets/index-CnLcpK_F.js',
      '2026-09-30T08:55:00.237Z',
      '/assets/Sandbox-Bq-VJT2y.js',
      '/assets/CovenantStudio-CKHLvCfa.js',
      'data-p0-row',
      'tpl-singlesig-spend',
      '6 passed, 0 failed, 817 filtered',
      'phase54_unsigned_prepare_oracle_is_not_a_spend',
      'oracle_key_mode` is `removed',
      '40 inserts',
      '164 executable opcodes',
      'PRODUCT_DEPLOY_KINDS` is 14 kinds',
      'COVEX_TOCCATA_PREFLIGHT` defaults off',
      'HUMAN-GATED',
      'data-pause-mark',
    ];
    for (const text of [ship, gap, changelog]) {
      for (const line of shared) expect(text, line).toContain(line);
    }
    const lab = read('../../../../docs/covenant-lab/GAP.md');
    for (const line of shared) expect(lab, line).toContain(line);
    expect(lab).not.toContain('git_commit_full` is still `c1147db');
    expect(lab).not.toContain('still reports `git_commit_full` `c1147db');
  });
});
