// argentStudio.js (grokbot3 gb3argent). The Argent test terminal on Build. Argent is an actor language
// (argent-lang/argent) whose compiler, argentc, writes one plain SilverScript contract per actor. The
// server runs argentc, then the pinned silverc compiles the actor you pick. This module only builds the
// request and reads the answer. It compiles nothing itself. Argent is a test environment and might not be fully finished yet.

export const COMPILERS = Object.freeze([
  Object.freeze({ id: 'silverscript', label: 'SilverScript', testid: 'compiler-silverscript' }),
  Object.freeze({ id: 'argent', label: 'Argent', testid: 'compiler-argent' }),
]);

export const ARGENT_WARNING_TITLE = 'Argent is a test environment';
export const ARGENT_WARNING_TEXT = 'It might not be fully finished yet, so its compiler and output can change. You can still compile covenants and build an interface on them. Read the SilverScript before you fund anything.';

export const ARGENT_STORAGE_KEY = 'covex.studio.argent.source';

export const WALLET_VALUE = '@wallet';

// grokbot3 CC-55 (owner t220u): Build ships no starter code. The Argent editor opens blank.
export const ARGENT_EXAMPLES = Object.freeze([]);

/** The request body for POST /api/compile with the Argent compiler. */
export function argentRequest(source, actor = '', constructorArgs = null) {
  const body = { compiler: 'argent', source: String(source || '') };
  if (actor) body.actor = actor;
  if (Array.isArray(constructorArgs)) body.constructor_args = constructorArgs;
  return body;
}

/** An actor whose constructor needs another actor's hash cannot be funded from Studio yet. */
export function needsOtherActor(actor) {
  return !!actor && Array.isArray(actor.constructor_params)
    && actor.constructor_params.some((p) => String(p?.name || '').startsWith('gen__'));
}

/**
 * Read the answer of a compile request made with compiler "argent" and no constructor values.
 * Returns { ok, error, diagnostic, app, actors, selected, silverscript, example }.
 */
export function readArgentAnswer(status, data) {
  const code = Number(status);
  if (!data || typeof data !== 'object') {
    return { ok: false, error: 'The Argent compiler did not answer. Try again in a moment.', diagnostic: '' };
  }
  if (code === 429) {
    return { ok: false, error: 'Covex is rate limiting compile requests from here. Wait a moment and try again.', diagnostic: '' };
  }
  const info = data.argent;
  if (data.success !== true || !info || !Array.isArray(info.actors)) {
    return {
      ok: false,
      error: typeof data.error === 'string' && data.error ? data.error : 'The Argent compiler did not accept this source.',
      diagnostic: typeof data.compiler_message === 'string' ? data.compiler_message : '',
    };
  }
  const selected = info.actors.find((a) => a.name === info.selected_actor) || info.actors[0] || null;
  return {
    ok: !!selected,
    error: selected ? '' : 'The compiler returned no actors.',
    diagnostic: '',
    app: info.app || '',
    actors: info.actors,
    selected,
    silverscript: selected ? String(selected.silverscript_source || '') : '',
  };
}

/** Constructor values for a generated contract: the example's values when its parameter names match. */
export function valuesForActor(example, actor) {
  const names = new Set((actor?.constructor_params || []).map((p) => p.name));
  const out = {};
  for (const [k, v] of Object.entries(example?.values || {})) if (names.has(k)) out[k] = v;
  return out;
}

/** The record SilverTerminal loads as an example: generated source plus constructor values. */
export function terminalExample(example, actor) {
  return {
    id: `${example?.id || 'argent'}:${actor?.name || ''}`,
    label: actor?.name || 'Argent',
    source: String(actor?.silverscript_source || ''),
    values: valuesForActor(example, actor),
  };
}

export function readStoredArgent() {
  try {
    return window.localStorage.getItem(ARGENT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function writeStoredArgent(source) {
  try {
    window.localStorage.setItem(ARGENT_STORAGE_KEY, String(source || ''));
  } catch {
    // Storage can be blocked. The editor still works.
  }
}
