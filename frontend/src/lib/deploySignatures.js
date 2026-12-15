import { bytesToHex } from '@noble/hashes/utils';

// Build the per-input signature array for a multi-UTXO non-custodial deploy. EVERY funding
// UTXO belongs to the deployer, so the SAME in-browser key signs each input's own sighash
// (each commits the same outputs but a different outpoint, so the sighashes differ). The
// returned shape is exactly what submit-deploy expects: [{ index, signature_hex }]. Pure and
// dependency-injected (the signer) so the signing logic is unit-checkable without a key.
// Extracted from pages/EnforcedDeploy.jsx so that page file only exports components
// (react-refresh/only-export-components); the private key never leaves the device either way.
export function buildDeploySignatures(inputs, sign) {
  return (inputs || []).map((inp) => ({
    index: inp.index,
    signature_hex: bytesToHex(sign(inp.sighash)),
  }));
}
