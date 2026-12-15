// Privacy-preserving measurement is off until the documented decision
// thresholds are met. This module never sends events, wallet addresses,
// seeds, page content, or cross-site identifiers.

export const MEASUREMENT_ENABLED = false;

export const DECISION_THRESHOLDS = Object.freeze({
  time_to_first_useful_result_seconds: 30,
  successful_publish_rate: 0.5,
  completed_participation_rate: 0.25,
  return_participation_rate: 0.15,
  unresolved_transaction_rate: 0.05,
  recovery_completion_rate: 0.8,
});

export const OUTCOMES = Object.freeze([
  'time_to_first_useful_result',
  'successful_publish_rate',
  'completed_participation',
  'return_participation',
  'unresolved_transaction_states',
  'recovery_completion',
]);

export function recordMeasurement(_event, _payload) {
  return { recorded: false, reason: 'no-telemetry fallback' };
}

export function measurementAllowed() {
  return MEASUREMENT_ENABLED === true;
}
