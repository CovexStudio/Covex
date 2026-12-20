import { useDialog } from '../lib/useDialog.js';
// ChatSheet.jsx (chat stream, t303u). The Covex page's own sheets for on-chain chat
// (turn chat on, top up, sweep) and the chat keys card in Details. Drawn by Covex outside the
// event's frame, the same on every event.
import { useCallback, useEffect, useMemo, useState } from 'react';
import SheetClose from './SheetClose.jsx';
import { ChainId } from '../components/ChainId.jsx';
import { kas } from '../lib/platform/txSign.js';
import { chatIdbStore } from '../lib/platform/chat/keys.js';
import { chatApi, chatAddress } from '../lib/platform/chat/net.js';
import { sweepTx } from '../lib/platform/chat/tx.js';
import { saveKey } from '../lib/platform/chat/keys.js';

const TITLE = { setup: 'Turn on chat for this event', topup: 'Top up your chat key', sweep: 'Move your chat key KAS back' };

export function ChatSheet({ ask, onAnswer }) {
  const dialog = useDialog({ open: true, onClose: () => onAnswer(false) });
  const { kind, info, project } = ask;
  const per = info.cost ? BigInt(info.cost.per_message_sompi) : 0n;
  return (
    <div ref={dialog} className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-chat-title">
      <div className="ps-sheet">
        <SheetClose onClose={() => onAnswer(false)} label="Close and decline" />
        <h2 id="ps-chat-title" className="ps-sheet-title">{TITLE[kind] || 'Chat'}</h2>
        {kind === 'setup' ? (
          <>
            <p className="ps-fine">{project} offers chat on Kaspa. Covex makes a chat key in this browser for this event and seat ({info.seat}). Covex Wallet then asks you twice: first to sign a short note that links the chat key to your wallet, so the other player can check it is you, then to send {kas(info.fund_sompi)} to the chat key.</p>
            <p className="ps-fine">Each message is a small transaction from the chat key, about {kas(per)} in network fees, so no wallet window opens while you chat. Messages to the other player are encrypted so only the two of you can read them. The chat key cannot spend your wallet or the event covenant. You can move what is left back to your wallet at any time under Details.</p>
          </>
        ) : null}
        {kind === 'topup' ? <p className="ps-fine">Covex Wallet asks you to send {kas(info.fund_sompi)} from your wallet to your chat key for this event. Each message costs about {kas(per)}.</p> : null}
        {kind === 'sweep' ? <p className="ps-fine">The chat key sends {kas(info.balance_sompi)}, less a network fee, to your wallet {info.to}. Chat from this device stops until you top it up again.</p> : null}
        <div className="ps-sheet-actions">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>Decline</button>
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>{kind === 'sweep' ? 'Move it back' : 'Continue to Covex Wallet'}</button>
        </div>
      </div>
    </div>
  );
}

/** Details card: what chat on this event is, and the chat keys this device keeps for it. */
export function ChatKeys({ projectId }) {
  const store = useMemo(() => chatIdbStore(), []);
  const api = useMemo(() => chatApi(projectId), [projectId]);
  const [rows, setRows] = useState([]);
  const [used, setUsed] = useState(false);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    try {
      const keys = (await store.keys()).filter((k) => String(k).startsWith(`${projectId}|k|`));
      const out = [];
      for (const k of keys) {
        const r = await store.get(k);
        if (!r) continue;
        let bal = 0n;
        try { bal = (await api.utxos(r.xonly)).reduce((s, c) => s + BigInt(c.amount), 0n); } catch { bal = 0n; }
        out.push({ ...r, bal });
      }
      setRows(out);
    } catch { setRows([]); }
    api.summary().then((s) => setUsed(!!s && (s.messages > 0 || s.links > 0))).catch(() => {});
  }, [store, api, projectId]);
  useEffect(() => { load(); }, [load]);
  if (!rows.length && !used) return null;
  const sweep = async (r) => {
    setNote('');
    try {
      const coins = await api.utxos(r.xonly);
      const { body, amount } = sweepTx({ coins, chatPriv: r.priv, toXonly: r.player });
      const sent = await api.relay(body);
      if (!sent.txid) throw new Error(sent.error);
      await saveKey(store, { ...r, coins: [], coinsAt: Date.now() });
      setNote(`Sent ${kas(amount)} back to your wallet.`);
      load();
    } catch (e) { setNote(String(e?.message || e).slice(0, 240)); }
  };
  return (
    <article className="ed-card">
      <h4 className="ed-h4">Chat on Kaspa</h4>
      <p className="ps-fine">This event offers chat on Kaspa. Each message is a small transaction from a chat key kept in the sender's browser. Messages between two players are encrypted so only they can read them, and each chat key is linked to a player by that player's own wallet signature. Chat never touches the covenant.</p>
      {rows.length ? (
        <ul className="ps-list">
          {rows.map((r) => (
            <li key={`${r.room}|${r.seat}`} className="ps-item">
              <div className="ps-item-name">Chat key, seat {r.seat}</div>
              <ChainId value={chatAddress(r.xonly)} label="Chat key" />
              <span className="ps-fine">{kas(r.bal)}</span>
              {r.bal > 0n && r.player ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => sweep(r)}>Move back to wallet</button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {note ? <p className="ps-fine" role="status">{note}</p> : null}
    </article>
  );
}
