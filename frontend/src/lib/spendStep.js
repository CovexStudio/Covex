// Words for a non-custodial spend. The covenant page and the claim page share
// this so a hashlock asks for the secret and a timelock names the DAA wait.

const SUFFIX_LOCKS = new Set(['timelock', 'rcsv', 'relative_timelock', 'htlc', 'channel', 'deadman']);

function commas(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function kindBase(kind) {
  return String(kind || '').split(':')[0].toLowerCase();
}

export function lockCount(kind, lockDaa) {
  const direct = Number(lockDaa);
  if (Number.isSafeInteger(direct) && direct > 0) return direct;
  const [base, rest] = String(kind || '').split(':');
  const parsed = Number(rest);
  if (SUFFIX_LOCKS.has(base) && Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  return null;
}

function blocksLeft(lock, tipDaa) {
  const tip = Number(tipDaa);
  if (lock == null || !Number.isSafeInteger(tip) || tip <= 0) return null;
  return lock - tip;
}

function shortTx(tx) {
  const clean = String(tx || '').trim();
  return clean ? `${clean.slice(0, 12)}...` : '';
}

function shortAddress(address) {
  const clean = String(address || '').trim();
  if (!clean) return '';
  if (clean.length <= 22) return clean;
  return `${clean.slice(0, 14)}...${clean.slice(-6)}`;
}

/**
 * @param {{ kind?: string, redeem_kind?: string, lock_daa?: number, timelock_daa?: number, tip_daa?: number, tx?: string, branch?: string, surface?: string, wallet?: string, address?: string }} input
 */
export function spendStep(input = {}) {
  const kind = input.redeem_kind || input.kind || '';
  const base = kindBase(kind) || 'singlesig';
  const lock = lockCount(kind, input.lock_daa ?? input.timelock_daa);
  const left = blocksLeft(lock, input.tip_daa);
  const txBit = shortTx(input.tx);
  const branch = String(input.branch || '').toLowerCase();
  const needsPreimage = base === 'hashlock'
    || (base === 'htlc' && branch !== 'refund')
    || (base === 'binary_oracle_select' && branch !== 'refund');
  const onClaim = input.surface === 'claim';
  const wallet = onClaim && (input.wallet === 'ready' || input.wallet === 'unable') ? input.wallet : 'missing';
  const walletName = wallet === 'ready' ? shortAddress(input.address) : '';
  const connect = wallet === 'ready'
    ? `The connected wallet${walletName ? ` ${walletName}` : ''} signs this in this browser.`
    : wallet === 'unable'
      ? 'This wallet cannot sign the spend here. Use Recover.'
      : (onClaim
        ? 'Connect Covex Wallet from the header. It signs in this browser.'
        : 'Connect Covex Wallet on the next page.');
  const press = wallet === 'ready'
    ? 'The connected wallet is ready. Press the button.'
    : wallet === 'unable'
      ? 'This wallet cannot sign the spend. Use Recover.'
      : 'Connect Covex Wallet, then press the button.';

  if (base === 'hashlock') {
    return {
      needsPreimage: true,
      button: 'Spend with the preimage',
      detail: onClaim
        ? `The script pays when you reveal the secret whose hash it commits to, and your wallet signs. Covex does not store that secret. Enter it in the preimage field. ${connect} A blank destination pays the connected address.`
        : 'The script pays when you reveal the secret whose hash it commits to, and your wallet signs. Covex does not store that secret. Enter it here. Claim keeps it for the spend. A blank destination pays the connected address.',
      ready: wallet === 'missing'
        ? 'Enter the preimage, connect a wallet, then press the button. The node checks the secret against the script.'
        : `Enter the preimage. ${press} The node checks the secret against the script.`,
      missingPreimage: 'Enter the preimage. A hashlock spend is refused without the secret the script commits to.',
    };
  }

  if (base === 'timelock') {
    let when = 'The node rejects this spend until the absolute time lock in the script has passed. Signing early fails and the funds stay locked.';
    if (lock != null && left != null && left <= 0) {
      when = `DAA ${commas(lock)} has passed, so the spend can be signed now.`;
    } else if (lock != null && left != null) {
      when = `The node rejects this spend until DAA ${commas(lock)}. About ${commas(left)} blocks remain. Signing early fails and the funds stay locked.`;
    } else if (lock != null) {
      when = `The node rejects this spend until DAA ${commas(lock)}. Signing before that score fails and the funds stay locked.`;
    }
    return {
      needsPreimage: false,
      button: 'Spend after the time lock',
      detail: `${when} ${connect} A blank destination pays the connected address.`,
      ready: lock != null
        ? `Ready to spend timelock ${txBit}. The lock is DAA ${commas(lock)}. ${press}`.replace('timelock .', 'timelock.')
        : `Ready to spend timelock ${txBit}. ${press} The node still enforces the time lock.`.replace('timelock .', 'timelock.'),
      missingPreimage: '',
    };
  }

  if (base === 'rcsv' || base === 'relative_timelock') {
    const age = lock != null
      ? `The node rejects this spend until the locked output has aged ${commas(lock)} blocks.`
      : 'The node rejects this spend until the relative time lock in the script has matured.';
    return {
      needsPreimage: false,
      button: 'Spend after the output ages',
      detail: `${age} ${connect} A blank destination pays the connected address.`,
      ready: lock != null
        ? `Ready to spend after ${commas(lock)} blocks of age${txBit ? ` on ${txBit}` : ''}. ${press}`
        : `Ready to spend this relative time lock${txBit ? ` ${txBit}` : ''}. ${press}`,
      missingPreimage: '',
    };
  }

  if (base === 'htlc') {
    return {
      needsPreimage,
      button: 'Spend this swap',
      detail: onClaim
        ? `Claim by entering the secret preimage, or choose the refund branch after the time lock. ${connect} A blank destination pays the connected address.`
        : 'Claim by entering the secret preimage, or choose the refund branch after the time lock. Your wallet signs the path you pick. A blank destination pays the connected address.',
      ready: needsPreimage
        ? `Enter the preimage for the claim. ${press}`
        : `The refund branch is selected. ${press} The node still enforces the time lock.`,
      missingPreimage: 'Enter the preimage, or choose the refund branch. The claim path needs the secret the script commits to.',
    };
  }

  if (base === 'multisig') {
    return {
      needsPreimage: false,
      button: 'Spend with the co-signers',
      detail: onClaim
        ? `${connect} The other members add their signatures in the co-signer field on this page. This page does not take their private keys.`
        : 'Your wallet signs its own seat. The other members add their signatures on the next page. This page does not take their private keys.',
      ready: `Ready to spend multisig ${txBit}. ${press}`.replace('multisig .', 'multisig.'),
      missingPreimage: '',
    };
  }

  if (base === 'channel') {
    return {
      needsPreimage: false,
      button: 'Spend this channel',
      detail: onClaim
        ? `A co-signed close, or the refund after the time lock. ${connect} A blank destination pays the connected address.`
        : 'A co-signed close, or the refund after the time lock. Your wallet signs its own seat. A blank destination pays the connected address.',
      ready: `Ready to spend this channel${txBit ? ` ${txBit}` : ''}. ${press}`,
      missingPreimage: '',
    };
  }

  if (base === 'deadman') {
    const heir = branch === 'heir' || branch === 'refund';
    const who = heir
      ? 'The heir signature spends this after the time lock in the script.'
      : 'The owner signature spends this.';
    return {
      needsPreimage: false,
      button: 'Spend with your wallet',
      detail: `${who} ${connect} A blank destination pays the connected address.`,
      ready: `Ready to spend deadman ${txBit}. ${press}`.replace('deadman .', 'deadman.'),
      missingPreimage: '',
    };
  }

  if (base === 'binary_oracle_select') {
    const yes = branch === 'reveal_a' || branch === 'reveala' || (branch === '' && onClaim);
    const no = branch === 'reveal_b' || branch === 'revealb';
    const who = yes
      ? 'The YES key spends this when the YES secret is revealed.'
      : no
        ? 'The NO key spends this when the NO secret is revealed.'
        : branch === 'refund'
          ? 'The refund key spends this after the delay in the script.'
          : 'Choose YES, NO, or the refund. YES and NO need the revealed secret. The refund waits for the delay in the script.';
    return {
      needsPreimage: branch !== 'refund',
      button: 'Spend this outcome',
      detail: `${who} ${connect} A blank destination pays the connected address.`,
      ready: branch === 'refund'
        ? `The refund path is selected. ${press} The node still enforces the delay.`
        : `Enter the revealed secret. ${press}`,
      missingPreimage: 'Enter the revealed secret, or choose the refund path.',
    };
  }

  if (base === 'parimutuel_bid') {
    return {
      needsPreimage: false,
      button: 'Return this ticket',
      detail: `This page returns the ticket after it ages. It does not settle a roster. ${connect} A blank destination pays the connected address.`,
      ready: `Ready to refund this ticket${txBit ? ` ${txBit}` : ''}. ${press} The node still enforces the delay.`,
      missingPreimage: '',
    };
  }

  if (base === 'timedecay') {
    const parts = String(kind).split(':');
    const members = Number(parts[1]);
    const reqNow = Number(parts[2]);
    const reqAfter = Number(parts[3]);
    const lock = Number(parts[4]);
    const counted = [members, reqNow, reqAfter, lock].every((value) => Number.isSafeInteger(value) && value > 0);
    const after = branch === 'after';
    const nowLine = counted
      ? `${reqNow} of ${members} named keys can spend at any time.`
      : '2 of 2 named keys can spend at any time.';
    const afterLine = counted
      ? `After DAA score ${commas(lock)}, ${reqAfter} of ${members} named keys can spend.`
      : 'After the lock DAA, 1 of 2 named keys can spend.';
    return {
      needsPreimage: false,
      button: after ? 'Spend the after-lock rung' : 'Spend the anytime quorum',
      detail: `${after ? afterLine : nowLine} ${connect} A blank destination pays the connected address.`,
      ready: after
        ? `Ready to spend the after-lock rung${txBit ? ` ${txBit}` : ''}. ${press}`
        : `Ready to spend the anytime quorum${txBit ? ` ${txBit}` : ''}. ${press}`,
      missingPreimage: '',
    };
  }

  if (base === 'singlesig') {
    return {
      needsPreimage: false,
      button: 'Spend with your wallet',
      detail: `One signature from the key that can spend this output opens it. ${connect} A blank destination pays the connected address.`,
      ready: `Ready to spend singlesig ${txBit}. ${press}`.replace('singlesig .', 'singlesig.'),
      missingPreimage: '',
    };
  }

  return {
    needsPreimage: false,
    button: 'Spend with your wallet',
    detail: onClaim
      ? `${connect} A blank destination pays the connected address.`
      : 'Connect Covex Wallet on the next page. Leave the destination blank to pay the connected address.',
    ready: `Ready to spend ${base} ${txBit}. ${press}`.replace(`${base} .`, `${base}.`),
    missingPreimage: '',
  };
}
