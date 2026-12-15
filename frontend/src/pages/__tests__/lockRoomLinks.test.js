import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Each room does one job. It does not link out to the other lock products.
const SRC = readFileSync(fileURLToPath(new URL('../LockRoom.jsx', import.meta.url)), 'utf8');

describe('lock room sibling links', () => {
  it('does not list the other rooms on this page', () => {
    expect(SRC).not.toContain('const LINKS');
    expect(SRC).not.toContain("['/switch', \"Dead man's switch\"]");
    expect(SRC).toContain('lockMatchesRoom');
    expect(SRC).toContain('That lock is a different kind.');
    expect(SRC).toContain('Open a vault you already locked');
  });

  it('keeps the lock rooms as tools and does not paint them as homepage cards', () => {
    const explorer = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');
    const room = SRC;
    expect(explorer).not.toContain('LOCK_EVENTS');
    expect(explorer).not.toContain('Locks you can fund now');
    expect(room).toContain('bg-[#49eacb]');
    expect(room).toContain('bg-[#0c0e14]');
    expect(room).not.toContain('room.wash');
    expect(room).not.toContain('#f6d98a');
    expect(room).toContain("kind === 'gift' ? 'Recipient address' : 'Receiver address'");
    const page = readFileSync(fileURLToPath(new URL('../CovenantInteractive.jsx', import.meta.url)), 'utf8');
    expect(page).toContain("if (base === 'channel') return '/agree';");
    expect(page).toContain("if (base === 'binary_oracle_select' || base === 'conditional_outcome') return '/predict';");
    expect(page).toContain("if (base === 'timelock' || base === 'relative_timelock' || base === 'rcsv') return 'vault';");
    expect(page).not.toContain("if (base === 'timelock' || base === 'relative_timelock') return '/vault';");
    expect(page).toContain('<LockRoom');
    expect(page).toContain('kind={ownLockKind(covenant.redeem_kind)}');
    expect(page).toContain('pageId={String(id || \'\')');
    expect(page).toContain("!hasCustomSurface && liveProfile?.kind !== 'deadman' && ownLockKind(covenant.redeem_kind)");
  });
});
