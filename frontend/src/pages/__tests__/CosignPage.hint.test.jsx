import { describe, it, expect, vi } from 'vitest';
import { encodeCvx1 } from '../../lib/platform/codec.js';
import { reportCosignHint } from '../../lib/platform/cosignHint.js';

const PID = '79efa5a4d156d53aaa3c38237bc3c9a0b09ee52e9034a333eadf0f00340086a1';
const TXID = '3010884fc64a96283249880ebf249c94f1f50b100fb8557d03f31efb0baac10a';
const CVX1_HEX = encodeCvx1([{ output: 0, contract: 0, stateHex: '080000000000000000' }]);

describe('CosignPage reportCosignHint', () => {
  it('calls postHintSoon after a real broadcast with project_id and CVX1 payload', () => {
    const postHint = vi.fn().mockResolvedValue({ ok: true });
    const r = { u: { meta: { project_id: PID } } };
    const body = { transaction: { payload: CVX1_HEX } };
    const sent = reportCosignHint(r, body, { txid: TXID }, { checkOnly: false, postHint });
    expect(sent).toBe(true);
    expect(postHint).toHaveBeenCalledTimes(1);
    expect(postHint).toHaveBeenCalledWith({
      project_id: PID,
      txid: TXID,
      payload_hex: CVX1_HEX,
    });
  });

  it('does NOT call postHintSoon on checkOnly', () => {
    const postHint = vi.fn().mockResolvedValue({ ok: true });
    const r = { u: { meta: { project_id: PID } } };
    const body = { transaction: { payload: CVX1_HEX } };
    const sent = reportCosignHint(r, body, { txid: TXID }, { checkOnly: true, postHint });
    expect(sent).toBe(false);
    expect(postHint).not.toHaveBeenCalled();
  });

  it('does NOT call postHintSoon when payload is not CVX1 or project_id/txid is missing', () => {
    const postHint = vi.fn().mockResolvedValue({ ok: true });
    const r = { u: { meta: { project_id: PID } } };
    expect(reportCosignHint(r, { transaction: { payload: '' } }, { txid: TXID }, { checkOnly: false, postHint })).toBe(false);
    expect(reportCosignHint(r, { transaction: { payload: 'deadbeef' } }, { txid: TXID }, { checkOnly: false, postHint })).toBe(false);
    expect(reportCosignHint({ u: { meta: {} } }, { transaction: { payload: CVX1_HEX } }, { txid: TXID }, { checkOnly: false, postHint })).toBe(false);
    expect(reportCosignHint(r, { transaction: { payload: CVX1_HEX } }, {}, { checkOnly: false, postHint })).toBe(false);
    expect(postHint).not.toHaveBeenCalled();
  });

  it('swallows background rejection from postHintSoon without throwing', async () => {
    const postHint = vi.fn().mockRejectedValue(new Error('network down'));
    const r = { u: { meta: { project_id: PID } } };
    const body = { transaction: { payload: CVX1_HEX } };
    expect(reportCosignHint(r, body, { txid: TXID }, { checkOnly: false, postHint })).toBe(true);
    await new Promise((res) => setTimeout(res, 10));
    expect(postHint).toHaveBeenCalledTimes(1);
  });
});
