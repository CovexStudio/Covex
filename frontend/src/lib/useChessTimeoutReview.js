import { useLayoutEffect, useRef, useState } from 'react';

// A single-use decision. Escape, backgrounding, account changes, unmount,
// or expiry release the pending runner without granting permission.
export function useChessTimeoutReview(me, data) {
  const current = useRef(me);
  const [request,setRequest] = useState(null);
  useLayoutEffect(() => { current.current = me; }, [me]);
  useLayoutEffect(() => {
    if (!request) return;
    if (data.error || data.row?.current_coin?.unspent !== true || data.row.status !== (request.payout ? 'ended' : 'live') ||
        data.row.current_coin.tx_id !== request.row.current_coin.tx_id ||
        data.row.current_coin.redeem_hex !== request.row.current_coin.redeem_hex ||
        data.row.current_coin.index !== request.row.current_coin.index ||
        data.row.current_coin.value_sompi !== request.row.current_coin.value_sompi ||
        data.row.covenant_id !== request.row.covenant_id ||
        me.networkMismatch || me.address !== request.address) request.finish(false);
  }, [request, data, me]);
  const ask = (details,signal) => new Promise(resolve => {
    if (signal.aborted || document.hidden) { resolve(false); return; }
    let pending = true;
    const cancel = () => finish(false);
    const timer = setTimeout(cancel,60000);
    function finish(answer) {
      if (!pending) return;
      pending = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',cancel);
      signal.removeEventListener('abort',cancel);
      setRequest(null);
      resolve(answer === true && !document.hidden && !signal.aborted);
    }
    signal.addEventListener('abort',cancel,{once:true});
    document.addEventListener('visibilitychange',cancel);
    setRequest({...details,finish});
  });
  return {ask, wallet:()=>current.current, request};
}
