import { useEffect, useState } from 'react';
import {
  eventPageView,
  eventSettings,
  eventTerminalRows,
  formatFeePercent,
  listMatches,
  listedCoinText,
  rowsFromGameIndex,
} from './eventBoard.js';
import { CoverArt } from './studioCover.jsx';
import { apiUrl } from './apiBase.js';

const TITLES = Object.freeze({
  price_line: 'Higher or lower',
  price_guess: 'Nearest cent',
  chess: 'Chess',
  tictactoe: 'Tic tac toe',
  matched: 'Matched game',
});

const TABLE_HASH = /^[0-9a-f]{64}$/;

function tableHashOf(live, templateHash) {
  return String(templateHash || live?.templateHash || live?.template_hash || '').trim().toLowerCase();
}

function MatchRows({ title, rows }) {
  return (
    <div className="cvx-match-group" data-match-group={title.toLowerCase()}>
      <p className="cvx-cover-label">{title}</p>
      {rows.length === 0 ? <p className="cvx-cover-lede">None indexed on this page yet.</p> : null}
      {rows.map((row) => (
        <p key={row.covenantId} className="cvx-cover-lede" data-match-id={row.covenantId}>
          {listedCoinText(row)}
        </p>
      ))}
    </div>
  );
}

function textFee(value) {
  return value != null && String(value).trim() !== '';
}

export function MatchListBody({
  shape = 'matched',
  feeBps,
  fee_percent,
  feePercent,
  keepBps = '',
  thresholdE8 = '',
  attestDaa = '',
  live = null,
}) {
  // An omitted fee stays at 2%. A written percent is used when no bps value is written.
  const percent = textFee(fee_percent) ? fee_percent : (textFee(feePercent) ? feePercent : undefined);
  let bps = feeBps;
  if (!textFee(bps)) {
    if (percent != null) bps = undefined;
    else if (feeBps === undefined) bps = '200';
  }
  const raw = { shape, feeBps: bps, keepBps, thresholdE8, attestDaa };
  if (percent != null) raw.fee_percent = percent;
  const settings = eventSettings(raw);
  const view = eventPageView(raw, live);
  const rows = eventTerminalRows(view);
  const matchedGame = settings.shape === 'chess' || settings.shape === 'tictactoe' || settings.shape === 'matched';
  const indexedShape = matchedGame || settings.shape === 'price_line' || settings.shape === 'price_guess';
  const hasIndex = indexedShape && Array.isArray(live?.matches);
  const listed = hasIndex ? listMatches(live.matches, live?.templateHash || live?.template_hash || '') : null;
  const indexSentence = matchedGame
    ? 'Each row is one coin. A join must match the amount on that coin.'
    : 'Each row is one coin of this script. This page does not send KAS.';
  const feeNote = settings.feeBps == null && String(feeBps || '').trim() !== ''
    ? 'Creator fee must be a whole number from 0 to 5000. 200 means 2%.'
    : '';
  const pending = Boolean(live?.matchesPending) && listed
    && listed.waiting.length === 0 && listed.live.length === 0;
  return (
    <section className="cvx-tool cvx-match-list" data-event-shape={settings.shape || 'unset'} data-cover-art={settings.art || undefined}>
      {settings.art ? (
        <div className="cvx-cover" data-cover-layout="split">
          <div className="cvx-cover-art">
            <CoverArt art={settings.art} />
          </div>
        </div>
      ) : null}
      <p className="cvx-cover-kicker">{TITLES[settings.shape] || 'Match'}</p>
      <h2 className="cvx-cover-title" data-title-plain="1">{TITLES[settings.shape] || 'Match'}</h2>
      {feeNote ? <p className="cvx-cover-lede">{feeNote}</p> : null}
      {rows.map((row) => (
        <p key={row.label} className="cvx-cover-lede" data-event-fact={row.label}>{row.value}</p>
      ))}
      {settings.feeBps != null ? <p className="cvx-cover-micro" data-creator-fee={formatFeePercent(settings.feeBps)} /> : null}
      {pending ? <p className="cvx-cover-lede">Reading the game index.</p> : null}
      {listed && !pending ? (
        <>
          <MatchRows title="Waiting" rows={listed.waiting} />
          <MatchRows title="Live" rows={listed.live} />
          {live?.indexNote ? <p className="cvx-cover-lede">{live.indexNote}</p> : null}
          <p className="cvx-cover-lede">{indexSentence}</p>
        </>
      ) : null}
    </section>
  );
}

export function MatchList({ templateHash = '', ...props }) {
  const hash = tableHashOf(props.live, templateHash);
  const supplied = Array.isArray(props.live?.matches);
  const shouldFetch = props.shape === 'chess' && TABLE_HASH.test(hash) && !supplied;
  const [fetched, setFetched] = useState(null);
  const [indexNote, setIndexNote] = useState('');
  useEffect(() => {
    if (!shouldFetch) return undefined;
    const ctrl = new AbortController();
    let cancel = false;
    setFetched(null);
    setIndexNote('');
    fetch(apiUrl(`/chess/table/${hash}/games`), { signal: ctrl.signal, headers: { accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('index'))))
      .then((body) => {
        if (cancel) return;
        setFetched(rowsFromGameIndex(body?.games));
        setIndexNote('');
      })
      .catch((err) => {
        if (cancel || err?.name === 'AbortError') return;
        setFetched([]);
        setIndexNote('The game index did not answer.');
      });
    return () => {
      cancel = true;
      ctrl.abort();
    };
  }, [shouldFetch, hash]);
  const pending = shouldFetch && fetched == null;
  const live = supplied
    ? { ...props.live, templateHash: props.live.templateHash || props.live.template_hash || hash }
    : shouldFetch
      ? {
          ...(props.live || {}),
          templateHash: hash,
          matches: fetched || [],
          matchesPending: pending,
          indexNote,
        }
      : props.live;
  return <MatchListBody {...props} live={live} />;
}
