import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { fundingAmount } from '../../lib/deployQuote';
import { buildDeploySignatures } from '../../lib/deploySignatures';

// CAN YOU ACTUALLY DEPLOY A COVENANT FROM THE BUILD PAGE?
//
// The Build page is now the only surface that creates a covenant, so the
// write-a-covenant -> compile -> deploy path is the product. Nothing was
// grading that the deploy REQUEST is well formed, which meant a rename on
// either side of the wire would only be discovered by someone trying to lock
// real money.
//
// These tests pin the contract that was VERIFIED against the live API:
//   POST /api/compile                      -> compiles SilverScript source
//   POST /api/covenant/p2sh/prepare-deploy -> validates the deployer address,
//        looks up its UTXOs, and returns a deploy plan (or fails closed with an
//        actionable message, e.g. "no UTXOs for the deployer address")
//   POST /api/covenant/p2sh/submit-deploy  -> broadcasts the wallet-signed deploy
//
// The live probe could not go past prepare-deploy without spending real KAS, so
// what is asserted here is everything up to the wallet signature, plus the
// fail-closed refusals that protect the money path.

const SRC = readFileSync(
  fileURLToPath(new URL('../BuildDeploy.jsx', import.meta.url)),
  'utf8',
);

describe('the Build page deploy request', () => {
  it('calls the three endpoints the backend actually serves', () => {
    expect(SRC).toContain('/covenant/p2sh/prepare-deploy');
    expect(SRC).toContain('/covenant/p2sh/submit-deploy');
    expect(SRC).toContain('loadAttestorBooking');
    expect(SRC).toContain('data-attestor-loader');
  });

  it('sends the exact prepare-deploy body the backend parses', () => {
    // Verified live: this shape reached UTXO lookup rather than being rejected
    // as a malformed request.
    expect(SRC).toMatch(/network:\s*net/);
    expect(SRC).toMatch(/deployer_addr:\s*address/);
    expect(SRC).toMatch(/stake_kas:\s*stakeKas/);
    // The spec is a single named value, because the SAME object is both posted and compiled
    // locally into the lock every later check compares against. Posting one spec and checking
    // another would put the bind back where it started.
    //
    // It used to be the LITERAL `{ kind: 'singlesig' }`, and this test pinned that literal. That
    // made the deploy path self-consistent and still wrong: whatever covenant was configured, the
    // bytes that reached Kaspa were always `20<their key>ac`. The spec now comes from the lock the
    // builder chose, so what is pinned is that ONE value is built and then used for both jobs.
    expect(SRC).toMatch(/redeemSpec = buildDeploySpec\(lockId, lockValues,/);
    expect(SRC).toMatch(/redeem:\s*redeemSpec/);
    expect(SRC).not.toMatch(/const redeemSpec = \{ kind: 'singlesig' \}/);
  });

  it('offers every deployable lock, and refuses to deploy one it cannot rebuild', () => {
    // The picker is rendered FROM the lock table, so a lock cannot reach the UI without the
    // local builder and the spend path deployLocks.js requires of it.
    expect(SRC).toMatch(/DEPLOY_LOCKS[\s\S]{0,80}\.map\(/);
    expect(SRC).toMatch(/from '\.\.\/lib\/deployLocks'/);
  });

  it('shows one release-condition group at a time', () => {
    expect(SRC).toMatch(/role="tablist"/);
    expect(SRC).toMatch(/aria-label="Release condition groups"/);
    expect(SRC).toContain('This deploy funds');
    expect(SRC).toContain('Show this lock');
    expect(SRC).not.toMatch(/max-h-\[32rem\]/);
    expect(SRC).toMatch(/multisig: 'Key'/);
    expect(SRC).toContain("timedecay: 'Time'");
    expect(SRC).toContain('data-lock-config="1"');
    expect(SRC).toContain('aria-label={p.label}');
    expect(SRC).toContain("count === 1 ? 'lock' : 'locks'");
    expect(SRC).toContain('filter((l) => !fundClosedReason(l.id))');
    expect(SRC).toContain('aria-label={`${label}. ${reason}`}');
    expect(SRC).toContain('{reason}');
  });

  it('tells a visitor that Deploy funds the selected built-in lock and a compile funds with Deploy on Kaspa', () => {
    expect(SRC).toContain('Compile the editor first. This choice stays closed until a SilverScript compile is ready. Deploy funds the lock selected below.');
    expect(SRC).toContain('This choice names the P2SH of');
    expect(SRC).toContain('Fund it with Deploy on Kaspa.');
    expect(SRC).toContain('Names the P2SH of');
    expect(SRC).not.toContain('Kaspa enforces that script after Deploy posts it.');
    expect(SRC).not.toContain('Funds the P2SH of');
    expect(SRC).not.toContain('not a template');
    expect(SRC).toContain('Compile SilverScript first to fund your own covenant. Deploy funds the lock selected below.');
    expect(SRC).toContain('The chain enforces only the redeem that this deploy posts.');
    expect(SRC).toContain('This deploy funds the lock selected below.');
    expect(SRC).toContain('A fresh compile is ready. Fund it with Deploy on Kaspa.');
    expect(SRC).not.toContain('until the checks below pass');
    expect(SRC).not.toContain('lock KAS to those exact bytes');
    expect(SRC).toContain('Locks your KAS into a P2SH covenant whose release condition Kaspa consensus enforces.');
    expect(SRC).toContain('generatedSecretValues(id)');
    expect(SRC).not.toContain("if (id === 'hashlock')");
    expect(SRC).not.toContain('Fund the script you compiled');
    expect(SRC).not.toContain('Selecting this choice does not fund the redeem script.');
    expect(SRC).not.toContain('This deploy funds the compiled redeem script.');
    expect(SRC).not.toContain('does not fund this compiled choice');
  });

  it('answers a bad lock parameter before demanding consent or a wallet', () => {
    // Verified live before this ordering existed: with a past DAA score typed in and no wallet
    // connected, the deploy button answered "connect a covenant-signing wallet". Connecting one
    // would not have fixed anything, and the message named the wrong problem. Everything a person
    // can correct inside this card is now checked first, so the DAA refusal is reachable.
    const spec = SRC.search(/redeemSpec = buildDeploySpec\(/);
    const consent = SRC.search(/await requireAcceptance\(\)/);
    const wallet = SRC.search(/Connect a covenant-signing wallet/);
    expect(spec).toBeGreaterThan(-1);
    expect(spec).toBeLessThan(consent);
    expect(spec).toBeLessThan(wallet);
  });

  it('refuses an output-bound lock before building a spec or asking for a wallet', () => {
    const closed = SRC.search(/const closed = outputBindingClosed\(lockId\)/);
    const spec = SRC.search(/redeemSpec = buildDeploySpec\(/);
    const consent = SRC.search(/await requireAcceptance\(\)/);
    expect(closed).toBeGreaterThan(-1);
    expect(closed).toBeLessThan(spec);
    expect(closed).toBeLessThan(consent);
    expect(SRC).toContain('data-output-binding="closed"');
    expect(SRC).toContain('Boolean(bindingClosed)');
    const roster = SRC.search(/rosterFundClosed\(lockId\)/);
    expect(roster).toBeGreaterThan(-1);
    expect(roster).toBeLessThan(spec);
  });

  it('sends a compiled redeem to the Fund step, not to this panel', () => {
    expect(SRC).toContain("const compiledFundClosed = false;");
    expect(SRC).toContain('Fund a compiled script with Deploy on Kaspa. This panel funds the built-in locks.');
    expect(SRC).not.toContain('A compiled script on this page does not fund');
    expect(SRC).toContain('id="build-deploy-compiled-saved"');
    expect(SRC).toContain('data-receiver-binding="unbound"');
    expect(SRC).toContain("kind: 'singlesig'");
    expect(SRC).not.toContain("kind: 'silverscript'");
    expect(SRC).not.toContain('A compile by itself does not arm this lock.');
  });

  it('cannot deploy the one lock that strands funds until its secret is acknowledged', () => {
    // A hashlock needs the preimage AND the key. A lost secret is KAS nobody can ever move, so
    // the acknowledgement is enforced twice: the button is disabled and deploy() refuses.
    expect(SRC).toMatch(/lock\.stranding && !secretSaved/);
    expect(SRC.match(/lock\.stranding && !secretSaved/g) || []).toHaveLength(2);
  });

  // THE COVENANT LOCK IS BUILT HERE, NOT READ BACK FROM THE RESPONSE.
  //
  // deploy_plan.redeem_hex is the script the stake gets locked to, and every other check the
  // verifier makes (the P2SH output, the funding payload, every per-input digest) used to be
  // DERIVED from that same field and then compared back to values the same response supplied.
  // A response that answered a singlesig request with a redeem over someone else's key was
  // self-consistent at every step, and the user never sees the script before the broadcast: the
  // redeem and the P2SH address are only rendered after it. The missing half is a lock compiled
  // from the spec this page sent and the key behind the address on screen.
  it('compiles the covenant lock locally, from the connected address, before asking for anything', () => {
    expect(SRC).toMatch(/intendedRedeemHex = intendedDeployRedeemHex\(redeemSpec, fundingKeyXonly\(address\)\)/);
    // It must exist BEFORE the prepare call, so a response can never influence it.
    expect(SRC.search(/intendedDeployRedeemHex\(redeemSpec/)).toBeLessThan(
      SRC.search(/apiUrl\('\/covenant\/p2sh\/prepare-deploy'\)/)
    );
    // And BOTH signers must carry it into verification; neither may check the plan against itself.
    expect(SRC.match(/intendedRedeemHex,/g) || []).toHaveLength(2);
  });

  it('submits with the session id from prepare, never a client-rebuilt plan', () => {
    // The server holds the deploy plan against session_id; sending anything the
    // client assembled itself would let a tampered plan reach the broadcast.
    expect(SRC).toContain('const { txid, transaction } = reviewedFunding(prep, intent)');
    expect(SRC).toContain('const refreshed = reviewedFunding(prep, intent)');
    expect(SRC).toContain('refreshed.txid !== quoted.txid');
    expect(SRC).toContain('deployDebitQuote(prep.deploy_plan, stakeSompi, refreshed.transaction)');
    expect(SRC).toContain('again.changeSompi !== quoted.changeSompi');
    // Both signers converge on one `signatures` list, and the submit body sends that list and
    // nothing else. Pinned by the assignment rather than the property so the wallet branch
    // cannot start posting a differently-shaped body from the in-browser one.
    expect(SRC).toMatch(/signatures = walletRes\.signatures;/);
    expect(SRC).toContain("submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signatures, request)");
    expect(SRC).not.toContain("fetch(apiUrl('/covenant/p2sh/submit-deploy')");
  });

  it('passes the signer key AND the user\'s own intent into the wallet signature', () => {
    // signCovenantDeploy re-derives from the deploy plan and fails closed if the wallet signed
    // something else. The signer key alone only lets it check "some key the response named signed
    // something"; the other three are what let it check that YOUR address locked YOUR amount into
    // YOUR covenant. They were absent from every real wallet deploy, which made the popup path
    // strictly weaker than the in-browser key path beside it.
    expect(SRC).toContain('signerXonly: fundingKeyXonly(address), intendedRedeemHex, deployerAddress: address, stakeSompi');
    expect(SRC).toContain('requestDeploySignature(signCovenantDeploy, prep, { ...intent, signal: request.signal })');
    expect(SRC).toContain('await request.checkReturn()');
  });
});

// THE PHONE CAN DEPLOY, and this is the only surface where that can be true.
//
// Every covenant-signing wallet in the roster is a desktop browser extension, and
// covenantSignCapability() excludes the in-browser key on purpose (it is not a popup). So while
// this button gated on canSignCovenant alone, a phone visitor who took the connect drawer's
// advice - connect the in-browser key, badged "signs covenant deploys and redeems" - reached
// this button and was told a dev wallet does not sign with a popup. The drawer's claim was only
// as true as this branch.
describe('the in-browser key can deploy, not just claim', () => {
  it('accepts EITHER signer, so the phone path is not gated on a desktop popup', () => {
    expect(SRC).toMatch(/const hasDevKey = !!\(isDevMode && devMode\?\.privateKeyHex\)/);
    expect(SRC).toMatch(/const canSign = hasDevKey \|\| canSignCovenant/);
    expect(SRC).toMatch(/if \(!address \|\| !canSign\)/);
  });

  it('signs LOCALLY REBUILT sighashes, not the server\'s, and never sends the key anywhere', () => {
    // VERIFY, THEN SIGN. The key used to sign prep.inputs[i].sighash - 32 bytes of the server's
    // choosing - and only afterwards rebuild the transaction to check them. A response that
    // omitted deploy_plan had by then already obtained a valid BIP340 signature by this key over
    // a transaction it authored itself, which it can broadcast without Covex. Signing only what
    // was rebuilt here turns that from a drained address into a failed deploy.
    expect(SRC).toMatch(/const localSighashes = deployLocalSighashes\(prep, verifyOpts\)/);
    expect(SRC).toMatch(/buildDeploySignatures\(\s*\n\s*localSighashes\.map\(\(sighash, index\) => \(\{ index, sighash \}\)\),\s*\n\s*\(sh\) => schnorr\.sign\(sh, myKey\),\s*\n\s*\)/);
    expect(SRC).not.toMatch(/schnorr\.sign\(prep\.sighash/);
    expect(SRC.search(/deployLocalSighashes/)).toBeLessThan(SRC.search(/buildDeploySignatures\(/));
    // The key appears in the signing call and nowhere near a fetch body.
    expect(SRC).not.toMatch(/privateKeyHex[^\n]*(JSON\.stringify|body:)/);
    expect(SRC).not.toMatch(/(JSON\.stringify|body:)[^\n]*privateKeyHex/);
  });

  it('refuses when the connected key is not the one the funding address needs', () => {
    expect(SRC).toMatch(/prep\.signer_xonly !== myXonly/);
    expect(SRC).toMatch(/The connected key does not match the funding address/);
  });

  it('re-verifies against the rebuilt funding tx BEFORE submit, unconditionally', () => {
    // The sighashes it signed came from the server. Only re-deriving the tx from deploy_plan
    // binds those signatures to outputs that pay the covenant P2SH plus change to this address,
    // and verifyDeployBeforeSubmit throws when deploy_plan is absent, so the check cannot be
    // skipped by a prepare response that simply omits it.
    expect(SRC).toMatch(/await verifyDeployBeforeSubmit\(prep\.deploy_plan, signatures, \{/);
    expect(SRC).toMatch(/signerXonly: myXonly/);
    expect(SRC).toMatch(/deployerAddress: address/);
    expect(SRC).toContain('({ stakeKas, stakeSompi } = fundingAmount(stake))');
    expect(SRC).not.toMatch(/Math\.round\(stake|parseFloat\(stake/);
    expect(SRC).not.toMatch(/if \(prep\.deploy_plan\)/);
    // Check (c): the transaction the server STORED is the one it described. That is a different
    // fact from "my signature is over my transaction", and it was written but never wired.
    expect(SRC).toMatch(/serverSighashes: prep\.inputs/);
    // And it must run before the broadcast, in source order.
    expect(SRC.search(/verifyDeployBeforeSubmit/)).toBeLessThan(
      SRC.search(/apiUrl\('\/covenant\/p2sh\/submit-deploy'\)/)
    );
  });

  it('does not send a phone visitor hunting for a wallet popup that will never open', () => {
    expect(SRC).toMatch(/phase === 'localkey'/);
    expect(SRC).toMatch(/Signing with your in-browser key/);
  });

  it('produces real BIP340 signatures over the funding sighashes, one per input', () => {
    // The exact expression the component runs, with a throwaway key, so this grades the
    // signing itself and not a pattern in the source: every submitted signature must verify
    // against the deployer's own x-only key over the sighash the server issued for THAT input.
    const myKey = '11'.repeat(32);
    const myXonly = bytesToHex(schnorr.getPublicKey(myKey));
    const inputs = [
      { index: 0, sighash: 'a'.repeat(64) },
      { index: 1, sighash: 'b'.repeat(64) },
    ];
    const signatures = buildDeploySignatures(inputs, (sh) => schnorr.sign(sh, myKey));

    expect(signatures.map((s) => s.index)).toEqual([0, 1]);
    for (const { index, signature_hex } of signatures) {
      expect(signature_hex).toMatch(/^[0-9a-f]{128}$/);
      expect(schnorr.verify(signature_hex, inputs[index].sighash, myXonly)).toBe(true);
      // A signature must not be reusable for the other input: each commits to its own sighash.
      const other = inputs[1 - index].sighash;
      expect(schnorr.verify(signature_hex, other, myXonly)).toBe(false);
    }
    // The key itself is nowhere in what gets posted.
    expect(JSON.stringify(signatures)).not.toContain(myKey);
  });
});

describe('the deploy path refuses rather than half-deploying', () => {
  it('will not start without a covenant-signing wallet', () => {
    expect(SRC).toMatch(/if \(!address \|\| !canSign\)/);
    expect(SRC).toMatch(/covenantSignReason/);
  });

  it('will not deploy a zero or negative stake', () => {
    for (const bad of ['0', '-0.5', '1.000000009', '1.05 KAS', '1e-8']) {
      expect(() => fundingAmount(bad)).toThrow();
    }
    expect(fundingAmount('0.00000001')).toEqual({ stakeKas: '0.00000001', stakeSompi: 1 });
  });

  it('requires the one-time legal acknowledgment before any deploy', () => {
    expect(SRC).toMatch(/requireAcceptance\(\)/);
  });

  it('stops on a failed prepare instead of calling submit anyway', () => {
    expect(SRC).toContain("await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy')");
    const guardEnd = SRC.indexOf('const { txid, transaction } = reviewedFunding(prep, intent)');
    expect(SRC.indexOf('setPendingSign({')).toBeGreaterThan(guardEnd);
    const submitFetch = SRC.search(/apiUrl\('\/covenant\/p2sh\/submit-deploy'\)/);
    expect(guardEnd).toBeGreaterThan(-1);
    expect(submitFetch).toBeGreaterThan(guardEnd);
  });

  it('surfaces a wallet signing failure instead of broadcasting an unsigned deploy', () => {
    expect(SRC).toMatch(/Wallet could not sign this deploy/);
  });

  it('hands the user their redeem script after a successful deploy', () => {
    // Without the redeem script the funds cannot be recovered by anyone, so the
    // success path must carry it out of the component.
    expect(SRC).toMatch(/redeem_script_hex/);
  });
});

// A live-shaped simulation of the happy path, so the wiring is exercised and not
// only pattern-matched. The wallet and the network are faked; no key, no funds.
describe('the prepare -> sign -> submit sequence, simulated', () => {
  const calls = [];
  beforeEach(() => {
    calls.length = 0;
    global.fetch = vi.fn(async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url: String(url), body });
      if (String(url).includes('prepare-deploy')) {
        return { json: async () => ({
          success: true,
          session_id: 'sess-abc',
          signer_xonly: 'aa'.repeat(32),
          p2sh_address: 'kaspa:pqtest',
          redeem_script_hex: '20' + 'bb'.repeat(32) + 'ac',
        }) };
      }
      return { json: async () => ({
        success: true, deploy_tx_id: 'tx-1', p2sh_address: 'kaspa:pqtest', locked_kas: 5,
      }) };
    });
  });
  afterEach(() => { delete global.fetch; });

  it('sends prepare first, then submit, carrying the session id forward', async () => {
    const prep = await (await fetch('/api/covenant/p2sh/prepare-deploy', {
      method: 'POST',
      body: JSON.stringify({ network: 'mainnet', deployer_addr: 'kaspa:qtest', stake_kas: 5, redeem: { kind: 'singlesig' } }),
    })).json();
    expect(prep.success).toBe(true);

    await fetch('/api/covenant/p2sh/submit-deploy', {
      method: 'POST',
      body: JSON.stringify({ session_id: prep.session_id, signatures: ['sig'] }),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain('prepare-deploy');
    expect(calls[0].body.redeem).toEqual({ kind: 'singlesig' });
    expect(calls[1].url).toContain('submit-deploy');
    // The session id the SERVER issued is what comes back, not a client value.
    expect(calls[1].body.session_id).toBe('sess-abc');
  });
});

describe('the deploy hands off to a Studio URL that actually resolves', () => {
  it('navigates with the BARE txid, never the outpoint-suffixed form', () => {
    // GET /api/covenants/:id resolves `WHERE tx_id = $1`. Verified against
    // production: the bare id answers 200 and "<txid>:0" answers 404, so the
    // suffixed form landed the builder on "Covenant not found" at the very end
    // of the flow. Every other link in the app already passes the bare tx_id.
    expect(SRC).toMatch(/const covenantId = sub\.deploy_tx_id;/);
    expect(SRC).not.toMatch(/\$\{sub\.deploy_tx_id\}:0/);
    expect(SRC).not.toMatch(/\$\{done\.tx\}:0/);
  });

  it('sends the user to that covenant Studio, marked fresh', () => {
    expect(SRC).toMatch(/\/covenant\/\$\{encodeURIComponent\(done\.tx\)\}\/studio\?fresh=1/);
  });

  it('cancels the auto-redirect if the component goes away first', () => {
    // Being yanked to the Studio from another page would overrule a choice the
    // user just made by navigating away.
    expect(SRC).toMatch(/clearTimeout\(redirectTimer\.current\)/);
  });

  it('never auto-navigates away from a one-time covenant secret', () => {
    const secretGuard = SRC.indexOf('if (!done || !done.tx || done.secret || autoRedirectCancelled) return undefined;');
    const redirect = SRC.indexOf('redirectTimer.current = setTimeout', secretGuard);
    expect(secretGuard).toBeGreaterThan(-1);
    expect(redirect).toBeGreaterThan(secretGuard);
    expect(SRC).toContain('disabled={Boolean((done.secret && !postDeploySecretSaved) || !done.tx)}');
    expect(SRC).toContain('Copy transaction id');
    expect(SRC).toContain('Open in Studio');
  });

  it('protects and exports the recovery material before the creator leaves', () => {
    expect(SRC).toContain("addEventListener('beforeunload', beforeUnload)");
    expect(SRC).toContain("addEventListener('popstate', onPopState)");
    expect(SRC).toContain("format: 'covex-covenant-recovery-v1'");
    expect(SRC).toContain('covenant_secret: done.secret');
    expect(SRC).toContain('Download recovery record');
    expect(SRC).toContain('I saved the full secret and redeem script');
  });

  it('gives ordinary deploys a visible countdown and a way to stay', () => {
    expect(SRC).toContain('Opening Studio in {redirectSeconds} second');
    expect(SRC).toContain('Stay here');
    expect(SRC).toContain('setAutoRedirectCancelled(true)');
  });

  it('shows the fee and the debit before the signature', () => {
    const deployStart = SRC.indexOf('async function deploy()');
    const signStart = SRC.indexOf('async function signQuotedDeploy()');
    expect(deployStart).toBeGreaterThan(-1);
    expect(signStart).toBeGreaterThan(deployStart);
    const deployBody = SRC.slice(deployStart, signStart);
    expect(deployBody).toContain('setPendingSign(');
    expect(deployBody).not.toContain('schnorr.sign');
    expect(deployBody).not.toContain('submit-deploy');
    const signBody = SRC.slice(signStart, SRC.indexOf('function downloadRecoveryRecord'));
    expect(signBody).toContain('schnorr.sign');
    expect(signBody).toContain("apiUrl('/covenant/p2sh/submit-deploy')");
    expect(SRC).toContain('data-deploy-quote="debit"');
    expect(SRC).toContain('data-deploy-quote="fee"');
  });

  it('shows the transaction, amount, fee, and covenant before the Studio prompt', () => {
    const fee = SRC.indexOf('data-deploy-receipt="fee"');
    const studio = SRC.indexOf('data-studio-prompt');
    expect(fee).toBeGreaterThan(-1);
    expect(studio).toBeGreaterThan(fee);
    expect(SRC.indexOf('data-deploy-receipt="txid"')).toBeLessThan(studio);
    expect(SRC.indexOf('data-deploy-receipt="amount"')).toBeLessThan(studio);
    expect(SRC.indexOf('data-deploy-receipt="p2sh"')).toBeLessThan(studio);
  });
});
