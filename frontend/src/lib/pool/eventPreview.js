// A local settlement script so the event page can open when the registry is empty.
// The hashes have no published preimage. This module does not fund or broadcast.

import { compilePublicPool } from './spend.js';

export const EVENT_PREVIEW_POOL = {
  frozen: true,
  hashes: ['11'.repeat(32), '22'.repeat(32)],
  deadline_daa: 474000000,
  fee_bps: 200,
  cushion_bps: 5000,
  operator_bps: 2500,
  treasury_bps: 2500,
  legs: {
    fee: 'kaspa:qzyef0s8lsjhlhlvv2neqrgrytkhv2veydlg4mzqxfxj9e4gns60jfv49ggjj',
    operator: 'kaspa:qqtwwvnyxfaxxyzaj9vdv4zhqtpelfnwycryjn0aya2uayd8s2x6wtgyhr0zm',
    treasury: 'kaspa:qzey2kxl46ryak8zeee3vv7avygpyzhg6lkav2uheptrucvm7kfqy2wn5vgf8',
  },
  positions: [
    { owner: 'kaspa:qprf5ss423ztpf4hyze8kdx0gg29lm5zfndl9y0mpum9ygpt8lc7k4mxck4w7', side: 0, stake: '1', extra: '0' },
    { owner: 'kaspa:qpa7884chxqy5wj2542wjr75uqwvkhnh4prjzlcv26x333q549xjwzme0lvt6', side: 1, stake: '1', extra: '0' },
  ],
};

export function previewEventRedeem() {
  return compilePublicPool(EVENT_PREVIEW_POOL).redeem;
}
