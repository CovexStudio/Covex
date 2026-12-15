import { describe, expect, it } from 'vitest';
import { CLAIM_COVENANT_ID, CLAIM_WITNESS, claimEngineBody } from './chessTimeoutCheck.js';

describe('ChessTimeout claim request', () => {
  it('sends the tested witness only for the indexed covenant id', () => {
    const body = claimEngineBody('contract ChessTimeout() {}', CLAIM_COVENANT_ID);
    expect(body.entry).toBe('claim');
    expect(body.covenant_id).toBe(CLAIM_COVENANT_ID);
    expect(body.witness_hex).toBe(CLAIM_WITNESS);
    expect(body.tx_version).toBe(0);
    expect(body.lock_time).toBe(474165565);
    expect(body.outputs).toEqual([{ amount: 900 }, { amount: 100, redeem_hex: '51' }]);
    expect(body.constructor_args[1]).toEqual({ kind: 'int', value: 100, data: 100 });
    expect(JSON.stringify(body)).not.toContain('node_url');
    const other = claimEngineBody('contract ChessTimeout() {}', 'c5'.repeat(32));
    expect(other.witness_hex).toBeUndefined();
    expect(other.covenant_id).toBeUndefined();
  });
});
