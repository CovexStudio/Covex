// Read a covenant family file for the cold page. This does not deploy or fund.

import { importProject } from './covenantProjectFile.js';

const CLOSED = 'This file does not deploy and does not fund.';

export function parseColdProject(text) {
  const loaded = importProject(text);
  if (!loaded.ok) return { ok: false, error: loaded.error, report: loaded.error };
  const titles = loaded.contracts.map((row) => row.title);
  return { ok: true, titles, report: titles.concat(CLOSED).join('\n') };
}
