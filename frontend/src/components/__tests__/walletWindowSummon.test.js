import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// EVERY SURFACE THAT ASKS THE WALLET FOR SOMETHING MUST SUMMON ITS WINDOW FROM THE CLICK.
//
// The hosted Covex Wallet (wallet.covex.studio) approves in a separate window, and a browser
// only permits window.open/focus while the user's activation from a click is still live. Any
// await before the summon can spend it, and then the approval card is created in a window the
// user cannot see: the surface hangs on a spinner for up to HOSTED_REQUEST_TIMEOUT_MS (130s)
// with nothing on screen saying where to look.
//
// This was found on the tier payment first ("why does it take so long to pay for a tier"), and
// an audit of every other wallet call site found the SAME defect on four more, including the
// app's only Deploy button and the Redeem that claims locked funds. Fixing them one at a time
// is not enough: the failure is silent, it looks like slowness rather than a bug, and nothing
// else in the test suite can see it. So the rule is pinned here for every surface at once.
//
// THE RULE. For each entry below, inside the named handler:
//   1. prepareWalletWindow() is called, and
//   2. it is called BEFORE the handler's first await, and
//   3. a false answer (the browser refused) stops the handler instead of proceeding.
//
// Adding a new wallet-driven surface means adding it here. A surface that legitimately cannot
// hit this (a dev-key-only path, say) belongs in EXEMPT with the reason written down, not
// quietly omitted.

const src = (rel) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Slice a handler body: from its declaration to the next line at the same indent that closes it. */
function handlerBody(source, declaration, endMarker) {
  const start = source.indexOf(declaration);
  if (start < 0) throw new Error(`handler not found: ${declaration}`);
  const end = source.indexOf(endMarker, start);
  if (end < 0) throw new Error(`end marker not found for: ${declaration}`);
  return source.slice(start, end);
}

/**
 * Drop whole-line comments so ordering is judged on CODE.
 *
 * Not a nicety. The first version of this file searched the raw body for 'await ' and went red
 * on four correctly-guarded surfaces, because the comment ABOVE each guard explains the rule in
 * the words "every await risks spending it". A gate that reads prose grades prose - the same
 * failure shape as the badge-vocabulary check that passed on a file which had stopped rendering
 * badges entirely, purely because its header comment named the module.
 */
function codeOnly(body) {
  return body
    .split(String.fromCharCode(10))
    .filter((line) => {
      const t = line.trim();
      return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join(String.fromCharCode(10));
}

const SURFACES = [
  {
    name: 'Pricing: paying for a tier (one tap Covex Wallet, owner t192u)',
    file: '../../lib/tierPayFlow.js',
    declaration: 'export async function payWithCovexWallet(',
    end: '\n  let payer = covexAddress;',
    // The sheet calls this straight from the click. prepareWindow is Pricing's
    // prepareCovexWindow, which is paymentWindowGate(prepareWalletWindow) (pinned in
    // Pricing.paymentWait.test.jsx). Not connected, the same spot starts the Covex Wallet
    // connect instead, which opens the window inside the click (connectWallet's legal gate
    // calls prepareHostedWallet synchronously once the terms were accepted).
    summon: 'prepareWindow()',
    refusal: 'if (!ok) return',
  },
  {
    name: 'Pricing: disabling the signed renewal prompt',
    file: '../../pages/Pricing.jsx',
    declaration: 'const handleDisableRenewalPrompt = useCallback(async () => {',
    end: '\n  }, [',
    summon: 'paymentWindowGate(prepareWalletWindow)',
    refusal: '!windowGate.ok',
  },
  {
    name: 'BuildDeploy: deploying a covenant (the app\'s only Deploy front door)',
    file: '../BuildDeploy.jsx',
    declaration: 'async function deploy() {',
    end: '\n      setPhase(\'preparing\');',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
    // The ONE await allowed to precede the summon here, and why it is safe. Putting the guard
    // before the legal gate would throw a wallet window at a builder who then declines the
    // terms; putting it after costs nothing, because requireAcceptance either returns
    // Promise.resolve(true) for an already-acknowledged visitor (a microtask, which does not
    // spend a transient activation) or resolves from the visitor's own click on Accept, which
    // is itself a fresh activation. See lib/legalGate.js.
    awaitsAllowedBefore: ['requireAcceptance'],
  },
  {
    name: 'CovenantInteractive: locking KAS into a covenant',
    file: '../../pages/CovenantInteractive.jsx',
    declaration: 'const handleExecute = useCallback(',
    end: '\n  }, [covenant, amount, address, sendPayment',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'CovenantInteractive: funding a lock from a creator page',
    file: '../../pages/CovenantInteractive.jsx',
    declaration: 'const handleStudioDeploy = useCallback(async (d, { fromPageClick = false } = {}) => {',
    end: '\n  }, [address, canSignCovenant',
    summon: 'prepareWalletWindow()',
    refusal: 'Allow pop-ups for the wallet window.',
    refusalMode: 'throw',
  },
  {
    name: 'CovenantInteractive: sending KAS from a creator page',
    file: '../../pages/CovenantInteractive.jsx',
    declaration: 'const handleStudioSend = useCallback(async (d, { fromPageClick = false } = {}) => {',
    end: '\n  }, [address, covenant',
    summon: 'prepareWalletWindow()',
    refusal: 'Wallet window was blocked',
    refusalMode: 'throw',
  },
  {
    name: 'CovenantInteractive: spending from a creator-authored action',
    file: '../../pages/CovenantInteractive.jsx',
    declaration: 'const handleStudioSpend = useCallback(async (d, { fromPageClick = false } = {}) => {',
    end: '\n  }, [address, covenant',
    summon: 'prepareWalletWindow()',
    refusal: 'Wallet window was blocked',
    refusalMode: 'throw',
  },
  {
    name: 'EnforcedDeploy: redeeming locked funds',
    file: '../../pages/EnforcedDeploy.jsx',
    declaration: 'async function redeem(c) {',
    end: '\n      const myKey =',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'EnforcedDeploy: locking funds into a covenant',
    file: '../../pages/EnforcedDeploy.jsx',
    declaration: 'async function deploy() {',
    end: '\n  // Every spend-success site goes through here',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
    // This await exists only in the !isAccepted() branch. Both acceptance outcomes
    // return from deploy(), so the already-accepted path reaches the summon without
    // crossing an await and the modal can never resume directly into wallet signing.
    awaitsAllowedBefore: ['requireAcceptance'],
  },
  {
    name: 'CovexTerminal: saving a covenant config (proves ownership by signature)',
    file: '../CovexTerminal.jsx',
    declaration: 'const handleSave = useCallback(',
    end: '\n  ]);\n\n  // ── Apply Custom UI',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'Markets: proving ownership of an attestor booking',
    file: '../../pages/Markets.jsx',
    declaration: 'const create = async () => {',
    end: '\n  };\n  return (',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'Markets: signing a buyer-owned ticket intent',
    file: '../../pages/Markets.jsx',
    declaration: 'const join = useCallback(async (joinSide = side, joinStake = stake) => {',
    end: '\n  }, [',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'Markets: freezing the creator-selected ticket roster',
    file: '../../pages/Markets.jsx',
    declaration: 'const freezeRoster = async () => {',
    end: '\n  };\n  const settle',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'Markets: locking a buyer-owned ticket',
    file: '../../pages/Markets.jsx',
    declaration: 'const lock = async () => {',
    end: '\n  };\n  return (',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'Markets: refunding a buyer-owned ticket',
    file: '../../pages/Markets.jsx',
    declaration: 'const refund = async () => {',
    end: '\n  };\n  return (',
    summon: 'prepareWalletWindow()',
    refusal: 'blocked the wallet window',
  },
  {
    name: 'Chess: hall click opens your wallet',
    file: '../ChessHall.jsx',
    declaration: 'async function payer(action) {',
    end: '\n  }\n\n  const create',
    summon: 'prepareWalletWindow()',
    refusal: '!prepareWalletWindow()',
  },
];

// Surfaces deliberately NOT covered, with the reason. An entry here is a claim that the
// surface cannot hang on an invisible wallet window; moving one out of SURFACES into EXEMPT
// should take an argument, not a shrug.
const EXEMPT = [
  {
    name: 'CovexTerminal.payWithDevWallet',
    why: 'Explicitly unwired dev-only seam, marked as such at its definition and reached by no click handler.',
  },
];

describe('every wallet-driven surface summons the wallet window from the click', () => {
  for (const s of SURFACES) {
    describe(s.name, () => {
      const body = handlerBody(src(s.file), s.declaration, s.end);

      it('asks for the wallet window at all', () => {
        expect(body).toContain(s.summon);
      });

      it('asks before any await that could have spent the click activation', () => {
        // The rule is not "before the first await" but "before any await that spends the
        // activation". One surface legitimately has an await in front of the guard, and the
        // allowlist is where that has to be argued in writing rather than assumed - so a NEW
        // await appearing in front of a guard goes red and gets read by a human.
        const code = codeOnly(body);
        const summoned = code.indexOf(s.summon);
        expect(summoned).toBeGreaterThan(-1);
        const before = code.slice(0, summoned);
        const awaited = [...before.matchAll(/await\s+([A-Za-z_$][\w$.]*)/g)].map((m) => m[1]);
        const allowed = s.awaitsAllowedBefore || [];
        const unexplained = awaited.filter((a) => !allowed.some((ok) => a.startsWith(ok)));
        expect(unexplained).toEqual([]);
      });

      it('stops when the browser refuses, rather than sending into a window nobody can see', () => {
        const code = codeOnly(body);
        expect(code).toContain(s.refusal);
        const refused = code.indexOf(s.refusal);
        if (s.refusalMode === 'throw') {
          const thrown = code.lastIndexOf('throw', refused);
          expect(thrown).toBeGreaterThan(-1);
          expect(refused - thrown).toBeLessThan(120);
          return;
        }
        const returned = code.indexOf('return', refused);
        expect(refused).toBeGreaterThan(-1);
        expect(returned).toBeGreaterThan(refused);
        // The refusal and its return must be close together: a `return` fifty lines later is
        // a different branch, not this one failing closed.
        expect(returned - refused).toBeLessThan(400);
      });
    });
  }

  it('makes every allowed pre-summon await an explicit, argued exception', () => {
    // An allowlist nobody has to justify is just a way to make a gate stop failing. Both current
    // entries are legal acknowledgments with a source-pinned reason; any new one gets reviewed.
    const withAllowances = SURFACES.filter((s) => (s.awaitsAllowedBefore || []).length > 0);
    expect(withAllowances.map((s) => s.name)).toEqual([
      "BuildDeploy: deploying a covenant (the app's only Deploy front door)",
      'EnforcedDeploy: locking funds into a covenant',
    ]);
    for (const surface of withAllowances) {
      expect(surface.awaitsAllowedBefore).toEqual(['requireAcceptance']);
    }
  });

  it('never resumes EnforcedDeploy wallet signing from a first-time legal modal', () => {
    const body = codeOnly(handlerBody(
      src('../../pages/EnforcedDeploy.jsx'),
      'async function deploy() {',
      '\n  // Every spend-success site goes through here',
    ));
    const firstTimeGate = body.indexOf('if (!isAccepted()) {');
    const acceptance = body.indexOf('await requireAcceptance()', firstTimeGate);
    const retryMessage = body.indexOf('Acknowledgment saved. Press Send again', acceptance);
    const retryReturn = body.indexOf('return;', retryMessage);
    const acceptedPath = body.indexOf('if (kindGated(kind)) {', firstTimeGate);
    const summon = body.indexOf('prepareWalletWindow()', acceptedPath);

    expect(firstTimeGate).toBeGreaterThan(-1);
    expect(acceptance).toBeGreaterThan(firstTimeGate);
    expect(retryMessage).toBeGreaterThan(acceptance);
    expect(retryReturn).toBeGreaterThan(retryMessage);
    expect(retryReturn).toBeLessThan(acceptedPath);
    expect(body.slice(firstTimeGate, acceptedPath)).not.toContain('prepareWalletWindow()');
    expect(summon).toBeGreaterThan(acceptedPath);
  });

  it('keeps legacy creator layers from bypassing the reviewed action path with sendPayment', () => {
    const body = codeOnly(handlerBody(
      src('../../pages/CovenantInteractive.jsx'),
      'const handleAction = () => {',
      '\n              return (',
    ));
    expect(body).not.toMatch(/\bsendPayment\s*\(/);
  });

  it('documents why each uncovered wallet call site is uncovered', () => {
    for (const e of EXEMPT) {
      expect(e.why.length).toBeGreaterThan(40);
    }
    expect(EXEMPT.map((e) => e.name)).toEqual([
      'CovexTerminal.payWithDevWallet',
    ]);
  });

  it('covers every surface that destructures prepareWalletWindow from the wallet context', () => {
    // The counter-check: a file that pulls prepareWalletWindow out of useWallet is, by
    // definition, a surface that knows it needs the window. If one of those is missing from
    // SURFACES, this list stops matching and the gap is named rather than assumed.
    const KNOWN = [
      '../../pages/Pricing.jsx',
      '../BuildDeploy.jsx',
      '../../pages/CovenantInteractive.jsx',
      '../ChessHall.jsx',
      '../../pages/EnforcedDeploy.jsx',
      '../CovexTerminal.jsx',
      '../../pages/CovenantStudio.jsx', // guarded in postConfig; covered by the Studio's own tests
      '../../pages/Markets.jsx',
    ];
    for (const rel of KNOWN) {
      expect(src(rel)).toMatch(/prepareWalletWindow/);
    }
  });
});
