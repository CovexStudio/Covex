// What the screen may claim after the node has accepted a transaction.
//
// local_record "unsaved" means the chain has the transaction and Covex did not
// finish its own row. The transaction id stays visible. The page must not
// present a completed covenant, payment, or spend.

export function localRecordUnsaved(body) {
  return Boolean(body && body.local_record === 'unsaved');
}

export function unsavedRecordMessage(txId) {
  const id = txId ? String(txId) : 'the transaction';
  return `The node accepted ${id}. The local record did not save.`;
}
