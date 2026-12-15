// Machine contract for Covex Studio.
// Humans use the canvas. Agents use this spec: tools, spend rules, and commands.
// There are no recipes: a page starts empty and gets blocks one tool at a time.
// The redeem script is still the lock. Studio never invents an opcode.

import { PAGE_BLOCKS } from './tools-catalog.js';
import { NO_RECIPE_REASON } from './studioRecipes.js';
import { BLOCKS_BY_KIND } from './studioOpcodeKit.js';
import { STUDIO_SPEND_BLOCKS, puckHasSpendControls } from './covenantOrigin.js';
import { STUDIO_SECTIONS, sectionFitsLock } from './studioSections.js';
import { LIVE_TOKENS } from './puckConfig.jsx';
import {
  STUDIO_EVENT_RECIPE_IDS,
  isLiveBoardId,
  liveBoardAllowed,
} from './studioLiveBoards.js';

export const STUDIO_AGENT_VERSION = 2;

export const STUDIO_AGENT_COMMANDS = Object.freeze([
  {
    id: 'readPacket',
    detail: 'Read the covenant packet for this open lock. Does not edit the page.',
    args: {},
  },
  {
    id: 'setPage',
    detail: 'Set the page name and one sentence. Does not publish.',
    args: { name: 'page title', sentence: 'one sentence' },
  },
  {
    id: 'addBlock',
    detail: 'Place one tool on the canvas. Tools only: no recipe, no look, no starter page.',
    args: { componentId: 'a Studio tool id' },
  },
  {
    id: 'check',
    detail: 'Fail if a block targets another coin, adds a spend this script lacks, or puts a spend in the code iframe.',
    args: {},
  },
  {
    id: 'requestPublish',
    detail: 'Ask the creator to publish. Stop at the wallet. The agent does not sign.',
    args: {},
  },
]);

const EVENT_RECIPES = new Set(STUDIO_EVENT_RECIPE_IDS);

// Pages that describe this coin without claiming a different lock kind.
const GENERIC_LAYOUT_IDS = new Set(['site', 'explain', 'desk']);

export function recipeAllowedForLock(recipeId, allowedRecipeId) {
  const id = String(recipeId || '');
  const allowed = String(allowedRecipeId || '');
  if (!id) return false;
  if (EVENT_RECIPES.has(id) && id !== allowed) return false;
  if (!allowed) return true;
  if (id === allowed) return true;
  return GENERIC_LAYOUT_IDS.has(id);
}

export function studioAgentSpec(context = {}) {
  const allowed = String(context.allowedRecipeId || context.suggestedRecipeId || '');
  const blocks = PAGE_BLOCKS.filter((block) => liveBoardAllowed(block.id, allowed));
  return {
    version: STUDIO_AGENT_VERSION,
    product: 'covex-studio',
    lock: {
      allowedRecipeId: allowed,
      address: String(context.address || ''),
      kind: String(context.kind || ''),
      opcodes: Array.isArray(context.opcodes) ? context.opcodes : [],
    },
    calls: ['readPacket', 'setPage', 'addBlock', 'check', 'requestPublish'],
    cta: {
      keys: ['action', 'amountKas', 'outcome', 'type'],
      note: 'Buttons post only these keys. The destination is the indexed lock.',
    },
    honesty: [
      'The redeem script is the lock. Studio cannot invent opcodes.',
      'Every visible spend button must open your wallet on the same click.',
      'Sandboxed custom HTML cannot open the wallet.',
      'A spend stays on the host page. The code iframe cannot move the coin.',
      'The agent stops at the wallet and does not sign.',
    ],
    commands: STUDIO_AGENT_COMMANDS,
    recipes: [],
    kinds: BLOCKS_BY_KIND,
    spendBlocks: STUDIO_SPEND_BLOCKS.filter((id) => liveBoardAllowed(id, allowed)),
    sections: STUDIO_SECTIONS.filter((section) => sectionFitsLock(section, allowed)).map((section) => ({ id: section.id, title: section.title })),
    tokens: LIVE_TOKENS,
    blocks: blocks.map((block) => ({
      id: block.id,
      name: block.name,
      category: block.category,
      oneLiner: block.oneLiner,
      spend: STUDIO_SPEND_BLOCKS.includes(block.id),
    })),
  };
}

export function checkStudioDocument(data, packet = {}) {
  const errors = [];
  const allowed = String(packet.allowedRecipeId || '');
  const address = String(packet.address || '').toLowerCase();
  const content = Array.isArray(data?.content) ? data.content : [];
  for (const block of content) {
    const type = String(block?.type || '');
    if (type && !liveBoardAllowed(type, allowed)) {
      errors.push({ id: 'other-lock', detail: `${type} is not the page for this lock.` });
    }
    const blob = JSON.stringify(block?.props || {});
    if (address) {
      const found = blob.match(/kaspa:[a-z0-9]+/gi) || [];
      for (const hit of found) {
        if (hit.toLowerCase() !== address) {
          errors.push({ id: 'other-coin', detail: 'A block names a different Kaspa address.' });
          break;
        }
      }
    }
    if (/<(iframe|script)\b/i.test(blob) && /spend|signMessage|wallet/i.test(blob)) {
      errors.push({ id: 'iframe-spend', detail: 'A spend cannot live in the code iframe.' });
    }
  }
  if (Array.isArray(packet.tools) && packet.tools.length === 0 && puckHasSpendControls(data)) {
    errors.push({ id: 'spend-lacking', detail: 'This script has no spend the page can offer.' });
  }
  return { ok: errors.length === 0, errors };
}

function allowedFrom(command, handlers) {
  return String(command?.allowedRecipeId || handlers.allowedRecipeId || handlers.packet?.allowedRecipeId || '');
}

export function runStudioAgentCommand(command, handlers = {}) {
  const id = String(command?.id || command?.command || '');
  const allowed = allowedFrom(command, handlers);
  const packet = { ...(handlers.packet || {}), ...(command?.packet || {}), allowedRecipeId: allowed };
  if (id === 'readPacket') {
    return { ok: true, command: id, packet: studioAgentSpec({ ...packet, allowedRecipeId: allowed }) };
  }
  if (id === 'setPage') {
    handlers.setPage?.({
      name: command.name,
      sentence: command.sentence,
    });
    return { ok: true, command: id, signed: false };
  }
  if (id === 'applyRecipe') {
    return { ok: false, command: id, error: NO_RECIPE_REASON };
  }
  if (id === 'patchBlock' || id === 'addBlock') {
    const componentId = command.componentId;
    if (!liveBoardAllowed(componentId, allowed) || (isLiveBoardId(componentId) && !allowed)) {
      return { ok: false, command: id, error: 'That block is not the page for this lock.' };
    }
    if (id === 'patchBlock') handlers.patchBlock?.(command.blockId, componentId);
    else handlers.addBlock?.(componentId);
    return { ok: true, command: id };
  }
  if (id === 'insertSection') {
    const section = STUDIO_SECTIONS.find((row) => row.id === command.sectionId);
    if (section && !sectionFitsLock(section, allowed)) {
      return { ok: false, command: id, error: 'That section is not the page for this lock.' };
    }
    handlers.insertSection?.(command.sectionId);
    return { ok: true, command: id };
  }
  if (id === 'check' || id === 'quality') {
    const data = command.document || handlers.document?.() || null;
    const report = data ? checkStudioDocument(data, packet) : null;
    const quality = handlers.quality?.() || null;
    const ok = report ? report.ok : true;
    return { ok, command: id, report: report || quality, quality };
  }
  if (id === 'requestPublish' || id === 'publish') {
    const data = handlers.document?.() || null;
    if (data) {
      const report = checkStudioDocument(data, packet);
      if (!report.ok) return { ok: false, command: id, error: report.errors[0]?.detail || 'Check failed.', report };
    }
    handlers.publish?.();
    return { ok: true, command: id, signed: false, stopsAt: 'wallet' };
  }
  return { ok: false, error: `Unknown Studio command: ${id}` };
}

export function parseStudioAgentDocument(raw) {
  const text = String(raw || '').trim();
  const parsed = JSON.parse(text);
  const data = parsed?.data && Array.isArray(parsed.data.content) ? parsed.data : parsed;
  if (!data || !Array.isArray(data.content)) {
    throw new Error('Studio document needs a content array of catalog blocks.');
  }
  return data;
}
