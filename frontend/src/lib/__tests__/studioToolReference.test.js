import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { STUDIO_AI_PROMPT, STUDIO_TOOL_GROUPS } from '../studioToolReference.js';

const studio = readFileSync(new URL('../../pages/CovenantStudio.jsx', import.meta.url), 'utf8');
const commandPalette = readFileSync(new URL('../../components/StudioCommandPalette.jsx', import.meta.url), 'utf8');
const codeTerminal = readFileSync(new URL('../../components/CodeTerminal.jsx', import.meta.url), 'utf8');

describe('Studio code tools', () => {
  it('offers composable capability references instead of full-page templates', () => {
    expect(STUDIO_TOOL_GROUPS.length).toBeGreaterThanOrEqual(3);
    for (const group of STUDIO_TOOL_GROUPS) {
      expect(group.title).toBeTruthy();
      expect(group.items.length).toBeGreaterThan(0);
      for (const item of group.items) {
        expect(item.name).toBeTruthy();
        expect(item.blurb).toBeTruthy();
        expect(item).not.toHaveProperty('code');
      }
    }
    expect(studio).not.toContain('TERMINAL_EXAMPLES');
    expect(studio).not.toContain('Start from an example');
    expect(studio).toContain('STUDIO_TOOL_GROUPS.map');
    // A compile never stamps a page: the terminal keeps what the person wrote.
    expect(studio).not.toContain('Build page from this');
    expect(codeTerminal).not.toContain('Build page from this');
    expect(studio).not.toContain('siteFromCode(');
  });

  it('keeps the external authoring prompt self-contained and honest about credentials', () => {
    expect(STUDIO_AI_PROMPT).toContain('No SSH, no env vars');
    expect(STUDIO_AI_PROMPT).toContain('Every signing or transaction request requires wallet approval');
    expect(STUDIO_AI_PROMPT).toContain('Creator code cannot alter the indexed covenant deposit target');
    expect(STUDIO_AI_PROMPT).toContain('exact recipient and amount');
    expect(STUDIO_AI_PROMPT).toContain('hosted Covex Wallet reviews the final fee');
    expect(STUDIO_AI_PROMPT).toContain('external wallet controls its own final review');
    expect(STUDIO_AI_PROMPT).toContain('does not create a pooled game');
    expect(STUDIO_AI_PROMPT).toContain('do not describe multiple transfers as one pool');
    expect(STUDIO_AI_PROMPT).not.toMatch(/zkSettle|zk_game_settle|proof_hex/);
    expect(STUDIO_AI_PROMPT).not.toContain('Equal-stake game pattern');
  });

  it('does not advertise unsupported pooling, fee, or proof settlement actions', () => {
    const bridge = readFileSync(new URL('../../../public/custom-ui-bridge.js', import.meta.url), 'utf8');
    const catalog = JSON.stringify(STUDIO_TOOL_GROUPS);
    expect(catalog).not.toMatch(/zkSettle|zk_game_settle|RISC0|Groth16/);
    expect(catalog).not.toMatch(/match the stake|winner-takes-all|send the 2% fee/i);
    expect(bridge).not.toMatch(/zkSettle|zk_game_settle|proofHex|feeDestination|feeBps/);
    expect(codeTerminal).not.toMatch(/Open a table|Share \/chess\?m=|2% fee|Stake API/);
  });
});

describe('Studio keyboard boundaries', () => {
  it('supports keyboard selection in the command palette', () => {
    expect(commandPalette).toContain("event.key === 'ArrowDown'");
    expect(commandPalette).toContain("event.key === 'ArrowUp'");
    expect(commandPalette).toContain("event.key === 'Enter'");
    expect(commandPalette).toContain('aria-activedescendant');
    expect(commandPalette).toContain('role="listbox"');
    expect(commandPalette).toContain("kind: 'action'");
    expect(commandPalette).toContain("id: 'layers'");
    expect(commandPalette).toContain("id: 'locks'");
    expect(commandPalette).toContain("id: 'code'");
    expect(commandPalette).not.toContain("id: 'opcodes'");
    expect(commandPalette).not.toContain("id: 'apply-layout'");
    expect(commandPalette).not.toContain("id: 'theme'");
    expect(commandPalette).not.toContain("id: 'boards'");
    expect(commandPalette).not.toContain("group: 'Spend boards'");
    expect(commandPalette).not.toContain("id: 'catalog'");
    expect(commandPalette).toContain("if (row.kind === 'action')");
    expect(commandPalette).toMatch(/if \(row\.kind === 'action'\) \{[\s\S]*?return;\s*\}/);
  });

  it('gives the code workbench line numbers and keyboard find/replace', () => {
    expect(studio).toContain('aria-hidden="true"');
    expect(studio).toContain('{lineNumbers}');
    expect(studio).toContain("e.key.toLowerCase() === 'f'");
    expect(studio).toContain('Find / replace');
    expect(studio).toContain('replaceCurrent');
    expect(studio).toContain('replaceAll');
  });
});
