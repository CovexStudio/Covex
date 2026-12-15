import { describe, it, expect } from 'vitest';
import { withSignerXonly, readSubmitResponse } from '../p2shSubmit.js';

const X = 'AB'.repeat(32);
describe('submit-signed helpers (owner t273u, lock coin spend 422)', () => {
  it('names the signer on the wallet signature shape {index, signature_hex}', () => {
    const out = withSignerXonly([{ index: 0, signature_hex: '11'.repeat(64) }], `0x${X}`);
    expect(out).toEqual([{ index: 0, signature_hex: '11'.repeat(64), signer_xonly: 'ab'.repeat(32) }]);
  });
  it('keeps a signer that is already named', () => {
    const out = withSignerXonly([{ signer_xonly: 'cd'.repeat(32), signature_hex: '22'.repeat(64) }], X);
    expect(out[0].signer_xonly).toBe('cd'.repeat(32));
  });
  it('turns a plain text server refusal into a readable message', async () => {
    const res = new Response("Failed to deserialize the JSON body into the target type: signatures[0]: missing field `signer_xonly`", { status: 422 });
    const body = await readSubmitResponse(res);
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/could not be submitted/);
    expect(body.error).toMatch(/422/);
    expect(body.error).not.toMatch(/Unexpected token|deserialize|signer_xonly/);
  });
  it('passes a JSON answer through', async () => {
    const res = new Response(JSON.stringify({ success: false, error: 'fee too low' }), { status: 400 });
    expect(await readSubmitResponse(res)).toEqual({ success: false, error: 'fee too low' });
  });
});
