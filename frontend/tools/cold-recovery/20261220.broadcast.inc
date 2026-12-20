// Connection discovery can fail over. An attempted submission cannot.
const attempted = new Set();
let sending = false;
async function bounded(operation, limit = 20000) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Node timeout')), limit);
    })]);
  } finally { clearTimeout(timer); }
}

async function broadcast(tx, networkId, token, id, coin) {
  const { RpcClient, Resolver } = await initWasm();
  const nodes = (PUBLIC_NODES[networkId] || []).map(url => () => new RpcClient({ url, networkId }));
  nodes.push(() => new RpcClient({ resolver: new Resolver(), networkId }));
  for (const make of nodes) {
    if (token !== review || tx !== signedTx || attempted.has(coin)) return;
    let rpc;
    try {
      rpc = make();
      await bounded(rpc.connect());
      if (token !== review || tx !== signedTx || attempted.has(coin)) return;
      attempted.add(coin);
      showOut($('submitOut'), 'Submitting ' + id + '. Check its status before spending this output again.');
      const result = await bounded(rpc.submitTransaction({ transaction: tx, allowOrphan: false }));
      const returned = result?.transactionId ?? result?.txId ?? result;
      if (returned !== id) throw Error('Unexpected transaction identity');
      showOut($('submitOut'), 'Node accepted ' + id + '. Check confirmation independently.', 'ok');
      return;
    } catch {
      if (attempted.has(coin)) {
        showOut($('submitOut'), 'Submission unconfirmed. Check transaction ' + id + ' and input ' + coin
          + ' on the selected network before trying again. Do not send another copy.', 'err');
        return;
      }
    } finally {
      if (rpc) {
        try { await bounded(rpc.disconnect(), 2000); } catch { /* disconnected or unreachable */ }
      }
    }
  }
  if (token === review) showOut($('submitOut'), 'No connection. Nothing was submitted.', 'err');
}
