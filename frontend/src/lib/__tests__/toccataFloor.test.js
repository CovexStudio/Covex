import { describe, it, expect } from 'vitest';
import { TOCCATA_MAINNET_ACTIVATION_DAA, isPostToccataCovenant } from '../explorerQuery.js';

// Covenant opcodes are consensus-invalid on mainnet before Toccata, so a script
// output older than the fork cannot be a covenant. The crawler already refuses
// pre-fork blocks; the archival import did not, and pulled in third-party rows
// dating to 2023 with no DAA score at all. Those are pay-to-script-hash locks.
describe('the Toccata floor', () => {
  it('uses the same activation DAA the backend crawler floors at', () => {
    expect(TOCCATA_MAINNET_ACTIVATION_DAA).toBe(474_165_565);
  });

  it('admits a covenant observed at or after the fork', () => {
    expect(isPostToccataCovenant({ block_daa_score: 474_165_565 })).toBe(true);
    expect(isPostToccataCovenant({ block_daa_score: 511_896_661 })).toBe(true);
  });

  it('rejects a pre-fork script output, however covenant-shaped its bytes are', () => {
    expect(isPostToccataCovenant({ block_daa_score: 474_165_564 })).toBe(false);
    expect(isPostToccataCovenant({ block_daa_score: 1 })).toBe(false);
  });

  it('rejects an archival import that never proved when it was created', () => {
    // The 2023 rows: source=import, block_daa_score 0.
    expect(isPostToccataCovenant({ block_daa_score: 0, source: 'import' })).toBe(false);
    expect(isPostToccataCovenant({ source: 'import' })).toBe(false);
    expect(isPostToccataCovenant({})).toBe(false);
    expect(isPostToccataCovenant(null)).toBe(false);
  });

  it('never floors a testnet, where the fork history does not apply', () => {
    expect(isPostToccataCovenant({ network: 'testnet-12', block_daa_score: 5 })).toBe(true);
  });
});
