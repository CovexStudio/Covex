// Save and read a covenant family as JSON. This file does not deploy.

const KIND = 'covex-covenant-family';
const VERSION = 1;

function titled(row) {
  return typeof row?.title === 'string' ? row.title : 'Contract';
}

function pageOf(page) {
  if (!page || typeof page !== 'object' || Array.isArray(page)) return null;
  const buttons = Array.isArray(page.buttons)
    ? page.buttons
      .filter((button) => button && typeof button.label === 'string' && button.label.trim())
      .map((button) => ({ label: button.label.slice(0, 40) }))
    : [];
  return {
    title: String(page.title || 'Covenant').slice(0, 80),
    sentence: String(page.sentence || 'This page describes the covenant. It does not send KAS.').slice(0, 240),
    bytes: Number.isFinite(page.bytes) && page.bytes > 0 ? page.bytes : 0,
    buttons,
    publishes: false,
  };
}

export function exportProject(contracts, page) {
  const rows = Array.isArray(contracts) ? contracts : [];
  const kept = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (typeof row.source !== 'string' || row.source.length === 0) continue;
    kept.push({ title: titled(row), source: row.source });
  }
  const file = {
    kind: KIND,
    version: VERSION,
    deploys: false,
    fundable: false,
    contracts: kept,
  };
  const designed = pageOf(page);
  if (designed) file.page = designed;
  return JSON.stringify(file);
}

export function importProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Invalid JSON.' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'Invalid JSON.' };
  }
  if (data.kind !== KIND) return { ok: false, error: 'Wrong kind.' };
  if (data.version !== VERSION) return { ok: false, error: 'Wrong version.' };
  if (!Array.isArray(data.contracts)) {
    return { ok: false, error: 'Contracts must be an array.' };
  }
  const contracts = [];
  for (const row of data.contracts) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.source !== 'string') {
      return { ok: false, error: 'Each contract needs a source.' };
    }
    contracts.push({ title: titled(row), source: row.source });
  }
  const loaded = { ok: true, contracts };
  const designed = pageOf(data.page);
  if (designed) loaded.page = designed;
  return loaded;
}
