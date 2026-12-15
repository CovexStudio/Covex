// Build page steps as URL state, plus the plain checklist shown above the editor.
// Pure, so vitest grades it without a browser.
//
// URL contract (also documented in /agents.md):
//   /sandbox?step=script   write and compile (default, the param is dropped)
//   /sandbox?step=rules    add a rule
//   /sandbox?step=design   design the UI and website (UI Studio)
//   /sandbox?step=fund     fund the compiled covenant on Kaspa
//   /build?...             same page, same query
// A kind query (an Atlas deploy link) still opens Fund.

export const BUILD_STEP_IDS = Object.freeze(['script', 'rules', 'design', 'fund']);

const STEP_ALIASES = Object.freeze({
  script: 'script', write: 'script', compile: 'script', editor: 'script', review: 'script',
  rules: 'rules', rule: 'rules', 'add-a-rule': 'rules',
  design: 'design', ui: 'design', website: 'design', site: 'design', studio: 'design',
  fund: 'fund', deploy: 'fund', publish: 'fund',
});

export function stepFromSearch(search) {
  const params = new URLSearchParams(search || '');
  if (params.get('kind')) return 'fund';
  const raw = String(params.get('step') || '').trim().toLowerCase();
  return STEP_ALIASES[raw] || 'script';
}

export function searchWithStep(search, step) {
  const params = new URLSearchParams(search || '');
  if (!step || step === 'script') params.delete('step');
  else params.set('step', step);
  const next = params.toString();
  return next ? `?${next}` : '';
}

function compiledBytes(result) {
  if (!result) return 0;
  if (Number.isFinite(Number(result.bytecode_len)) && Number(result.bytecode_len) > 0) return Number(result.bytecode_len);
  const hex = result.script_hex || result.contract?.bytecode_hex || '';
  return typeof hex === 'string' ? Math.floor(hex.length / 2) : 0;
}

function compiledEntries(result) {
  if (!result) return 0;
  if (Array.isArray(result.entries)) return result.entries.length;
  if (Array.isArray(result.contract?.entries)) return result.contract.entries.length;
  return 0;
}

/**
 * The five things a person does on Build, in order, with where each one stands.
 * state: 'done' | 'next' | 'todo' | 'attention'
 */
export function buildChecklist({ source = '', compiled = null } = {}) {
  const wrote = String(source || '').trim().length > 0;
  const result = compiled?.result || null;
  const ok = !!(result && result.success && !compiled?.stale);
  const stale = !!(result && result.success && compiled?.stale);
  const refused = !!(result && result.success === false);
  const bytes = ok ? compiledBytes(result) : 0;
  const entries = ok ? compiledEntries(result) : 0;
  const items = [
    {
      id: 'write',
      step: 'script',
      label: 'Write or pick a covenant',
      state: wrote ? 'done' : 'next',
      detail: wrote ? 'The editor has a covenant.' : 'Type SilverScript in the editor, or open Add a rule and pick one.',
    },
    {
      id: 'compile',
      step: 'script',
      label: 'Compile',
      state: ok ? 'done' : stale ? 'attention' : refused ? 'attention' : wrote ? 'next' : 'todo',
      detail: ok
        ? 'The compiler returned a redeem script.'
        : stale
          ? 'The source changed after the last compile. Press Compile again.'
          : refused
            ? 'The compiler refused this source. The reason and the line are under the editor.'
            : 'Press Compile under the editor.',
    },
    {
      id: 'review',
      step: 'design',
      label: 'Design the interface',
      state: ok ? 'next' : 'todo',
      detail: ok
        ? `${bytes} bytes, ${entries} ${entries === 1 ? 'entry' : 'entries'}. Open Design UI to shape the page visitors will use.`
        : 'After a compile, design the page for your covenant in UI Studio.',
    },
    {
      id: 'fund',
      step: 'fund',
      label: 'Fund on Kaspa',
      state: 'todo',
      detail: ok ? 'Open Fund, set the amount, then approve in your wallet.' : 'Fund opens after a clean compile.',
    },
    {
      id: 'publish',
      step: 'studio',
      label: 'Publish an interface',
      state: 'todo',
      detail: 'Once it is funded, your wallet claims it and its interface opens in Studio.',
    },
  ];
  return items;
}
