// Names the first Build rule when the editor holds that contract exactly.
// A match is an unsigned-plan tag. It is not a fund, a signature, or an engine check.

import { applyBuildFunction } from './buildFunctions.js';
import {
  BINARY_SOURCE,
  CHANNEL_SOURCE,
  DEADMAN_SOURCE,
  HASHLOCK_SOURCE,
  HTLC_SOURCE,
  RELATIVE_SOURCE,
  TIMELOCK_SOURCE,
} from './studioAuthoring.js';

export const SIGNATURE_RULE_ID = 'signature';
export const HASHLOCK_RULE_ID = 'hashlock';
export const TIMELOCK_RULE_ID = 'timelock';
export const RELATIVE_RULE_ID = 'relative_timelock';
export const HTLC_RULE_ID = 'htlc';
export const CHANNEL_RULE_ID = 'channel';
export const DEADMAN_RULE_ID = 'deadman';
export const BINARY_RULE_ID = 'binary_oracle_select';

function sameSource(left, right) {
  return String(left || '').replace(/\s+$/g, '').trim() === String(right || '').replace(/\s+$/g, '').trim();
}

// Exact samples only. A nearby edit stays untagged. The tag is not a fund or a spend.
export function p0RuleIdForSource(source) {
  const text = String(source || '');
  if (!text.trim()) return '';
  const samples = [
    [SIGNATURE_RULE_ID, applyBuildFunction('', SIGNATURE_RULE_ID)],
    [HASHLOCK_RULE_ID, HASHLOCK_SOURCE],
    [TIMELOCK_RULE_ID, TIMELOCK_SOURCE],
    [RELATIVE_RULE_ID, RELATIVE_SOURCE],
    [HTLC_RULE_ID, HTLC_SOURCE],
    [CHANNEL_RULE_ID, CHANNEL_SOURCE],
    [DEADMAN_RULE_ID, DEADMAN_SOURCE],
    [BINARY_RULE_ID, BINARY_SOURCE],
  ];
  for (const [id, sample] of samples) {
    if (sameSource(text, sample)) return id;
  }
  return '';
}
