// Continue is the one source whose constructor is the next locking script.
// A match does not open a send. payoutFundable stays false. Every other
// buffer stays false, including a pasted lookalike and every Build rule.

import { CONTINUE_SOURCE } from './covenantCatalog.js';

export function compiledReceiverBound(source) {
  const text = String(source ?? '').trim();
  if (text.length === 0) return false;
  return text === CONTINUE_SOURCE.trim();
}
