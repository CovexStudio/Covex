import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { WalletContext } from '../src/components/WalletContext.jsx';
import { registerGateHost } from '../src/lib/legalGate.js';
import { MAINNET_TREASURY_ADDRESS } from '../src/config/treasury.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import CovexTerminal from '../src/components/CovexTerminal.jsx';
import '../src/index.css';

// Component fixture only. No provider, signature, broadcast or wallet methods.
window.payers = [1, 2].map(n => encodeKaspaAddress(new Uint8Array(32).fill(n)));
window.treasury = MAINNET_TREASURY_ADDRESS;
registerGateHost(() => new Promise(resolve => { window.answer = resolve; }));
const root = createRoot(document.querySelector('main'));
window.selectWallet = (index, activeWalletId = 'fixture', networkMismatch = false) => {
  const account = {address:window.payers[index], network:'mainnet', appNetwork:'mainnet', activeWalletId, networkMismatch};
  root.render(
    <MemoryRouter>
      <WalletContext.Provider value={account}>
        <CovexTerminal covenant={{}} />
      </WalletContext.Provider>
    </MemoryRouter>
  );
};
window.selectWallet(0);
