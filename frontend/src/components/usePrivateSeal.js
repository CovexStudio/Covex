import { useState } from 'react';
import { randomPreimageHex } from '../lib/studio/makers.js';
import { commitmentHex } from '../lib/deployLocks.js';

export function usePrivateSeal(active, identity) {
  const scope = active ? JSON.stringify(identity) : '';
  const [backup,setBackup] = useState({ scope });
  // An old receiver, page, account, network or payment cannot approve another lock.
  if (backup.scope !== scope) setBackup({ scope });
  const { secret, verified } = backup;
  return {
    active,
    secret,
    ready: !active || Boolean(secret && verified && scope === backup.scope),
    generate() {
      if (!active || secret) return;
      const next = randomPreimageHex();
      setBackup({ scope, secret:next, hash:commitmentHex(next) });
    },
    hash: backup.hash,
    confirm(value) {
      if (!secret || value !== secret) throw new Error('This copy belongs to a different payment.');
      setBackup(current => current === backup ? { ...current, verified:true } : current);
    },
    read() {
      if (!active) return '';
      if (!secret || !verified || scope !== backup.scope) throw new Error('Save and verify a private copy before funding.');
      return secret;
    },
    clear() {
      if (active) setBackup(current => current === backup ? { scope } : current);
    },
  };
}
