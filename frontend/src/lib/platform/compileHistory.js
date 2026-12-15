// compileHistory.js (grokbot3 CS-30 R2). The contracts compiled in this tab, newest first, so
// Deploy on Kaspa can fund any of them, not only the one in the editor. Session storage, no keys.
const KEY = 'covex:build:compiled:v1';
const MAX = 8;
const store = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };

export function listCompiles(storage = store()) {
  try { const a = JSON.parse(storage?.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => x && x.key && x.result?.script_hex) : []; } catch { return []; }
}

export function rememberCompile({ result, source }, storage = store()) {
  const hex = String(result?.script_hex || '').toLowerCase();
  if (!storage || !result?.success || !/^[0-9a-f]+$/.test(hex)) return false;
  const name = String(result.contract_name || (typeof result.contract === 'string' ? result.contract : result.contract?.name) || 'Covenant');
  const row = { key: hex.slice(0, 16) + hex.length.toString(16), name, bytes: hex.length / 2, source: String(source || ''), result, at: Date.now() };
  const rest = listCompiles(storage).filter((x) => x.key !== row.key);
  const next = [row, ...rest].slice(0, MAX);
  try { storage.setItem(KEY, JSON.stringify(next)); return true; } catch {
    try { storage.setItem(KEY, JSON.stringify(next.slice(0, 2))); return true; } catch { return false; }
  }
}

export function compileLabel(row, all = []) {
  const same = all.filter((x) => x.name === row.name).length > 1;
  return same ? `${row.name}, ${row.bytes} bytes, ${row.key.slice(0, 8)}` : `${row.name}, ${row.bytes} bytes`;
}
