// Names the contracts and entries in a family. It does not rewrite them
// into workers and it does not build a spend for an entry it has not run.

import { isCovenantTemplate } from './covenantRail.js';

const CONTRACT = /contract\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/g;
const ENTRY = /entry\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/g;

function paramsOf(text) {
  return String(text || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const bits = part.split(/\s+/);
      const name = bits[bits.length - 1] || 'value';
      return { name, type: bits.slice(0, -1).join(' ') || 'value' };
    });
}

export function routesForSource(source) {
  const text = String(source || '');
  const contracts = [];
  for (const match of text.matchAll(CONTRACT)) {
    contracts.push({
      name: match[1],
      constructor: paramsOf(match[2]),
      entries: [],
    });
  }
  if (contracts.length === 0 && /contract\s+/.test(text)) {
    contracts.push({ name: 'Untitled', constructor: [], entries: [] });
  }
  const entries = [];
  for (const match of text.matchAll(ENTRY)) {
    entries.push({ name: match[1], params: paramsOf(match[2]) });
  }
  if (contracts.length === 0) {
    return { contracts: [], state: isCovenantTemplate(text), entries };
  }
  contracts[contracts.length - 1].entries = entries;
  return { contracts, state: isCovenantTemplate(text), entries };
}

export function familyRoutes(contracts) {
  return (contracts || []).map((row) => ({
    title: row.title || 'Contract',
    ...routesForSource(row.source),
  }));
}
