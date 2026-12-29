import { recoveryLockFixture } from './recoveryLockFixture.js';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// Recover is the standalone, Covex-independent claim page: it signs every spend LOCALLY in the
// browser and never transmits a private key. WalletContext transitively pulls bare kaspa-wasm
// (unresolvable under vitest's node env), so mock it. We SSR-render (renderToStaticMarkup, the
// project's component-test pattern) and assert the load-bearing safety behaviors:
//   1. The page states the key-no-leak guarantee ("never transmits a private key", signs in-browser).
//   2. ClaimFlow for an OFFLINE-claimable kind (singlesig) enables Sign-and-broadcast / export.
// 3. ClaimFlow for an ORACLE kind (oracle_escrow, offlineClaimable:false) DISABLES the spend
// actions: the winning payout needs the resolver co-signature, so a holder cannot be misled
//      into a non-custodial claim that cannot complete. This is the fail-closed routing.
//   4. The paste-key path on mainnet shows the real-risk warning; the key is used locally only.
//   5. No private key hex is ever rendered into the markup.
//
// The NO-DEAD-END block below pins the second half of that contract: an action this page cannot
// carry out is never offered as an enabled button. Each case here was a real defect - a green
// "Offline-claimable" banner over buttons that threw only AFTER a private key had been pasted.

let walletState;
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => walletState,
}));

const { default: Recover, ClaimFlow } = await import('../Recover.jsx');
const { schnorr } = await import('@noble/curves/secp256k1');

function disconnectedWallet() {
  return { isDevMode: false, devMode: null, address: '' };
}

// A real mainnet address, so the locally computed sighash surfaces (it decodes the destination).
const WALLET_ADDR = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';

// An in-browser (dev) wallet: the lane whose key WalletContext persists to localStorage in clear
// text. The key hex lives only in state and must never reach the markup.
function devWallet() {
  return {
    isDevMode: true,
    devMode: { privateKeyHex: 'b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef' },
    address: WALLET_ADDR,
  };
}

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
const PK_A = hex(schnorr.getPublicKey('11'.repeat(32)));
const PK_B = hex(schnorr.getPublicKey('22'.repeat(32)));
const PK_C = hex(schnorr.getPublicKey('33'.repeat(32)));

// UTXO amounts arrive from the public node as EXACT decimal strings (never through Number()).
const singleScript = '20'+PK_A+'ac';
const singleLock = recoveryLockFixture(singleScript);
const UTXO = { txid: '9'.repeat(64), index: 0, amountSompi: '300000000', scriptHex:singleLock.scriptHex };

const disabledButtons = (html) => (html.match(/<button[^>]*disabled[^>]*>/g) || []);

function renderRecover(wallet = disconnectedWallet()) {
  walletState = wallet;
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/recover']}>
      <Recover />
    </MemoryRouter>,
  );
}

function renderClaimFlow(kit, wallet = disconnectedWallet(), utxos = null) {
  walletState = wallet;
  return renderToStaticMarkup(
    <MemoryRouter>
      <ClaimFlow kit={kit} utxos={utxos} />
    </MemoryRouter>,
  );
}

const SINGLESIG_KIT = {
  redeem_kind: 'singlesig',
  redeem_script_hex: '20aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899ac',
  address: 'kaspatest:qrsinglesig',
  network: 'testnet-10',
  tx_id: 'deadbeefcafebabe1234567890abcdef0000000000000000000000000000abcd:0',
};

const ORACLE_ESCROW_KIT = {
  redeem_kind: 'oracle_escrow',
  redeem_script_hex: '20aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899ac',
  address: 'kaspatest:qroracle',
  network: 'testnet-10',
  tx_id: 'feedface00000000000000000000000000000000000000000000000000001234:0',
};

const MAINNET_SINGLESIG_KIT = { ...SINGLESIG_KIT, network:'mainnet', tx_id:UTXO.txid+':0',
  address:singleLock.address, redeem_script_hex:singleScript };

describe('Recover page - key-no-leak posture', () => {
  it('states the trustless / never-transmits-a-private-key guarantee', () => {
    const html = renderRecover();
    expect(html).toMatch(/never transmits a private key/i);
    expect(html).toMatch(/Kaspa enforces the spending rules/);
    expect(html).toContain('A kit cannot replace a required signature, secret or oracle response');
    expect(html).toContain('Never paste a private key here');
    expect(html).toContain('for="recovery-transaction"');
    expect(html).toContain('for="recovery-kit"');
    expect(html).not.toContain('cx-step-n');
    // Covex holds NO keys of any kind: server-side signing was removed outright and the
    // backend refuses to boot if a signing-key variable is even set. The old "no user
    // keys" qualifier dated from a co-sign key that no longer exists anywhere.
    expect(html).toMatch(/holds no keys of any kind/i);
  });

  it('never renders a raw private key hex string on the landing view', () => {
    const html = renderRecover();
    expect(html).not.toMatch(/\b[0-9a-f]{64}\b/i);
  });
});

describe('ClaimFlow - offline-claimable kind (singlesig) enables local spend', () => {
  it('offers Sign-and-broadcast and Sign-and-export, neither disabled for the oracle reason', () => {
    const html = renderClaimFlow(SINGLESIG_KIT);
    // Both action buttons render.
    expect(html).toMatch(/Sign &amp; broadcast/);
    expect(html).toMatch(/Sign &amp; export/);
    // The branch is offline-claimable, so the buttons are NOT disabled with the resolver title.
    expect(html).not.toContain('This branch needs the resolver co-signature');
  });

  it('the spend is signed locally - no private key leaves the page (no key hex in DOM)', () => {
    const html = renderClaimFlow(SINGLESIG_KIT);
    expect(html).not.toMatch(/\b[0-9a-f]{64}\b/i);
  });
});

describe('ClaimFlow - oracle kind (oracle_escrow) fails closed: spend disabled, resolver required', () => {
  it('disables the spend actions because the payout needs the resolver co-signature', () => {
    const html = renderClaimFlow(ORACLE_ESCROW_KIT);
    // The oracle branch is NOT offline-claimable, so the action buttons carry the resolver-needed
    // title and are disabled (oracleNeeded === true gates both broadcast and export).
    expect(html).toContain('This branch needs the resolver co-signature');
    // The disabled buttons must be present (a disabled <button>).
    const disabled = html.match(/<button[^>]*disabled[^>]*>/g) || [];
    expect(disabled.length).toBeGreaterThan(0);
  });

  it('still never leaks a key while routing the holder to the resolver-dependent path', () => {
    const html = renderClaimFlow(ORACLE_ESCROW_KIT);
    expect(html).not.toMatch(/\b[0-9a-f]{64}\b/i);
  });
});

describe('ClaimFlow does not take a pasted private key', () => {
  it('points a visitor with no loaded key at the cold-recovery tool', () => {
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT);
    expect(html).toMatch(/does not take a private key/i);
    expect(html).toMatch(/cold-recovery tool/i);
    expect(html).not.toMatch(/Paste key/);
    expect(html).not.toMatch(/64 hex characters/);
  });
});

describe('ClaimFlow - a key already loaded in this browser is not printed', () => {
  it('says the loaded key is never transmitted and still offers the cold-recovery tool', () => {
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT, devWallet(), [UTXO]);
    expect(html).toMatch(/never transmitted/i);
    expect(html).toMatch(/cold-recovery tool/i);
    expect(html).not.toMatch(/key never leaves this device/i);
  });

  it('still never renders the connected wallet key hex', () => {
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT, devWallet(), [UTXO]);
    expect(html).not.toContain(devWallet().devMode.privateKeyHex);
  });
});

describe('ClaimFlow - no dead ends: an action that cannot complete is never enabled', () => {
  // 1. CHANNEL COOPERATIVE CLOSE. The redeemer requires player2's signature unconditionally, so a
  //    single-key close could never succeed. The close now COLLECTS the second signature, and is
  //    blocked (with the reason) until it verifies against a committed player key.
  const channelLock = recoveryLockFixture(`20${PK_A}ad20${PK_B}ac`);
  const CHANNEL_KIT = {
    tx_id:UTXO.txid,
    redeem_kind: 'channel',
    // [player1 OpCheckSigVerify, player2 OpCheckSig] - the two committed participant keys.
    redeem_script_hex: `20${PK_A}ad20${PK_B}ac`,
    address:channelLock.address,
    network: 'mainnet',
  };

  it('offers the second-signature surface and blocks the close until that signature is supplied', () => {
    const html = renderClaimFlow(CHANNEL_KIT, devWallet(), [{...UTXO,scriptHex:channelLock.scriptHex}]);
    expect(html).toMatch(/Both parties sign this close/i);
    // The exact message the other party must sign is shown, so nobody signs blind.
    expect(html).toMatch(/the exact message both parties sign/i);
    expect(html).toMatch(/BOTH party signatures/);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  // 2. zk_game_settle is advertised offlineClaimable in the redeemer matrix but has no signer-index
  //    entry, so binding the key threw "unsupported kind". It must not wear the green banner.
  it('refuses zk_game_settle with a reason instead of a green Offline-claimable banner', () => {
    const html = renderClaimFlow({ ...MAINNET_SINGLESIG_KIT, redeem_kind: 'zk_game_settle' }, devWallet(), [UTXO]);
    expect(html).toMatch(/Not claimable from this page/i);
    expect(html).not.toContain('Offline-claimable - no Covex needed');
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  // 3. An UNKNOWN kind used to fall back to 'p2sh', which has no claim-matrix entry, so the buttons
  //    enabled and then threw. It is now named as unknown and refused.
  it('refuses a kind it does not recognize rather than falling back to a default', () => {
    const html = renderClaimFlow({ ...MAINNET_SINGLESIG_KIT, redeem_kind: 'not_a_real_kind' }, devWallet(), [UTXO]);
    expect(html).toMatch(/does not know how to satisfy/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  // 4. An EMPTY preimage encodes as OpFalse and is TRUTHY as a zero-length Uint8Array, so it slipped
  //    past the redeemer's own guard and built a doomed, already-signed transaction.
  it('blocks a hashlock claim whose preimage is empty', () => {
    const html = renderClaimFlow({ ...MAINNET_SINGLESIG_KIT, redeem_kind: 'hashlock' }, devWallet(), [UTXO]);
    expect(html).toMatch(/An empty value is not a secret/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  // 5. A CLTV/CSV branch whose operand is blank used to throw out of buildUnsignedSpend, after the
  //    key had been resolved. The operand belongs to the branch, so the branch states it up front.
  it('blocks a timelock claim until its CLTV operand is entered', () => {
    const html = renderClaimFlow({ ...MAINNET_SINGLESIG_KIT, redeem_kind: 'timelock' }, devWallet(), [UTXO]);
    expect(html).toMatch(/gated by an absolute locktime/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  // 6. No coin and no destination are pre-flight reasons too, not post-key-paste exceptions.
  it('names the missing spendable coin before a key is ever asked for', () => {
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT, devWallet(), []);
    expect(html).toMatch(/No spendable coin was found at this address/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  it('names the missing destination address', () => {
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT, disconnectedWallet(), [UTXO]);
    expect(html).toMatch(/Enter the destination address/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });

  // 7. A quorum that cannot be reached even counting the local seat is a dead end too. The count
  //    is conservative (your own key contributes at most one member seat), so it never over-blocks.
  it('blocks a multisig whose quorum cannot be met even counting the local seat', () => {
    const script = `52${['20' + PK_A, '20' + PK_B, '20' + PK_C].join('')}53ae`;
    const lock = recoveryLockFixture(script);
    const kit = {
      tx_id:UTXO.txid,
      redeem_kind: 'multisig:3',
      redeem_script_hex: script,
      address:lock.address,
      network: 'mainnet',
    };
    const html = renderClaimFlow(kit, devWallet(), [{...UTXO,scriptHex:lock.scriptHex}]);
    expect(html).toMatch(/2-of-3 multisig and 0 member signature\(s\) are pasted/);
    expect(html).toMatch(/Even counting your own seat/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });
});

describe('ClaimFlow - one claim spends ONE coin, and says so', () => {
  it('states that a multi-coin address needs one claim per coin', () => {
    const two = [UTXO, { ...UTXO, txid: '8'.repeat(64), index: 1, amountSompi: '150000000' }];
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT, devWallet(), two);
    expect(html).toMatch(/spends exactly ONE of them/i);
    expect(html).toMatch(/This transaction spends/i);
  });

  it('refuses to sign for a coin amount it cannot read exactly (no rounded money path)', () => {
    // kaspaPublicApi hands back null when the node returned an amount it will not round.
    const html = renderClaimFlow(MAINNET_SINGLESIG_KIT, devWallet(), [{ ...UTXO, amountSompi: null }]);
    expect(html).toMatch(/cannot use as an exact positive sompi value/i);
    expect(disabledButtons(html).length).toBeGreaterThan(0);
  });
});
