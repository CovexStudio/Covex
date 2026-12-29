import { kasText } from '../lib/covenantGames.js';

// A successful submission is still awaiting a separate confirmation lookup.
export function sentText(kind, action, txId, plan) {
  if (!/^[a-f0-9]{64}$/i.test(txId)) return 'Submission uncertain. Check the original coin before acting again.';
  const pending = 'Submitted. Awaiting confirmation.';
  if (kind !== 'dead_switch') return pending;
  if (action === 'check_in') return pending + ' The clock resets when the check-in confirms.';
  if (!plan?.successor && (action === 'cancel' || action === 'trigger')) {
    const fee = kasText(plan?.outputs?.[0]?.value_sompi);
    const net = kasText(plan?.outputs?.[1]?.value_sompi);
    if (!net || !fee) return pending + ' Check the payment and event fee in the transaction.';
    const who = action === 'cancel' ? 'back to you' : 'to the heir';
    return pending + ` If confirmed, ${net} goes ${who} and ${fee} (the event fee) to the event fee vault.`;
  }
  return pending;
}
