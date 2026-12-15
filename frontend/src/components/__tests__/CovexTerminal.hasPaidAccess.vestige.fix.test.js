import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Regression guard for the vestigial hasPaidAccess parameter of
// generateSilverScriptForConfig.
//
// History (verified in source): the generator once read hasPaidAccess from
// COMPONENT scope, so the standalone export threw a ReferenceError; a hotfix
// added the destructured parameter. The gating it fed was then deliberately
// removed under the tier model pinned at CovexTerminal.jsx ~line 947:
//   "ALL build capability is FREE for everyone ... Paid tiers buy ONLY
//    priority placement / featured listing ... they never unlock a circuit
//    or feature" and, inside both generators, "ZK resolution is FREE for
//    everyone ... resolution is never downgraded."
// So the parameter is VESTIGIAL: nothing in the generated output may depend
// on it, and the dead destructure must go (callers may still pass the key;
// it is simply ignored).
//
// Import recipe (mocks) for the terminal, which pulls a heavy dependency graph.

vi.mock('chess.js', () => ({ Chess: class {} }));
vi.mock('react-chessboard', () => ({ Chessboard: () => null }));
vi.mock('@onekeyfe/kaspa-wasm', () => ({}));
vi.mock('../WalletContext', () => ({
  useWallet: () => ({}),
  WalletProvider: ({ children }) => children,
}));
vi.mock('../ToastContext', () => ({
  toast: { success: () => {}, error: () => {}, info: () => {} },
}));
vi.mock('../TransparencyModal', () => ({ default: () => null }));
vi.mock('../ChessPreviewConfig', () => ({
  default: () => null,
  defaultTimeControlFor: () => ({}),
}));
vi.mock('../FullScreenPoker', () => ({ default: () => null }));
vi.mock('../FullScreenBlackjack', () => ({ default: () => null }));
vi.mock('../FullScreenCheckers', () => ({ default: () => null }));
vi.mock('../FullScreenConnect4', () => ({ default: () => null }));
vi.mock('../FullScreenTicTacToe', () => ({ default: () => null }));
vi.mock('../FullScreenReversi', () => ({ default: () => null }));
vi.mock('../FullScreenRPS', () => ({ default: () => null }));
vi.mock('../CovexLogo', () => ({ CovexMark: () => null }));
vi.mock('../../lib/covenant-config/useCovenantConfig', () => ({
  useCovenantConfig: () => ({}),
}));
vi.mock('../../lib/covenant-config/ResolutionSimulator', () => ({ default: () => null }));

const { generateSilverScriptForConfig } = await import('../CovexTerminal.jsx');

const src = readFileSync(
  fileURLToPath(new URL('../CovexTerminal.jsx', import.meta.url)),
  'utf8'
);

describe('generateSilverScriptForConfig: hasPaidAccess is vestigial and removed', () => {
  it('no longer declares the dead hasPaidAccess parameter in its destructure', () => {
    // Scope the assertion to the generator's cfg destructure only -
    // hasPaidAccess legitimately exists elsewhere in the component (the
    // featured-listing banner) and may still be passed by callers.
    const destructure = src.match(
      /export function generateSilverScriptForConfig[\s\S]*?\}\s*=\s*cfg \|\| \{\};/
    );
    expect(destructure, 'generator cfg destructure block not found').toBeTruthy();
    expect(destructure[0]).not.toMatch(/hasPaidAccess/);
  });

  it('tier never gates the generated resolution: output is byte-identical with or without paid access', () => {
    const base = {
      gameType: 'chess_v1',
      resolutionMode: 'custom_oracle',
      customOracleKey: '02'.padEnd(66, 'a'),
      feePercent: 2,
      potReturnPercent: 2,
    };
    const withPaid = generateSilverScriptForConfig({ ...base, hasPaidAccess: true });
    const withoutPaid = generateSilverScriptForConfig({ ...base, hasPaidAccess: false });
    const omitted = generateSilverScriptForConfig({ ...base });
    // The chosen resolution renders for everyone...
    expect(withPaid).toContain('Resolution: Custom Oracle');
    // ...and the tier flag changes NOTHING (resolution is never downgraded).
    expect(withoutPaid).toBe(withPaid);
    expect(omitted).toBe(withPaid);
  });

  it('the proof resolution mode emits no directive and no opcode, whatever a caller asks for', () => {
    // The generator used to answer resolutionMode 'zk' with a ';; Resolution: ZK Proof'
    // directive and an OpZkVerify line. backend/src/compiler.rs parse_dsl no longer reads
    // either, so a source carrying them would claim a check nothing performs. An old caller
    // now falls through to the default resolver block rather than a proof block.
    const out = generateSilverScriptForConfig({
      gameType: 'chess_v1',
      resolutionMode: 'zk',
      zkCircuit: 'chess_v1',
      feePercent: 2,
      potReturnPercent: 2,
    });
    expect(out).not.toContain('OpZkVerify');
    expect(out).not.toContain('ZK Proof');
    expect(out).not.toContain(';; Verifier');
  });
});
