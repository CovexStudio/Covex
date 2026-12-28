// Test-only entry, bundled in memory. No wallet provider, signing method,
// transaction data or network transport is available to these callbacks.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { WalletContext } from '../../src/components/WalletContext.jsx';
import { useGameRunner } from '../../src/lib/useGameRunner.js';

function Review() {
  const option = new URLSearchParams(location.search).has('automatic') ? {autoSend:true} : undefined;
  const runner = useGameRunner(option);
  const [calls, setCalls] = useState(0);
  const start = mode => runner.run('Fixture', async ({signing}) => {
    if (mode === 'decline') {
      signing();
      throw new Error('Review declined');
    }
    return {
      reply:{ok:true,body:{checked:true,may_submit:mode === 'pass',accepted:false}},
      send:async check => {
        check();
        setCalls(n=>n+1);
        return {ok:true,body:{submitted:true,accepted:true,transaction_id:'33'.repeat(32)}};
      },
    };
  });
  return <>
    <output aria-label="Stage">{runner.stage}</output>
    <output aria-label="Callback count">{calls}</output>
    <button onClick={()=>start('pass')}>Review</button>
    <button onClick={()=>start('fail')}>Fail check</button>
    <button onClick={()=>start('decline')}>Decline review</button>
    {runner.ready && <button onClick={runner.send}>Confirm</button>}
    {runner.retry && <button onClick={runner.retry}>Retry</button>}
  </>;
}

export default function GameRunnerFixture() {
  const [activeWalletId, select] = useState('first');
  return <WalletContext.Provider value={{activeWalletId,appNetwork:'mainnet'}}>
    <button onClick={()=>select(id=>id==='first'?'second':'first')}>Switch identity</button>
    <Review />
  </WalletContext.Provider>;
}

createRoot(document.getElementById('root')).render(<GameRunnerFixture />);
