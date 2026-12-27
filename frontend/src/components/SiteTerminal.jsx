import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TerminalSquare, ShieldCheck } from '../lib/routeIcons.js';
import { useDialog } from '../lib/useDialog.js';
import { Button } from './ui/Button';
import CopyButton from './CopyButton';
import {
  buildSiteTerminalContext,
  acceptedCommands,
  covenantBriefing,
  dockCaption,
  motdLines,
  runSiteCommand,
} from '../lib/siteTerminal.js';

function waitNeed(brief) {
  const rows = Array.isArray(brief?.wait) ? brief.wait : [];
  const remaining = rows.find((row) => /remaining|left/i.test(String(row.label || '')));
  const aged = rows.find((row) => /aged|age|elapsed/i.test(String(row.label || '')));
  const need = rows.find((row) => /need|csv|blocks/i.test(String(row.label || '')));
  return { remaining, aged, need, rows };
}

function VisualBoard({ brief, onAct }) {
  const acts = Array.isArray(brief.act) ? brief.act : [];
  const wait = waitNeed(brief);
  const remainingText = wait.remaining?.value || wait.rows[0]?.value || '';
  const parts = (Array.isArray(brief.parts) ? brief.parts : []).filter((row) => row?.label && row?.value).slice(0, 16);
  const answered = (brief.disclosureFields || []).filter((row) => row.value);
  const unanswered = (brief.disclosureFields || []).filter((row) => !row.value).map((row) => row.label);
  const note = (Array.isArray(brief.notes) ? brief.notes : []).find((row) => row.label === 'Notes' && row.value && !/has not left a note/i.test(row.value));
  const hex = String(brief.redeemHex || '').replace(/[^0-9a-f]/gi, '');
  const head = hex.slice(0, 64);
  const yours = Array.isArray(brief.yours) ? brief.yours : [];
  return (
    <section className="site-terminal-board" data-site-terminal="briefing" aria-label="What this covenant is">
      <div className="site-terminal-hero">
        <p className="site-terminal-kicker">lock inspector</p>
        <p className="site-terminal-banner" data-site-terminal="banner">verify the script. do not trust this page.</p>
        <h3 className="site-terminal-kind">{brief.kindTitle || brief.name || 'Covenant'}</h3>
        {brief.summary ? <p className="site-terminal-summary">{brief.summary}</p> : null}
        <p className="site-terminal-release">{brief.release}</p>
        {brief.evidence ? <p className="site-terminal-evidence">{brief.evidence}</p> : null}
        {(brief.audit?.flags || []).length ? (
          <ul className="site-terminal-flags" data-covenant-audit="list">
            {brief.audit.flags.map((row) => (
              <li key={row.id} data-flag-severity={row.severity}>
                <strong>{row.severity === 'block' ? 'Blocked' : row.severity === 'warn' ? 'Warning' : 'Note'}</strong>
                {' '}
                {row.title}. {row.detail}
              </li>
            ))}
          </ul>
        ) : (
          <p className="site-terminal-summary" data-covenant-audit="clean">Automatic audit: no script, balance, or copy warnings.</p>
        )}
        {note ? <p className="site-terminal-summary">{note.value}</p> : null}
        {head ? <p className="site-terminal-hex">redeem {head}{hex.length > 64 ? '...' : ''}, {brief.scriptBytes || 0} B</p> : null}
      </div>

      <div className="site-terminal-meters">
        <div className="site-terminal-meter">
          <p>Locked</p>
          <strong>{brief.balance}</strong>
        </div>
        <div className="site-terminal-meter">
          <p>State</p>
          <strong data-state={brief.state}>{brief.state}</strong>
        </div>
        <div className="site-terminal-meter">
          <p>Script</p>
          <strong>{brief.scriptBytes ? `${brief.scriptBytes} B` : 'none'}</strong>
        </div>
        {brief.seatsLabel ? (
          <div className="site-terminal-meter">
            <p>Seats</p>
            <strong>{brief.seatsLabel}</strong>
          </div>
        ) : null}
        {remainingText ? (
          <div className="site-terminal-meter">
            <p>Wait</p>
            <strong>{remainingText}</strong>
          </div>
        ) : null}
      </div>

      {acts.length ? (
        <div className="site-terminal-acts">
          <p className="site-terminal-help-label">Do this</p>
          <div className="site-terminal-act-grid">
            {acts.map((row) => (
              <button
                key={row.usage}
                type="button"
                data-site-terminal="act"
                onClick={() => onAct(row.usage)}
              >
                <span>{row.label}</span>
                <small>{row.usage}</small>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <p className="site-terminal-summary">{brief.emptyReason || 'Spend buttons live on the page. This inspector reads the lock.'}</p>
      )}

      <section className="site-terminal-record" data-site-terminal="record">
        <p className="site-terminal-help-label">On Kaspa</p>
        <dl className="site-terminal-kv">
          {brief.address ? (
            <div className="site-terminal-kv-row">
              <dt>Address</dt>
              <dd className="font-mono break-all">{brief.address} <CopyButton value={brief.address} label="Copy address" size={12} /></dd>
            </div>
          ) : null}
          {brief.originAddress && brief.originAddress !== brief.address ? (
            <div className="site-terminal-kv-row">
              <dt>Origin</dt>
              <dd className="font-mono break-all">{brief.originAddress} <CopyButton value={brief.originAddress} label="Copy origin" size={12} /></dd>
            </div>
          ) : null}
          {brief.followAddress && brief.followAddress !== brief.address ? (
            <div className="site-terminal-kv-row">
              <dt>Live P2SH</dt>
              <dd className="font-mono break-all">{brief.followAddress} <CopyButton value={brief.followAddress} label="Copy live address" size={12} /></dd>
            </div>
          ) : null}
          {brief.txid ? (
            <div className="site-terminal-kv-row">
              <dt>Txid</dt>
              <dd className="font-mono break-all">{brief.txid} <CopyButton value={brief.txid} label="Copy txid" size={12} /></dd>
            </div>
          ) : null}
          {yours.length ? (
            <div className="site-terminal-kv-row">
              <dt>Your seats</dt>
              <dd className="font-mono">{yours.join(', ')}</dd>
            </div>
          ) : null}
          {brief.confidence ? (
            <div className="site-terminal-kv-row">
              <dt>Check</dt>
              <dd>{brief.confidence}</dd>
            </div>
          ) : null}
          {brief.opcodes?.length ? (
            <div className="site-terminal-kv-row">
              <dt>Opcodes</dt>
              <dd className="font-mono">{[...new Set(brief.opcodes)].join(' ')}{brief.opcodes.length > 16 ? `, ${brief.opcodes.length} ops` : ''}</dd>
            </div>
          ) : null}
          <FactRows rows={brief.verify} />
          <FactRows rows={brief.wait} />
          {parts.filter((row) => !(row.label === 'Redeem hex' && String(row.value || '').length > 96)).map((row) => (
            <div key={`${row.label}:${row.value}`} className="site-terminal-kv-row">
              <dt>{row.label}</dt>
              <dd className="font-mono break-all">{row.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="site-terminal-disclose" data-site-terminal="disclosure">
        <p className="site-terminal-help-label">Publisher disclosure</p>
        {brief.disclosureBand ? <p className="site-terminal-summary">{brief.disclosureBand}. Kaspa does not store these answers.</p> : null}
        {answered.length ? (
          <dl className="site-terminal-kv">
            {answered.map((row) => (
              <div key={row.label} className="site-terminal-kv-row">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="site-terminal-summary">No publisher answers are written for this lock.</p>
        )}
        {unanswered.length ? <p className="site-terminal-summary">Not written: {unanswered.join(', ')}.</p> : null}
      </section>
    </section>
  );
}

function FactRows({ rows }) {
  const visible = (Array.isArray(rows) ? rows : []).filter((row) => row && row.label && row.value);
  return visible.map((row) => (
    <div key={`${row.label}:${row.value}`}>
      <dt>{row.label}</dt>
      <dd>{row.value}</dd>
    </div>
  ));
}

function visibleFact(row) {
  const label = String(row?.label || '').trim();
  const value = String(row?.value || '').trim();
  return Boolean(label && value);
}

function CommandLog({ entries, logRef }) {
  if (!entries.length) return null;
  return (
    <div ref={logRef} className="site-terminal-log" data-site-terminal="log">
      {entries.map((entry, index) => {
        if (entry.kind === 'motd') {
          return (
            <div key={`motd-${index}`} className="site-terminal-motd" data-site-terminal="motd">
              {(entry.lines || []).map((row, i) => (
                <p key={i}>{typeof row === 'string' ? row : row.value}</p>
              ))}
            </div>
          );
        }
        if (entry.kind === 'help') {
          const read = (entry.commands || []).filter((row) => row.group !== 'act');
          const act = (entry.commands || []).filter((row) => row.group === 'act');
          return (
            <div key={`help-${index}`}>
              {entry.cmd ? <p className="site-terminal-in"><span>lock&gt;</span> {entry.cmd}</p> : null}
              {read.length ? <p className="site-terminal-help-group">read</p> : null}
              <div className="site-terminal-help-table">
                {read.map((row) => (
                  <div key={row.usage} className="site-terminal-help-row">
                    <kbd>{row.usage}</kbd>
                    <span>{row.summary}</span>
                  </div>
                ))}
              </div>
              {act.length ? <p className="site-terminal-help-group">act</p> : null}
              {act.length ? (
                <div className="site-terminal-help-table">
                  {act.map((row) => (
                    <div key={row.usage} className="site-terminal-help-row">
                      <kbd>{row.usage}</kbd>
                      <span>{row.summary}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        }
        return (
          <div key={`${entry.cmd}-${index}`}>
            {entry.cmd ? <p className="site-terminal-in"><span>lock&gt;</span> {entry.cmd}</p> : null}
            {entry.text ? <p className="site-terminal-out-text">{entry.text}</p> : null}
            {entry.lines?.length ? (
              <dl className="site-terminal-kv">
                {entry.lines.filter(visibleFact).map((row, i) => (
                  <div key={`${row.label}-${i}`} className="site-terminal-kv-row">
                    <dt>{row.label}</dt>
                    <dd>{row.value}{row.copy ? <> <CopyButton value={row.copy} label={`Copy ${row.label || 'value'}`} size={12} /></> : null}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function CommandPrompt({ commands, log, onRun, focusOnMount = true }) {
  const inputRef = useRef(null);
  const logRef = useRef(null);
  const [text, setText] = useState('');
  const [history, setHistory] = useState([]);
  const [cursor, setCursor] = useState(-1);
  useEffect(() => {
    if (!focusOnMount) return undefined;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusOnMount]);
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [log]);
  const typed = text.trim().toLowerCase();
  const suggestions = typed
    ? (commands || []).filter((row) => (
      row.usage.toLowerCase().startsWith(typed) || row.summary.toLowerCase().includes(typed)
    )).slice(0, 6)
    : [];
  const submit = (value) => {
    const next = String(value ?? text).trim();
    if (!next) return;
    setHistory((prev) => [next, ...prev.filter((row) => row !== next)].slice(0, 40));
    setCursor(-1);
    setText('');
    onRun(next);
    inputRef.current?.focus();
  };
  return (
    <form
      className="site-terminal-prompt"
      data-site-terminal="prompt"
      onSubmit={(event) => {
        event.preventDefault();
        submit(text);
      }}
    >
      <CommandLog entries={log.slice(-24)} logRef={logRef} />
      {suggestions.length ? (
        <div className="site-terminal-hints" role="listbox" aria-label="Matching commands">
          {suggestions.map((row) => (
            <button
              key={row.usage}
              type="button"
              onClick={() => submit(row.usage)}
            >
              <span>{row.usage}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="site-terminal-input-wrap">
        <span className="site-terminal-prompt-mark" aria-hidden="true">lock&gt;</span>
        <input
          ref={inputRef}
          id="site-terminal-command"
          data-site-terminal="input"
          value={text}
          onChange={(event) => { setText(event.target.value); setCursor(-1); }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              const next = Math.min(history.length - 1, cursor + 1);
              if (history[next]) {
                setCursor(next);
                setText(history[next]);
              }
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              const next = cursor - 1;
              if (next < 0) {
                setCursor(-1);
                setText('');
              } else if (history[next]) {
                setCursor(next);
                setText(history[next]);
              }
            } else if (event.key === 'Tab' && suggestions[0]) {
              event.preventDefault();
              setText(suggestions[0].usage);
            }
          }}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          placeholder="help"
          aria-label="Covenant command"
        />
      </div>
    </form>
  );
}

function ReceiptCard({
  receipt,
  address,
  busy,
  error,
  status,
  onSpend,
  onBack,
}) {
  const [preimage, setPreimage] = useState('');
  const [dest, setDest] = useState('');
  if (!receipt) return null;
  if (receipt.closed) {
    return (
      <div className="site-terminal-receipt" data-site-terminal="receipt">
        <p className="site-terminal-receipt-title">{receipt.actionLabel}</p>
        <p className="site-terminal-summary">{receipt.closed}</p>
        <button type="button" className="site-terminal-back" onClick={onBack}>Back</button>
      </div>
    );
  }
  const canSign = Boolean(address);
  return (
    <div className="site-terminal-receipt" data-site-terminal="receipt">
      <p className="site-terminal-kicker">Review</p>
      <p className="site-terminal-receipt-title">{receipt.actionLabel}</p>
      <p className="site-terminal-release">{receipt.amount}</p>
      {receipt.helper ? <p className="site-terminal-summary">{receipt.helper}</p> : null}
      <p className="site-terminal-summary">{receipt.destination}</p>
      {receipt.needsSecret ? (
        <label className="site-terminal-field">
          Secret
          <input
            value={preimage}
            onChange={(e) => setPreimage(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            aria-label="Secret for this spend"
          />
        </label>
      ) : null}
      {receipt.pageAction === 'raffle_buy' || receipt.pageAction === 'switch_arm' ? null : (
      <label className="site-terminal-field">
        Pays
        <input
          value={dest}
          onChange={(e) => setDest(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          placeholder="this wallet"
          aria-label="Destination address"
        />
      </label>
      )}
      {status ? <p className="text-sm text-[#49eacb]">{status}</p> : null}
      {error ? <p className="text-sm text-red-300">{error}</p> : null}
      {!canSign ? (
        <p className="site-terminal-summary">Connect Covex Wallet, then sign.</p>
      ) : null}
      <div className="site-terminal-receipt-actions">
        <button type="button" className="site-terminal-back" onClick={onBack}>Back</button>
        {typeof onSpend === 'function' ? (
          <Button
            variant="kaspa"
            type="button"
            disabled={busy || !canSign}
            onClick={() => onSpend({
              action: receipt.action,
              branch: receipt.branch,
              destination: (dest || address || '').trim(),
              preimageHex: preimage.trim() || undefined,
              pageAction: receipt.pageAction || '',
            })}
          >
            <ShieldCheck size={16} />
            {busy ? 'Approve in your wallet' : 'Review in your wallet'}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export default function SiteTerminal({
  covenant,
  kit,
  disclosure,
  address = '',
  lockedKas = null,
  lockedVerified = false,
  emptyCoin = false,
  indexedOnly = false,
  mode = 'live',
  tipDaa = null,
  variant = 'page',
  open: openProp,
  onOpenChange,
  spendBusy = false,
  spendError = '',
  spendStatus = '',
  onSpend,
  onShare,
  onRecover,
  actions = [],
  activityNotice = '',
  hideDock = false,
  layout = 'sheet',
  raffle = null,
  followAddress = '',
  onConnect,
}) {
  const ctx = useMemo(() => buildSiteTerminalContext({
    covenant,
    kit,
    disclosure,
    address,
    lockedKas,
    lockedVerified,
    emptyCoin,
    indexedOnly,
    mode,
    tipDaa,
    actions,
    activityNotice,
    raffle,
    followAddress,
  }), [covenant, kit, disclosure, address, lockedKas, lockedVerified, emptyCoin, indexedOnly, mode, tipDaa, actions, activityNotice, raffle, followAddress]);

  const [internalOpen, setInternalOpen] = useState(false);
  const controlled = typeof openProp === 'boolean';
  const open = controlled ? openProp : internalOpen;
  const setOpen = useCallback((next) => {
    const value = typeof next === 'function' ? next(open) : next;
    if (!controlled) setInternalOpen(value);
    onOpenChange?.(value);
  }, [controlled, onOpenChange, open]);

  const [receipt, setReceipt] = useState(null);
  const [log, setLog] = useState([]);
  const dialogRef = useDialog({ open: open && layout !== 'inline', focusContainer: true, onClose: () => setOpen(false) });
  const caption = dockCaption(ctx);
  const brief = useMemo(() => covenantBriefing(ctx), [ctx]);
  const bootId = [
    covenant?.tx_id || covenant?.address || '',
    followAddress,
    raffle?.redeemHex ? String(raffle.redeemHex).slice(0, 24) : '',
    raffle?.filled ?? '',
    raffle?.hop ?? '',
  ].join('|');
  const seeded = useRef('');
  useEffect(() => {
    const motd = { kind: 'motd', lines: motdLines(ctx) };
    const flags = runSiteCommand('flags', ctx);
    const dump = runSiteCommand('dump', ctx);
    const seed = [
      motd,
      { cmd: 'flags', lines: flags.lines || [] },
      { cmd: 'dump', lines: dump.lines || [] },
    ];
    if (seeded.current !== bootId) {
      seeded.current = bootId;
      setLog(seed);
      return;
    }
    setLog((prev) => {
      const rest = prev.filter((row) => row.kind !== 'motd' && row.cmd !== 'flags' && row.cmd !== 'dump');
      if (!rest.length) return seed;
      const prevMotd = prev.find((row) => row.kind === 'motd');
      if (prevMotd && JSON.stringify(prevMotd.lines) === JSON.stringify(motd.lines)) return prev;
      return [motd, ...rest];
    });
    // bootId is the lock identity. ctx identity changes every parent render.
  }, [bootId]);

  const run = useCallback((raw) => {
    const text = String(raw || '').trim();
    if (!text) return;
    const result = runSiteCommand(text, ctx);
    if (result.type === 'clear') {
      setReceipt(null);
      setLog([{ kind: 'motd', lines: motdLines(ctx) }]);
      return;
    }
    if (result.type === 'empty') return;
    if (result.type === 'receipt') {
      setReceipt(result.receipt);
      return;
    }
    if (result.type === 'refuse') {
      setLog((prev) => [...prev, { cmd: text, text: result.text }]);
      return;
    }
    if (result.type === 'connect') {
      setLog((prev) => [...prev, { cmd: text, text: result.text }]);
      if (!address && typeof onConnect === 'function') void onConnect();
      return;
    }
    if (result.type === 'help') {
      setLog((prev) => [...prev, {
        cmd: text,
        kind: 'help',
        commands: [
          ...(result.read || []).map((row) => ({ usage: row.usage, summary: row.summary, group: 'read' })),
          ...(result.act || []).map((row) => ({ usage: row.usage, summary: row.summary, group: 'act' })),
        ],
      }]);
      return;
    }
    const lines = Array.isArray(result.lines) ? result.lines.map((row) => (
      result.copy && row?.label && /hex|address|txid|hash|outpoint/i.test(row.label)
        ? { ...row, copy: result.copy }
        : row
    )) : null;
    setLog((prev) => [...prev, {
      cmd: text,
      text: result.text || '',
      lines,
    }]);
  }, [ctx, address, onConnect]);

  useEffect(() => {
    if (!open) setReceipt(null);
  }, [open]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  const embedded = variant === 'embedded';
  const commands = acceptedCommands(ctx).map((row) => ({ usage: row.usage, summary: row.summary }));
  const prompt = (
    <CommandPrompt commands={commands} log={log} onRun={run} focusOnMount={false} />
  );

  if (layout === 'inline') {
    return (
      <section id="covenant-terminal" tabIndex={-1} data-site-terminal="inline" className="site-terminal-inline mx-auto mt-8 mb-72 w-full max-w-3xl scroll-mt-[calc(76px+3.5rem+12px)] px-4 sm:px-6" aria-label="Details">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[#86868b]">Details</p>
        <h2 className="mt-2 font-mono text-2xl font-semibold tracking-tight text-[#f7f8fa]">{caption.name}</h2>
        <p className="mt-1 font-mono text-[13px] text-[#c8c8cc]">{caption.state}, {caption.balance}</p>
        <div className="site-terminal-crt mt-4 overflow-hidden border border-white/10 bg-[#050608]">
          <div className="site-terminal-crt-bar" aria-hidden="true">
            <span>covex/lock</span>
            <span>verify</span>
          </div>
          <VisualBoard brief={brief} onAct={run} />
          {receipt ? (
            <ReceiptCard
              receipt={receipt}
              address={address}
              busy={spendBusy}
              error={spendError}
              status={spendStatus}
              onSpend={onSpend}
              onBack={() => setReceipt(null)}
            />
          ) : prompt}
        </div>
      </section>
    );
  }

  return (
    <div className={embedded ? 'site-terminal site-terminal--embedded' : 'site-terminal'} data-site-terminal="host">
      {hideDock ? null : (
      <button
        type="button"
        data-site-terminal="dock"
        className="site-terminal-dock"
        aria-expanded={open}
        aria-controls="site-terminal-sheet"
        onClick={() => setOpen(true)}
      >
        <span className="site-terminal-dock-mark" aria-hidden="true">
          <TerminalSquare size={16} />
        </span>
        <span className="site-terminal-dock-copy">
          <span className="site-terminal-dock-kicker">Details</span>
          <span className="site-terminal-dock-name">{caption.name}</span>
          <span className="site-terminal-dock-kind">{caption.kindTitle}</span>
        </span>
        <span className="site-terminal-dock-meta">
          <span className="site-terminal-dock-state" data-state={caption.state}>{caption.state}</span>
          <span className="site-terminal-dock-bal">{caption.balance}</span>
        </span>
      </button>
      )}

      {open ? (
        <div className="site-terminal-scrim" onClick={() => setOpen(false)} aria-hidden="true" />
      ) : null}

      {open ? (
        <div
          ref={dialogRef}
          id="site-terminal-sheet"
          data-site-terminal="sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Details"
          tabIndex={-1}
          className="site-terminal-sheet"
        >
          <header className="site-terminal-head">
            <div className="min-w-0">
              <p className="site-terminal-kicker">lock inspector</p>
              <h2 className="site-terminal-title">{caption.name}</h2>
              <p className="site-terminal-sub">
                <span data-state={caption.state}>{caption.state}</span>
                <span aria-hidden="true">, </span>
                <span>{caption.balance}</span>
              </p>
            </div>
            <div className="site-terminal-head-actions">
              {typeof onShare === 'function' ? (
                <button
                  type="button"
                  onClick={onShare}
                  className="site-terminal-head-link"
                >
                  Share
                </button>
              ) : null}
              {typeof onRecover === 'function' ? (
                <button
                  type="button"
                  onClick={onRecover}
                  className="site-terminal-head-link"
                >
                  Recover
                </button>
              ) : null}
              <button
                type="button"
                data-site-terminal="close"
                onClick={() => setOpen(false)}
                className="site-terminal-close"
                aria-label="Close details"
              >
                <span aria-hidden="true" className="site-terminal-x">×</span>
              </button>
            </div>
          </header>

          <div className="site-terminal-workspace">
            {receipt ? (
              <ReceiptCard
                receipt={receipt}
                address={address}
                busy={spendBusy}
                error={spendError}
                status={spendStatus}
                onSpend={onSpend}
                onBack={() => setReceipt(null)}
              />
            ) : (
              <VisualBoard brief={brief} onAct={run} />
            )}
          </div>
          {receipt ? null : prompt}
        </div>
      ) : null}
    </div>
  );
}

export { SiteTerminalInspectButton } from './SiteTerminalInspectButton.jsx';
