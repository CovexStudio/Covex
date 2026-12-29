// The asset census collects browser requests. It must never transmit an
// approval, payment, submission, signing request or challenge to a service.
export const FATAL_VERDICTS = new Set(['invalid','financial','challenge','write','untrusted-write']);

export function classifyRequest(url, method, {allowOrigins = []} = {}) {
  const block = (verdict, reason) => ({verdict, reason});
  let target, path;
  try {
    target = new URL(url);
    path = decodeURIComponent(target.pathname).toLowerCase();
  } catch { return block('invalid', 'Unparseable request'); }
  if (!['http:','https:'].includes(target.protocol) || target.username || target.password ||
      /[%\\]/.test(path)) return block('invalid', 'Unsupported request target');
  const trusted = allowOrigins.some(origin => new URL(origin).origin === target.origin);
  const read = method === 'GET' || method === 'HEAD';
  if (!read && !trusted) return block('untrusted-write', 'Off-origin mutation');
  const valueEndpoint = /^(?:broadcast|sign|signatures?|submit(?:[-_].*)?|send-transaction|tier-intents|pay-invoice|withdraw|transfer|prepare-.+|auth-session)$/;
  if (path.split('/').some(part => valueEndpoint.test(part))) return block('financial','Approval or value endpoint');
  if (path.includes('challenge')) return block('challenge', 'Challenge creation is not a read');
  if (!read) return block('write', 'No write requests during measurement');
  if (!trusted) return block('live-node', 'No off-origin requests during measurement');
  return block('allow', 'Same-origin read');
}
