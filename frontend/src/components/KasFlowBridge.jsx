import { useEffect } from 'react';
import {
  KaspaWalletProvider as KasFlowProvider,
  kaswareAdapter,
  useWallet as useKasFlowWallet,
} from '@kasflow/wallet-connector/react';

// ── KasFlow quarantine module ──
// This is the ONLY production module allowed to statically import
// '@kasflow/wallet-connector/react': that package statically pulls
// @kasflow/passkey-wallet -> bare '@onekeyfe/kaspa-wasm', the ~15.5MB
// wasm-bindgen glue that vite.config's manualChunks routes into the
// vendor-kaspa-wasm chunk. When WalletContext imported it at top level, the
// entry chunk statically referenced vendor-kaspa-wasm and every first-paint
// visitor downloaded ~5.8MB gzip before interacting.
//
// WalletContext therefore mounts this component ONLY via
// React.lazy(() => import('./KasFlowBridge')) - and only once a flow actually
// wants the kasflow mirror (a KasWare connect). It renders no UI of its own:
// it mounts the KasFlowProvider machinery in a null-rendering sibling subtree
// and hands the live kasflow context value up through onKasflow, so the app's
// children never remount when the module arrives.
// (Import discipline is pinned by WalletContext.lazyKaspaWasm.test.js.)

function KasFlowHandle({ onKasflow }) {
  const kf = useKasFlowWallet();
  // The kasflow context value is memoized upstream (useMemo keyed on its
  // state), so this effect fires only on real state changes - handing the
  // same object back to setState makes React bail out, no render loop.
  useEffect(() => { onKasflow(kf); }, [kf, onKasflow]);
  return null;
}

export default function KasFlowBridge({ onKasflow }) {
  return (
    <KasFlowProvider
      config={{
        appName: 'Covex',
        // MAINNET ONLY: one network exists, so nothing here pretends to branch. (The old
        // fallthrough handed the kit a testnet id for any unrecognized value; a silent
        // conditional coercion is the same disease with a different default.)
        network: 'mainnet',
        autoConnect: false,
        adapters: [kaswareAdapter()],
      }}
    >
      <KasFlowHandle onKasflow={onKasflow} />
    </KasFlowProvider>
  );
}
