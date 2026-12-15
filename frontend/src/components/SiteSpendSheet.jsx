import { useState } from 'react';
import { Button } from './ui/Button';
import { prepareSpendBranch, spendNeedsPreimage, opcodeSpendClick } from '../lib/opcodeSpend.js';
import { buildSiteTerminalContext, spendReceiptModel } from '../lib/siteTerminal.js';

export default function SiteSpendSheet({
  covenant,
  action,
  tools,
  address,
  busy,
  error,
  status,
  onClose,
  onSpend,
}) {
  const [preimage, setPreimage] = useState('');
  const [dest, setDest] = useState('');
  const [picked, setPicked] = useState(action || '');
  const list = Array.isArray(tools) ? tools.filter((t) => t && t.label) : [];
  const branch = prepareSpendBranch(covenant?.redeem_kind, picked);
  const needsSecret = spendNeedsPreimage(covenant?.redeem_kind, branch);
  const multi = list.length > 1;
  const canSign = Boolean(address);
  const pickedTool = list.find((t) => {
    const intent = opcodeSpendClick(t);
    return (intent?.action || t.action) === picked;
  }) || list[0] || { action: picked || 'spend', label: 'Review in your wallet', helper: '', opcodes: [] };

  const receipt = spendReceiptModel(buildSiteTerminalContext({
    covenant,
    address,
    lockedKas: covenant?.current_balance_kas,
    lockedVerified: covenant?.current_balance_kas != null,
    emptyCoin: covenant?.current_balance_kas != null && Number(covenant.current_balance_kas) <= 0,
  }), pickedTool);

  const submit = (nextAction) => {
    const act = nextAction || picked;
    const nextBranch = prepareSpendBranch(covenant?.redeem_kind, act);
    onSpend({
      action: act,
      branch: nextBranch,
      destination: (dest || address || '').trim(),
      preimageHex: preimage.trim() || undefined,
    });
  };

  return (
    <div
      className="site-spend-sheet mx-auto w-full max-w-xl mb-28"
      data-site-terminal="receipt"
      aria-label="Spend on this page"
    >
      <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">What you are signing</p>
            <p className="mt-1 text-sm font-semibold text-[#f7f8fa]">{receipt.actionLabel}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-sm font-semibold text-[#f7f8fa]"
          >
            Close
          </button>
        </div>
        <dl className="grid gap-2 text-[13px]">
          <div className="flex justify-between gap-3">
            <dt className="text-[#9aa3ad]">Amount</dt>
            <dd className="text-[#f7f8fa]">{receipt.amount}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#9aa3ad]">Branch</dt>
            <dd className="font-mono text-[#49eacb]">{receipt.branch}</dd>
          </div>
          {receipt.coin ? (
            <div className="flex flex-col gap-1">
              <dt className="text-[#9aa3ad]">This coin</dt>
              <dd className="font-mono text-[12px] leading-relaxed break-all text-[#f7f8fa]">{receipt.coin}</dd>
            </div>
          ) : null}
          {receipt.opcodes.length ? (
            <div className="flex flex-col gap-1">
              <dt className="text-[#9aa3ad]">Opcodes Kaspa will run</dt>
              <dd className="font-mono text-[12px] leading-relaxed text-[#49eacb]">{receipt.opcodes.join(' ')}</dd>
            </div>
          ) : null}
        </dl>
        {receipt.helper ? (
          <p className="text-sm leading-relaxed text-[#c8c8cc]">{receipt.helper}</p>
        ) : (
          <p className="text-sm leading-relaxed text-[#c8c8cc]">
            Your wallet signs this spend. The key never leaves that wallet. A blank destination pays the connected address.
          </p>
        )}
        <p className="text-[12px] leading-relaxed text-[#86868b]">{receipt.destination}</p>
        {multi ? (
          <div className="flex flex-col gap-2">
            {list.map((t) => {
              const intent = opcodeSpendClick(t);
              const act = intent?.action || t.action;
              return (
                <Button
                  key={t.id || t.label}
                  variant={picked === act ? 'kaspa' : 'glass'}
                  type="button"
                  data-opcode-tool={t.id || ''}
                  onClick={() => setPicked(act)}
                >
                  {t.label}
                </Button>
              );
            })}
          </div>
        ) : null}
        {needsSecret ? (
          <label className="block text-[13px] font-semibold text-[#f7f8fa]">
            Secret
            <input
              value={preimage}
              onChange={(e) => setPreimage(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              enterKeyHint="done"
              aria-label="Secret for this spend"
              className="mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-3 text-base text-[#f7f8fa] outline-none focus:border-[#49eacb]"
            />
          </label>
        ) : null}
        {multi && !picked ? (
          <p className="text-sm text-[#c8c8cc]">Pick a path above.</p>
        ) : (
          <Button
            variant="kaspa"
            type="button"
            className="w-full"
            disabled={busy}
            onClick={() => submit(picked)}
          >
            {busy ? 'Approve in your wallet' : (canSign ? 'Review in your wallet' : 'Connect and sign')}
          </Button>
        )}
        {status ? <p className="text-sm leading-relaxed text-[#49eacb]">{status}</p> : null}
        {error ? <p className="text-sm leading-relaxed text-red-300">{error}</p> : null}
        <label className="block text-[13px] font-semibold text-[#f7f8fa]">
          Destination
          <input
            value={dest}
            onChange={(e) => setDest(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="done"
            inputMode="text"
            placeholder="default: this wallet"
            aria-label="Destination address"
            className="mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-3 font-mono text-base text-[#f7f8fa] outline-none focus:border-[#49eacb]"
          />
        </label>
      </div>
    </div>
  );
}
