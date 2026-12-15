// Writes signed chat transactions made with throwaway keys to $CHAT_FIXTURE_OUT for the backend's
// script engine replay (chat stream end to end). Nothing is broadcast. Without the variable it only
// checks that the cases build.
import { it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { signPersonalMessage } from '../../../wallet/core/signMessage.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { bytesToHex } from '../codec.js';
import { bindingText } from '../chat/format.js';
import { newChatKey } from '../chat/crypto.js';
import { makeBind, makeSealed, makeOpen } from '../chat/messages.js';
import { messageTx, sweepTx, chatFee } from '../chat/tx.js';

const EVENT = 'a3fe09c34d761a596471ee4069617bba5714d31f463b51b28497c1eec141ba7d';
const ROOM = '9272fd40975f99d4ae8e2e1754b6f9e3829c6c5977ee8906a9b07b90f5e2ae07';

it('builds the end to end cases', async () => {
  const wp = schnorr.utils.randomPrivateKey();
  const wx = bytesToHex(schnorr.getPublicKey(wp));
  const ca = newChatKey(); const cb = newChatKey();
  const sig = signPersonalMessage(bindingText({ event: EVENT, room: ROOM, seat: 'white', chat: ca.xonly }), wp);
  const bind = makeBind({ event: EVENT, room: ROOM, seat: 'white', chatPriv: ca.priv, player: wx, playerSig: sig });
  // The player's one time funding: wallet coin of 3 KAS -> 0.2 KAS to the chat key + change, bind payload.
  const fee = chatFee(1, [34, 34], bind.length / 2).fee;
  const fundTx = { version: 1, inputs: [{ transactionId: '11'.repeat(32), index: 0, sequence: '0', sigOpCount: 0, computeBudget: 11, signatureScript: '', utxo: { address: null, amount: '300000000', scriptPublicKey: `000020${wx}ac`, blockDaaScore: '1', isCoinbase: false, covenantId: null } }],
    outputs: [{ value: '20000000', scriptPublicKey: `000020${ca.xonly}ac` }, { value: String(280000000n - fee), scriptPublicKey: `000020${wx}ac` }], subnetworkId: '00'.repeat(20), lockTime: '0', gas: '0', payload: bind };
  const fs = signPsktWithKey({ txJsonString: JSON.stringify(fundTx), options: { signInputs: [{ index: 0, sighashType: 1 }] }, privateKey: wp });
  const fundBody = { network: 'mainnet', check_only: true, transaction: { version: 1, inputs: [{ previousOutpoint: { transactionId: '11'.repeat(32), index: 0 }, signatureScript: `41${fs.signatures[0].signatureHex}01`, sequence: 0, sigOpCount: 0, computeBudget: 11 }], outputs: fundTx.outputs.map((o) => ({ amount: o.value, scriptPublicKey: { version: 0, scriptPublicKey: o.scriptPublicKey.slice(4) } })), lockTime: 0, subnetworkId: '00'.repeat(20), payload: bind } };
  const coin = [{ txid: '22'.repeat(32), index: 0, amount: '20000000', daa: '1' }];
  const sealed = await makeSealed({ event: EVENT, room: ROOM, chatPriv: ca.priv, to: cb.xonly, text: 'Good luck, have fun.' });
  const big = await makeSealed({ event: EVENT, room: ROOM, chatPriv: ca.priv, to: cb.xonly, text: 'x'.repeat(500) });
  const open = makeOpen({ event: EVENT, room: ROOM, chatPriv: ca.priv, text: 'Table note' });
  const m1 = messageTx({ coins: coin, chatPriv: ca.priv, payloadHex: sealed });
  const m2 = messageTx({ coins: coin, chatPriv: ca.priv, payloadHex: big });
  const m3 = messageTx({ coins: coin, chatPriv: ca.priv, payloadHex: open });
  const sw = sweepTx({ coins: [{ txid: '33'.repeat(32), index: 0, amount: '15000000' }], chatPriv: ca.priv, toXonly: wx });
  const tampered = JSON.parse(JSON.stringify(m1.body));
  tampered.transaction.payload = tampered.transaction.payload.slice(0, 40) + (tampered.transaction.payload[40] === '0' ? '1' : '0') + tampered.transaction.payload.slice(41);
  const chatSpk = `20${ca.xonly}ac`;
  const ck = (b) => ({ ...b, check_only: true });
  const cases = [
    { label: 'bind funding from wallet', expect: true, body: fundBody, coins: [[300000000, `20${wx}ac`]] },
    { label: 'sealed short', expect: true, body: ck(m1.body), coins: [[20000000, chatSpk]], js_fee: String(m1.fee), js_floor: String(m1.floor), js_mass: String(m1.mass) },
    { label: 'sealed 500 bytes', expect: true, body: ck(m2.body), coins: [[20000000, chatSpk]], js_fee: String(m2.fee), js_floor: String(m2.floor), js_mass: String(m2.mass) },
    { label: 'open', expect: true, body: ck(m3.body), coins: [[20000000, chatSpk]], js_fee: String(m3.fee), js_floor: String(m3.floor), js_mass: String(m3.mass) },
    { label: 'sweep to wallet', expect: true, body: ck(sw.body), coins: [[15000000, chatSpk]] },
    { label: 'payload changed after signing', expect: false, body: ck(tampered), coins: [[20000000, chatSpk]] },
    { label: 'chat key spending a wallet coin', expect: false, body: ck(messageTx({ coins: [{ txid: '44'.repeat(32), index: 0, amount: '20000000' }], chatPriv: ca.priv, payloadHex: open }).body), coins: [[20000000, `20${wx}ac`]] },
  ];
  expect(cases).toHaveLength(7);
  if (process.env.CHAT_FIXTURE_OUT) writeFileSync(process.env.CHAT_FIXTURE_OUT, JSON.stringify(cases, null, 1));
});
