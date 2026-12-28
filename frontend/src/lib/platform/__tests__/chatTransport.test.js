import { expect, it, vi } from 'vitest';
import { chatApi } from '../chat/net.js';
import { broadcastTransaction } from '../../../wallet/core/broadcast.js';
import { submitCovenantSpend } from '../../submitCovenantSpend.js';

vi.mock('../../../wallet/core/broadcast.js',()=>({broadcastTransaction:vi.fn()}));
vi.mock('../../submitCovenantSpend.js',()=>({submitCovenantSpend:vi.fn()}));

it.each(['send','relay'])('forwards cancellation to queued chat %s',async method=>{
  const session=new AbortController();
  const request=vi.fn(()=>{ throw Error('No external requests in this test'); });
  const api=chatApi('ab'.repeat(32),{fetchImpl:request});
  const transport=method==='send'?broadcastTransaction:submitCovenantSpend;
  transport.mockImplementationOnce(async(_,opts)=>{
    expect(opts.accountAddress).toBe('synthetic');
    expect(opts.signal).toBe(session.signal);
    await Promise.resolve();
    opts.signal.throwIfAborted();
    throw Error('Unexpected dispatch');
  });
  const response=api[method]({network:'mainnet',transaction:{}},{accountAddress:'synthetic',signal:session.signal});
  session.abort();
  await expect(response).rejects.toMatchObject({name:'AbortError'});
  expect(request).not.toHaveBeenCalled();
});
