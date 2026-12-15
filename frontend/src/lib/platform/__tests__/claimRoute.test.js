import { describe, expect, it } from 'vitest';
import { projectForClaim } from '../../../sites/ClaimRoute.jsx';

const reply = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });
describe('the old claimed site address', () => {
  it('opens the project only when the backend names one', async () => {
    expect(await projectForClaim('ab'.repeat(32), reply(200, { ok: true, project: 'cd'.repeat(32) }))).toBe('cd'.repeat(32));
    expect(await projectForClaim('ab'.repeat(32), reply(200, { ok: true, project: null }))).toBe('');
    expect(await projectForClaim('ab'.repeat(32), reply(500, {}))).toBe('');
    expect(await projectForClaim('ab'.repeat(32), async () => { throw new Error('down'); })).toBe('');
    expect(await projectForClaim('not-a-hash', reply(200, { project: 'cd'.repeat(32) }))).toBe('');
  });
});
