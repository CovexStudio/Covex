// One SilverScript compile against /api/compile.
// A successful body is forced unchecked. This module does not run the engine
// and does not submit a transaction.

import { isCovenantTemplate } from './covenantRail.js';
import { buildConstructorArgs, DIALECTS, isDialectRejection } from './silverContract.js';

/** A compiler body is unchecked. A covenant template keeps its bytecode and drops the lock. */
export function presentCompileResult(source, data, constructorArgs) {
  const result = {
    ...(data || {}),
    success: true,
    exec_verified: false,
    verification: 'unchecked',
    constructor_args: constructorArgs ?? null,
  };
  if (isCovenantTemplate(source)) {
    result.covenant_template = true;
    result.p2sh_script_hex = null;
    result.address = null;
    result.lock_script_hex = null;
  }
  return result;
}

// A transport failure is not a verdict on the source. 429 is the rate limiter;
// any other status, or no status at all, means the compiler never answered.
export function compilerTransportError(status) {
  const code = Number(status);
  if (code === 429) {
    return 'Covex is rate limiting compile requests from here. Wait a moment and try again. This is not a problem in the source.';
  }
  if (Number.isFinite(code) && code > 0) {
    return `The compiler did not answer (HTTP ${code}). Covex may be unreachable from here; try again in a moment.`;
  }
  return 'The compiler did not answer. Try again in a moment.';
}

// RISC Zero advisory GHSA-g6qg-9j8p-7j87: a Succinct receipt can be forged. rusty-kaspa marks
// the 0x21 proof tag as not for new deployments and silverscript 1.0.2 refuses these calls.
// The pinned silverc still compiles them, so Studio refuses them before the compile request.
export const R0_SUCCINCT_CLOSED = 'r0.succinct verification is closed. The RISC Zero advisory GHSA-g6qg-9j8p-7j87 lets a forged Succinct receipt pass, and Kaspa marks that proof tag as not for new covenants. Use r0.g16.verify(journalHash, proof, imageId), which checks a RISC Zero Groth16 receipt.';

function withoutComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

export function usesR0Succinct(source) {
  return /\br0\s*\.\s*succinct\s*\.\s*(?:\w+\s*\.\s*)?verify\s*\(/.test(withoutComments(String(source || '')));
}

export async function compileSilverDocument({ source, params = [], values = {}, post } = {}) {
  const text = String(source || '');
  if (!text.trim()) return { ok: false, error: 'Nothing is compiled yet.', result: null };
  if (usesR0Succinct(text)) return { ok: false, error: R0_SUCCINCT_CLOSED, result: null };
  if (typeof post !== 'function') return { ok: false, error: compilerTransportError(0), result: null };

  let last = null;
  const dialects = params.length > 0 ? DIALECTS : [null];
  for (const dialect of dialects) {
    let constructorArgs = null;
    if (dialect) {
      const built = buildConstructorArgs(params, values, dialect);
      if (built.errors) {
        if (dialect === DIALECTS[0]) {
          return { ok: false, error: 'Check the constructor values below the editor.', fieldErrors: built.errors, result: null };
        }
        continue;
      }
      constructorArgs = built.args;
    }
    const attempt = await post(constructorArgs);
    const transportStatus = attempt && (attempt.unreachable !== undefined ? attempt.unreachable : attempt.status);
    if (Number(transportStatus) === 429) {
      return { ok: false, error: compilerTransportError(429), result: null };
    }
    if (!attempt || attempt.unreachable !== undefined) {
      return { ok: false, error: compilerTransportError(attempt && attempt.unreachable), result: null };
    }
    const data = attempt.data || {};
    if (data.success === true && typeof data.script_hex === 'string' && data.script_hex.trim()) {
      return {
        ok: true,
        error: '',
        result: presentCompileResult(text, data, constructorArgs),
      };
    }
    if (data.success === true) {
      return { ok: false, error: 'The compiler returned no redeem script. Change the source and press Compile again.', result: null };
    }
    last = data;
    if (!isDialectRejection(data.compiler_message)) break;
  }
  const diagnostic = typeof last?.compiler_message === 'string' ? last.compiler_message : '';
  return {
    ok: false,
    error: last?.error || 'compile failed',
    diagnostic,
    result: null,
  };
}
