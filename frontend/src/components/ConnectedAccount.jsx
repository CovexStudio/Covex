// ConnectedAccount (grokbot3 CS-30 R2). One line in Studio that says which wallet and which account
// will sign, with a way to use another one. Nothing here signs or moves KAS.
import { useWallet } from './WalletContext';
import ChainId from './ChainId.jsx';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import './connectedAccount.css';

const openDrawer = () => window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));

export default function ConnectedAccount({ className = '' }) {
  const { address, walletMeta, wallets, activeWalletId, disconnect } = useWallet();
  const meta = wallets?.find((w) => w.id === activeWalletId) || walletMeta;
  const name = meta?.name || 'Your wallet';
  const key = address ? xonlyOfAddress(address) : '';
  const switchAccount = () => {
    Promise.resolve(typeof disconnect === 'function' ? disconnect() : null).catch(() => null).finally(() => setTimeout(openDrawer, 200));
  };
  if (!address) {
    return (
      <div className={`cx-account ${className}`} data-testid="connected-account" data-state="none">
        <p className="cx-account-line">No wallet connected. Studio signs with Covex Wallet.</p>
        <button type="button" className="cx-account-btn" onClick={openDrawer}>Connect Covex Wallet</button>
      </div>
    );
  }
  return (
    <div className={`cx-account ${className}`} data-testid="connected-account" data-state="connected">
      <p className="cx-account-line">Signing with <b>{name}</b></p>
      <div className="cx-account-addr"><ChainId value={address} kind="address" /></div>
      {key ? <div className="cx-account-addr" data-testid="connected-account-key"><span className="cx-account-k">Signing key</span><ChainId value={key} /></div> : null}
      <button type="button" className="cx-account-btn" onClick={switchAccount} data-testid="connected-account-switch">Switch wallet or account</button>
      <p className="cx-account-help">Covex Wallet keeps several wallets. Pick one under Wallets in its Tools tab, then connect again here.</p>
    </div>
  );
}
