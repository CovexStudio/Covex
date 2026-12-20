const ADD_CHIPS = ['1', '5', '10', '25'];

export default function MassPlayBar({
  lockedKas = null,
  tipDaa = null,
  tools = [],
  amount = '',
  onAmount,
  onAdd,
  onAct,
  adding = false,
  connected = false,
  canAdd = false,
}) {
  const list = Array.isArray(tools) ? tools.filter((t) => t && t.label) : [];
  return (
    <div
      data-mass-play="1"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-[#49eacb]/25 bg-[#12161e] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5"
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#86868b]">Locked</p>
          <p className="font-mono text-[18px] font-semibold tabular-nums text-[#f7f8fa]" data-live-locked="1">
            {lockedKas == null ? 'Pending' : `${Number(lockedKas).toLocaleString()} KAS`}
          </p>
          {Number.isFinite(tipDaa) && tipDaa > 0 ? (
            <p className="font-mono text-[12px] tabular-nums text-[#86868b]" data-live-daa="1">
              DAA {tipDaa.toLocaleString()}
            </p>
          ) : null}
          <p className="text-[12px] leading-snug text-[#86868b]">
            {canAdd ? 'Your wallet made this lock. KAS you add here stays under the same script.' : 'This lock takes KAS only from the creator\'s own wallet.'}
          </p>
        </div>
        {canAdd ? (
        <form
          className="flex min-h-11 min-w-0 flex-1 flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onAdd?.();
          }}
        >
          <div className="flex flex-wrap gap-2" data-mass-chips="amount">
            {ADD_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                data-mass-chip="amount"
                aria-pressed={String(amount) === chip}
                onClick={() => onAmount?.(chip)}
                className={String(amount) === chip
                  ? 'inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[14px] font-semibold text-[#04120e]'
                  : 'inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[14px] font-semibold text-[#f7f8fa]'}
              >
                {chip} KAS
              </button>
            ))}
          </div>
          <div className="flex min-h-11 items-center gap-2">
          <label htmlFor="mass-play-amount" className="sr-only">Amount to add in KAS</label>
          <input
            id="mass-play-amount"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.00000001"
            value={amount}
            onChange={(e) => onAmount?.(e.target.value)}
            placeholder="Add KAS"
            className="h-11 min-w-0 flex-1 rounded-full border border-white/15 bg-[#10131a] px-4 font-mono text-base text-[#f7f8fa] outline-none placeholder:text-[#63636a] focus:border-[#49eacb]"
          />
          <button
            type="submit"
            disabled={adding}
            className="inline-flex h-11 shrink-0 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-bold text-[#04120e] disabled:opacity-50"
          >
            {adding ? 'Opening wallet' : (connected ? 'Add KAS' : 'Connect to add')}
          </button>
          </div>
        </form>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {list.map((tool) => (
            <button
              key={tool.id || tool.label}
              type="button"
              data-opcode-action={tool.action || ''}
              onClick={() => onAct?.(tool)}
              className="inline-flex min-h-11 items-center rounded-full border border-[#49eacb]/40 bg-[#49eacb]/10 px-3 text-[13px] font-semibold text-[#f7f8fa]"
            >
              {tool.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
