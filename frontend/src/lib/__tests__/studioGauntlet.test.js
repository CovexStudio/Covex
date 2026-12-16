import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import puckConfig from '../puckConfig.jsx';
import { PAGE_BLOCKS, LEGACY_PAGE_BLOCKS } from '../tools-catalog.js';
import { STUDIO_TOOL_IDS } from '../studioTools.jsx';
import { STUDIO_RECIPES, suggestedRecipeId, buildStudioRecipe } from '../studioRecipes.js';
import { BLOCKS_BY_KIND, opcodeKit } from '../studioOpcodeKit.js';
import { puckHasSpendControls, STUDIO_SPEND_BLOCKS } from '../covenantOrigin.js';
import { studioQuality } from '../studioBuildSync.js';
import { studioAgentSpec, runStudioAgentCommand, parseStudioAgentDocument } from '../studioAgent.js';
import { isLiveBoardId } from '../studioLiveBoards.js';
import { buttonActionBrief, opcodeButtonDraft } from '../opcodeSpend.js';
import { STUDIO_PAGE_LOOKS } from '../studioLooks.js';

const registered = Object.keys(puckConfig.components || {}).filter((id) => id !== 'Root' && id !== 'UnknownBlock');

describe('Studio gauntlet: every recipe, kind, and block', () => {
  it('builds no page from a recipe id: a new page starts empty', () => {
    expect(STUDIO_RECIPES).toEqual([]);
    for (const id of ['key', 'site', 'explain', 'desk', 'vault', 'chess', 'lucky', 'draw', 'paths', 'sealed']) {
      expect(() => buildStudioRecipe({ id, name: id, sentence: 'x' }), id).toThrow(/no recipes/i);
    }
  });

  it('loops every covenant kind onto registered blocks', () => {
    for (const [kind, ids] of Object.entries(BLOCKS_BY_KIND)) {
      for (const id of ids) {
        expect(puckConfig.components[id], `${kind} recommends missing ${id}`).toBeTruthy();
      }
    }
  });

  it('offers the tool primitives only, each registered, and keeps legacy blocks for saved pages', () => {
    const catalogIds = PAGE_BLOCKS.map((block) => block.id);
    expect(catalogIds).toEqual([...STUDIO_TOOL_IDS]);
    for (const id of catalogIds) {
      expect(puckConfig.components[id], `tool ${id} is not registered`).toBeTruthy();
    }
    const known = new Set([...catalogIds, ...LEGACY_PAGE_BLOCKS.map((block) => block.id)]);
    for (const id of registered) {
      expect(known.has(id), `registered ${id} is in neither the tools nor the legacy list`).toBe(true);
    }
    const shown = Object.entries(puckConfig.categories || {})
      .filter(([, cat]) => cat.visible !== false)
      .flatMap(([, cat]) => cat.components || []);
    expect(shown).toEqual([...STUDIO_TOOL_IDS]);
  });

  it('suggests no recipe for any lock kind', () => {
    for (const redeemKind of ['chess_clock', 'tictactoe_grid', 'raffle_lucky', 'raffle_ten', 'deadman', 'binary_oracle_select', 'timelock', 'htlc', 'singlesig']) {
      expect(suggestedRecipeId({ redeemKind }), redeemKind).toBe('');
    }
  });

  it('wires every redeem opcode onto OpcodeActionBar and registers ShineCTA', () => {
    expect(STUDIO_SPEND_BLOCKS).toContain('ShineCTA');
    expect(puckConfig.components.ShineCTA).toBeTruthy();
    expect(puckConfig.components.BeamCard).toBeTruthy();
    const kit = opcodeKit({
      redeem_script_hex: `20${'11'.repeat(32)}ac`,
      redeem_kind: 'singlesig',
    });
    const html = renderToStaticMarkup(puckConfig.components.OpcodeActionBar.render({
      heading: 'What this lock can do',
      emptyText: 'none',
      puck: { metadata: { live: { opcodeKit: kit } } },
    }));
    expect(html).toContain('Review in your wallet');
    expect(html).not.toContain('Sign and spend');
    expect(html).toContain('OpCheckSig');
    expect(html).toContain('data-opcode-chip');
    expect(html).toContain('btn-shimmer');
    const spend = opcodeButtonDraft({ name: 'OpCheckSig', wiresButton: true, push: false }, kit.tools);
    expect(spend.props.honest).toBe('auto');
    expect(spend.props.label).toBe('OpCheckSig');
    const shown = opcodeButtonDraft({ name: 'OpDup', wiresButton: true, push: false }, kit.tools);
    expect(shown.props.honest).toBe('label');
    expect(shown.props.helper).toContain('does not move the coin');
    const push = kit.opcodes.find((op) => op.push);
    expect(push).toBeTruthy();
    const placed = opcodeButtonDraft(push, kit.tools);
    expect(placed.type).toBe('ShineCTA');
    expect(placed.props.honest).toBe('label');
    expect(placed.props.label).toBe(push.name);
    const brief = buttonActionBrief(
      { type: 'ShineCTA', props: { honest: 'auto', opcode: 'OpCheckSig', label: 'OpCheckSig' } },
      { address: 'kaspa:qtest' },
    );
    expect(brief.title).toBe('What this button does');
    expect(brief.lines.join(' ')).toContain('your wallet');
    expect(brief.lines.join(' ')).toContain('kaspa:qtest');
    expect(brief.lines.join(' ')).toContain('cannot move the coin');
    const quiet = buttonActionBrief({ type: 'ShineCTA', props: placed.props }, { address: 'kaspa:qtest' });
    expect(quiet.lines.join(' ')).toContain('does not open a spend');
  });

  it('has no look preset: the root holds tokens only', () => {
    expect(STUDIO_PAGE_LOOKS).toEqual([]);
    const rootFields = Object.keys(puckConfig.root?.fields || {});
    expect(rootFields).not.toContain('backgroundPreset');
    const blob = JSON.stringify(puckConfig.root?.fields || {}) + JSON.stringify(puckConfig.root?.defaultProps || {});
    for (const preset of ['vault', 'aurora', 'midnight', 'kaspa-hero']) expect(blob).not.toContain(preset);
  });

  it('quality-gates a tools-only page with a Wallet request for every lock kind', () => {
    const page = {
      root: { props: {} },
      content: [{ type: 'Stack', props: { id: 'Stack-1' } }],
      zones: {
        'Stack-1:items': [
          { type: 'Heading', props: { id: 'Heading-1', text: 'My lock' } },
          { type: 'WalletRequest', props: { id: 'WalletRequest-1', lockIndex: 0 } },
        ],
      },
    };
    for (const kind of ['raffle_lucky', 'raffle_ten', 'deadman', 'chess_clock', 'tictactoe_grid', 'conditional_outcome', 'singlesig']) {
      const report = studioQuality({ data: page, kit: { tools: [{ id: 'spend' }], profile: { kind } }, detailsComplete: true });
      const ids = report.needed.filter((issue) => !String(issue.id).startsWith('bind-') && !String(issue.id).startsWith('copy-')).map((issue) => issue.id);
      expect(ids, `${kind} still needs ${ids.join(',')}`).toEqual([]);
      expect(report.publishLines.map((line) => line.id)).toEqual(['name', 'live', 'spend']);
      expect(report.publishLines.find((line) => line.id === 'spend').ok).toBe(true);
    }
    const empty = studioQuality({ data: { root: { props: {} }, content: [] }, kit: { tools: [{ id: 'spend' }] }, detailsComplete: true });
    expect(empty.needed.map((issue) => issue.id)).toContain('spend');
  });
});

describe('Studio agent contract', () => {
  it('lists the Studio tools for every lock and no other product', () => {
    const spec = studioAgentSpec();
    expect(spec.version).toBe(2);
    expect(spec.calls).toEqual(['readPacket', 'setPage', 'addBlock', 'check', 'requestPublish']);
    expect(spec.cta.keys).toEqual(['action', 'amountKas', 'outcome', 'type']);
    const ids = spec.blocks.map((block) => block.id);
    for (const block of PAGE_BLOCKS) {
      if (isLiveBoardId(block.id)) expect(ids).not.toContain(block.id);
      else expect(ids).toContain(block.id);
    }
    for (const id of STUDIO_SPEND_BLOCKS) {
      expect(puckConfig.components[id], `spend block ${id}`).toBeTruthy();
      if (isLiveBoardId(id)) expect(spec.spendBlocks).not.toContain(id);
      else expect(spec.spendBlocks).toContain(id);
    }
    expect(spec.recipes).toEqual([]);
    expect(studioAgentSpec({ allowedRecipeId: 'key' }).recipes).toEqual([]);
    for (const allowedRecipeId of ['', 'key', 'chess', 'lucky']) {
      const blocks = studioAgentSpec({ allowedRecipeId }).blocks.map((block) => block.id);
      expect(blocks, allowedRecipeId).toEqual([...STUDIO_TOOL_IDS]);
      expect(blocks).not.toContain('ChessBoard');
      expect(blocks).not.toContain('TicketBoard');
    }
  });

  it('refuses every recipe and places one tool at a time', () => {
    const applied = [];
    for (const recipeId of ['chess', 'key', 'vault']) {
      const result = runStudioAgentCommand(
        { id: 'applyRecipe', recipeId, name: 'Table', sentence: 'Equal seats.', allowedRecipeId: recipeId },
        { applyDocument: (page) => applied.push(page) },
      );
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/no recipes/i);
    }
    expect(applied).toEqual([]);
    const added = [];
    const heading = runStudioAgentCommand({ id: 'addBlock', componentId: 'Heading' }, { addBlock: (id) => added.push(id) });
    expect(heading.ok).toBe(true);
    expect(added).toEqual(['Heading']);
    const blocked = runStudioAgentCommand(
      { id: 'addBlock', componentId: 'ChessLobby' },
      { allowedRecipeId: 'key', addBlock: (id) => added.push(id) },
    );
    expect(blocked.ok).toBe(false);
    expect(added).toEqual(['Heading']);
    const doc = parseStudioAgentDocument(JSON.stringify({ root: { props: {} }, content: [] }));
    expect(doc.content).toEqual([]);
  });

  it('refuses an unknown command', () => {
    expect(runStudioAgentCommand({ id: 'inventOpcode' }).ok).toBe(false);
  });
});
