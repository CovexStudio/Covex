import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Regression guard: generateSilverScriptForConfig destructured potReturnPercent
// but the generated SilverScript IGNORED it. The backend DSL compiler
// (backend/src/compiler.rs parse_dsl) reads the reserve return from the generated
// text via the directive
//     ;; PotReturn: <number>
// and SILENTLY DEFAULTS to 2.0 when absent - so a creator who configured a 7%
// reserve return got a covenant compiled at 2%. Covenant semantics (backend
// payout math + every arena preview): the reserve return is a % of the locked
// total routed back to covenant_reserve on resolution, and the recipient is paid
// NET of both the platform fee and that return:
//     net_amount = total - fee - reserve_return.
//
// The fix incorporates potReturnPercent exactly the way feePercent already is:
// a header directive (compiler-visible), a *_basis_points constant, and the
// unlock() math + covenant_reserve payout.
//
// THE DIRECTIVE KEEPS ITS OLD SPELLING ON PURPOSE. The emitted identifiers were
// renamed out of the chance-product vocabulary, but ";; PotReturn:" is matched
// LITERALLY by parse_dsl, so renaming it would put every generated covenant back
// on the silent 2.0 default. That asymmetry is exactly what the first assertion
// below exists to hold in place.
//
// Import recipe (mocks) copied from lib/zk/__tests__/circuit-catalog-honesty.test.js:
// CovexTerminal pulls a lot at module-eval time; we only need the module to
// evaluate so we can call the exported generator.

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

// The EXACT regex the backend compiler uses (compiler.rs line ~142).
const COMPILER_DIRECTIVE = /;; PotReturn:\s*(\d+(?:\.\d+)?)/;

describe('generateSilverScriptForConfig incorporates potReturnPercent', () => {
  it('emits the compiler-parsable ";; PotReturn:" directive with the configured value', () => {
    const script = generateSilverScriptForConfig({
      gameType: 'chess_v1',
      feePercent: 3,
      potReturnPercent: 7.5,
      resolutionMode: 'oracle',
    });
    const m = script.match(COMPILER_DIRECTIVE);
    expect(
      m,
      'missing ";; PotReturn:" directive - backend parse_dsl silently defaults the reserve return to 2.0'
    ).toBeTruthy();
    expect(m[1]).toBe('7.5');
  });

  it('defaults to 2 (parity with backend parse_dsl and terminal-config defaults)', () => {
    const script = generateSilverScriptForConfig({});
    expect(script.match(COMPILER_DIRECTIVE)?.[1]).toBe('2');
  });

  it('declares reserve_return_basis_points alongside fee_basis_points (sibling-field parity)', () => {
    const script = generateSilverScriptForConfig({ feePercent: 3, potReturnPercent: 7.5 });
    expect(script).toContain('fee_basis_points: 300');
    expect(script).toContain('reserve_return_basis_points: 750');
  });

  it('routes the return to covenant_reserve and pays the recipient net of fee + return', () => {
    const script = generateSilverScriptForConfig({ potReturnPercent: 5 });
    expect(script).toContain('input covenant_reserve: PubKey');
    expect(script).toMatch(/let reserve_return = \(total \* reserve_return_basis_points\) \/ 10000;/);
    expect(script).toMatch(/let net_amount = total - fee - reserve_return;/);
    expect(script).toMatch(/VerifyPayout\(treasury, covenant_reserve, reserve_return\)/);
  });

  it('different configured returns generate different scripts (the value is not ignored)', () => {
    const a = generateSilverScriptForConfig({ gameType: 'chess_v1', potReturnPercent: 5 });
    const b = generateSilverScriptForConfig({ gameType: 'chess_v1', potReturnPercent: 9 });
    expect(a).not.toBe(b);
  });

  it('the interactive Terminal generator carries the directive too (source-pinned: it reads component state)', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../CovexTerminal.jsx', import.meta.url)),
      'utf8'
    );
    const hits = src.match(/;; PotReturn: \$\{potReturnPercent\}/g) || [];
    // once in the exported generator, once in the in-component generateSilverScript
    expect(hits.length).toBeGreaterThanOrEqual(2);
  });
});
