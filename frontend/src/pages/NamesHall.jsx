import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { OwnerType, fromHex, ownerAddress, subnameKey, subnameValue } from '@dotk/sdk';
import WalletButton from '../components/WalletButton.jsx';
import { useWallet } from '../components/WalletContext.jsx';
import { classifyDotk } from '../lib/dotkName.js';
import { payerFromClick } from '../lib/walletClick.js';
import {
  NAMES_HALL_CREATOR_ADDRESS,
  POSTED_TIERS,
  venueLine,
} from '../lib/dotkVenue.js';
import { VENUE_SOMPI } from '../lib/dotkVenue.js';
import { kasText as displayKas } from '../lib/covenantGames.js';
import {
  accountFromAddress,
  createRegistrar,
  finishPendingThroughHall,
  friendlyError,
  hallQuote,
  loadSnapshot,
  readClient,
  registerThroughHall,
} from '../lib/dotkHall.js';
import './namesHall.css';

const NAV = [
  ['Names', '/names/names'],
  ['Market', '/names/market'],
  ['Keyspace', '/names/keyspace'],
  ['Why', '/names/why'],
  ['Next', '/names/next'],
  ['Integrators', '/names/integrators'],
  ['Developers', '/names/developers'],
];

const PAGE = 20;

const RESERVED = new Set(NAV.map(([, to]) => to.slice('/names/'.length)).concat(['items', 'n', 'all']));

function nameHref(name) {
  const bare = String(name || '').trim().toLowerCase();
  if (RESERVED.has(bare)) return `/names/n/${encodeURIComponent(bare)}`;
  return `/names/${encodeURIComponent(bare)}`;
}

function kindLabel(kind) {
  if (kind === 0 || kind === 'active' || kind === 2) return 'Active';
  if (kind === 1 || kind === 'pending') return 'Pending';
  return 'Registered';
}

function ownerText(deed) {
  try {
    const addr = ownerAddress('kaspa', Number(deed.ownerType), fromHex(deed.owner));
    return addr || `${deed.ownerType}:${String(deed.owner || '').slice(0, 12)}`;
  } catch {
    return String(deed.owner || '').slice(0, 18);
  }
}

function useDotk() {
  return useMemo(() => readClient(), []);
}

function HallShell() {
  return (
    <div className="nh" data-testid="names-hall">
      <header className="nh-bar">
        <Link to="/names" className="nh-brand">
          <img src="/names-hall-mark.svg" alt="" width="32" height="32" />
          <span>dot<span className="nh-k">.k</span></span>
        </Link>
        <nav className="nh-nav" aria-label="Names hall">
          {NAV.map(([label, to]) => (
            <NavLink key={to} to={to}>{label}</NavLink>
          ))}
        </nav>
        <div className="nh-connect">
          <WalletButton fullLabel />
        </div>
      </header>
      <nav className="nh-mobile-nav" aria-label="Names hall pages">
        {NAV.map(([label, to]) => (
          <NavLink key={to} to={to}>{label}</NavLink>
        ))}
      </nav>
      <p className="nh-note">
        This hall registers real <strong>.k</strong> names on the live Kaspa registry.
        The registry receives the posted tier in full.
        {' '}{venueLine()}
        {' '}Covex lists the page and does not take this KAS.
        Creator address:{' '}
        <code data-testid="names-hall-creator">{NAMES_HALL_CREATOR_ADDRESS}</code>
      </p>
      <div className="nh-main">
        <Outlet />
      </div>
      <footer className="nh-foot">
        Live .k registry covenant ee2128c0...e4a21de. Posted prices stay with the registry.
        1 extra KAS per registration through this page goes to {NAMES_HALL_CREATOR_ADDRESS}.
      </footer>
    </div>
  );
}

function SearchBox({ initial = '', onGo }) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="nh-search"
      onSubmit={(event) => {
        event.preventDefault();
        onGo(value);
      }}
    >
      <input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label="Look up a .k name"
        placeholder="name"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputMode="search"
      />
      <span>.k</span>
      <button type="submit">Look up</button>
    </form>
  );
}

function HomePage() {
  const navigate = useNavigate();
  const dotk = useDotk();
  const [stats, setStats] = useState(null);
  useEffect(() => {
    let live = true;
    dotk.status().then((body) => {
      if (!live) return;
      setStats({
        registered: Number(body?.active ?? 0),
        pending: Number(body?.pending ?? 0),
      });
    }).catch(() => {});
    return () => { live = false; };
  }, [dotk]);
  return (
    <section className="nh-hero">
      <h1>Names on Kaspa</h1>
      <p className="nh-lede">
        Unique .k names the network itself guards. Look one up, register it through your wallet,
        or move a name you already hold.
      </p>
      <SearchBox onGo={(raw) => {
        const classified = classifyDotk(raw.endsWith('.k') ? raw : `${raw}.k`);
        if (classified?.ok) navigate(nameHref(classified.parent));
      }}
      />
      <div className="nh-stats">
        <div className="nh-stat"><b>{stats?.registered != null ? stats.registered.toLocaleString() : '-'}</b><span>Registered</span></div>
        <div className="nh-stat"><b>{stats?.pending != null ? stats.pending.toLocaleString() : '-'}</b><span>Pending</span></div>
        <div className="nh-stat"><b>1 KAS</b><span>Page creator, per registration here</span></div>
      </div>
      <p className="nh-lede">
        <Link to="/names/names">Browse every name</Link>
        {', '}
        <Link to="/names/why">Why .k names</Link>
      </p>
    </section>
  );
}

function DirectoryPage() {
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    loadSnapshot().then((body) => {
      if (!live) return;
      const deeds = Array.isArray(body?.deeds) ? body.deeds : [];
      setRows(deeds);
    }).catch((err) => {
      if (live) setError(friendlyError(err));
    });
    return () => { live = false; };
  }, []);
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => String(row.name || '').includes(q) || String(row.key || '').startsWith(q));
  }, [rows, filter]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const slice = filtered.slice(page * PAGE, page * PAGE + PAGE);
  useEffect(() => { setPage(0); }, [filter]);
  return (
    <section className="nh-page">
      <h1>Names</h1>
      <p className="nh-lede">Every name in the registry. Proven unique by the covenant that holds it.</p>
      <div className="nh-stats">
        <div className="nh-stat"><b>{rows.length.toLocaleString()}</b><span>Registered</span></div>
        <div className="nh-stat"><b>{filtered.length.toLocaleString()}</b><span>Showing</span></div>
      </div>
      <SearchBox initial={filter} onGo={setFilter} />
      {error ? <p className="nh-status" data-kind="err">{error}</p> : null}
      <div className="nh-table-wrap" style={{ marginTop: '1.2rem' }}>
        <table className="nh-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Key</th>
              <th>Status</th>
              <th>Owner</th>
            </tr>
          </thead>
          <tbody>
            {slice.map((row) => (
              <tr key={row.key || row.name}>
                <td><Link to={nameHref(row.name)}>{row.name}.k</Link></td>
                <td className="nh-mono">{String(row.key || '').slice(0, 10)}...</td>
                <td><span className="nh-pill">{kindLabel(row.kind)}</span></td>
                <td className="nh-owner nh-mono">{ownerText(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="nh-pager">
        <button type="button" className="nh-btn nh-btn-ghost" disabled={page <= 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
        <span>{filtered.length.toLocaleString()} names, page {page + 1} of {pages}</span>
        <button type="button" className="nh-btn nh-btn-ghost" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
      </div>
    </section>
  );
}

function useNameAction() {
  const {
    address, canSignCovenant, covenantSignReason, prepareWalletWindow, connect,
    signTransactionInputs, signalWalletBusy, clearWalletBusy,
  } = useWallet();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');

  const run = useCallback(async (label, work) => {
    setBusy(true);
    setKind('');
    setStatus(label);
    try {
      const payer = await payerFromClick({
        address,
        canSignCovenant,
        covenantSignReason,
        prepareWalletWindow,
        signalWalletBusy,
        clearWalletBusy,
        connect,
        action: label,
      });
      const registrar = createRegistrar({ address: payer, signTransactionInputs });
      await work(registrar, payer);
    } catch (error) {
      setKind('err');
      setStatus(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }, [address, canSignCovenant, covenantSignReason, prepareWalletWindow, signalWalletBusy, clearWalletBusy, connect, signTransactionInputs]);

  return { busy, status, kind, setStatus, run, address };
}

function NameDetail() {
  const { name: raw } = useParams();
  const dotk = useDotk();
  const action = useNameAction();
  const [info, setInfo] = useState(null);
  const [quote, setQuote] = useState(null);
  const [history, setHistory] = useState(null);
  const [transferTo, setTransferTo] = useState('');
  const [url, setUrl] = useState('');
  const [subLabel, setSubLabel] = useState('');
  const [subPayee, setSubPayee] = useState('');
  const classified = classifyDotk(`${String(raw || '').trim()}.k`);
  const name = classified?.ok ? classified.parent : '';

  const reload = useCallback(async () => {
    if (!name) return;
    const [lookup, quoted, resolved, hist] = await Promise.all([
      dotk.lookup(name),
      dotk.quote(name),
      dotk.resolveName(name).catch(() => null),
      dotk.history(name).catch(() => null),
    ]);
    setInfo({ lookup, resolved });
    setQuote(hallQuote(quoted));
    setHistory(hist);
    const records = resolved?.records || {};
    if (typeof records.url === 'string') setUrl(records.url);
  }, [dotk, name]);

  useEffect(() => {
    let live = true;
    reload().catch((error) => {
      if (live) action.setStatus(friendlyError(error));
    });
    return () => { live = false; };
  }, [reload]);

  if (!classified || !classified.ok) {
    return (
      <section className="nh-page">
        <h1>That is not a .k name</h1>
        <p className="nh-lede">{classified?.reason || 'A name is 1 to 32 letters, digits, or hyphens.'}</p>
      </section>
    );
  }

  const lookupKind = info?.lookup?.kind;
  const resolved = info?.resolved;
  const mine = action.address && resolved?.address && action.address === resolved.address;

  return (
    <section className="nh-page">
      <h1>{name}.k</h1>
      <p className="nh-lede">
        {lookupKind === 'free' && 'This name is free. Register it on the live registry through your wallet.'}
        {lookupKind === 'active' && 'This name is registered.'}
        {lookupKind === 'pending' && 'This name is reserved in a pending registration. Finish the reveal before it is evicted.'}
        {lookupKind === 'ownerUnknown' && 'This name is registered. The directory cannot name its owner right now.'}
        {!lookupKind && 'Looking up this name.'}
      </p>

      {resolved ? (
        <div className="nh-card">
          <h2>On chain</h2>
          <dl className="nh-dl">
            <dt>Status</dt><dd>{kindLabel(lookupKind)}</dd>
            <dt>Pay to</dt><dd className="nh-mono">{resolved.address || 'A covenant holds this name.'}</dd>
            <dt>Proven</dt><dd>{String(resolved.proven)}</dd>
            <dt>Records</dt><dd>{resolved.records ? JSON.stringify(resolved.records) : 'None'}</dd>
          </dl>
        </div>
      ) : null}

      {quote ? (
        <div className="nh-card">
          <h2>Quote</h2>
          {quote.lines.map((line) => <p key={line}>{line}</p>)}
          <p>Wallet should hold about {quote.walletKas} KAS plus network fees before you press Register.</p>
        </div>
      ) : null}

      <div className="nh-actions">
        {lookupKind === 'free' ? (
          <button
            type="button"
            className="nh-btn"
            disabled={action.busy}
            data-testid="names-hall-register"
            onClick={() => action.run('Register this name', async (registrar) => {
              const result = await registerThroughHall({
                registrar,
                name,
                onStatus: action.setStatus,
              });
              action.setStatus(`Registered ${name}.k. Reveal ${result.reveal}`);
              await reload();
            })}
          >
            Register
          </button>
        ) : null}
        {lookupKind === 'pending' ? (
          <button
            type="button"
            className="nh-btn"
            disabled={action.busy}
            onClick={() => action.run('Finish this registration', async (registrar) => {
              const result = await finishPendingThroughHall({
                registrar,
                name,
                onStatus: action.setStatus,
              });
              action.setStatus(`Reveal sent ${result.reveal}`);
              await reload();
            })}
          >
            Finish reveal
          </button>
        ) : null}
      </div>

      {mine ? (
        <>
          <div className="nh-card">
            <h2>Transfer</h2>
            <p>Hand this name to another Kaspa address. Live listings stay on the original venue. This hall moves the deed.</p>
            <form
              className="nh-form"
              onSubmit={(event) => {
                event.preventDefault();
                action.run('Transfer this name', async (registrar) => {
                  const plan = await registrar.planTransfer(name, transferTo.trim());
                  action.setStatus(`Sending to ${plan.recipient}. Network fee ${plan.fee} sompi.`);
                  const txid = await registrar.submit(plan);
                  action.setStatus(`Transferred. ${txid}`);
                  await reload();
                });
              }}
            >
              <label>
                Recipient address
                <input value={transferTo} onChange={(event) => setTransferTo(event.target.value)} placeholder="kaspa:q..." />
              </label>
              <button type="submit" className="nh-btn" disabled={action.busy || !transferTo.trim()}>Transfer</button>
            </form>
          </div>

          <div className="nh-card">
            <h2>Records and subnames</h2>
            <form
              className="nh-form"
              onSubmit={(event) => {
                event.preventDefault();
                action.run('Save records', async (registrar) => {
                  const records = {};
                  if (url.trim()) records.url = url.trim();
                  if (subLabel.trim() && subPayee.trim()) {
                    const target = accountFromAddress(readClient(), subPayee.trim());
                    records[subnameKey(subLabel.trim())] = subnameValue(target.ownerType, fromHex(target.owner));
                  }
                  const plan = await registrar.planRecords(name, Object.keys(records).length ? records : null);
                  const txid = await registrar.submit(plan);
                  action.setStatus(`Records saved. ${txid}`);
                  await reload();
                });
              }}
            >
              <label>
                URL
                <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" />
              </label>
              <label>
                Subname label
                <input value={subLabel} onChange={(event) => setSubLabel(event.target.value)} placeholder="bob" />
              </label>
              <label>
                Subname payee
                <input value={subPayee} onChange={(event) => setSubPayee(event.target.value)} placeholder="kaspa:q..." />
              </label>
              <div className="nh-actions">
                <button type="submit" className="nh-btn" disabled={action.busy}>Save records</button>
                <button
                  type="button"
                  className="nh-btn nh-btn-ghost"
                  disabled={action.busy}
                  onClick={() => action.run('Clear records', async (registrar) => {
                    const plan = await registrar.planRecords(name, null);
                    const txid = await registrar.submit(plan);
                    action.setStatus(`Records cleared. ${txid}`);
                    await reload();
                  })}
                >
                  Clear records
                </button>
              </div>
            </form>
          </div>

          <div className="nh-card">
            <h2>Release</h2>
            <p>End this registration. The bond and the gap value come back, less the network fee. The name becomes free.</p>
            <button
              type="button"
              className="nh-btn nh-btn-ghost"
              disabled={action.busy}
              onClick={() => action.run('Release this name', async (registrar) => {
                const plan = await registrar.planRelease(name);
                action.setStatus(`Returning about ${plan.returned} sompi.`);
                const txid = await registrar.submit(plan);
                action.setStatus(`Released. ${txid}`);
                await reload();
              })}
            >
              Release
            </button>
          </div>
        </>
      ) : null}

      {history?.entries?.length ? (
        <div className="nh-card">
          <h2>History</h2>
          <ul>
            {history.entries.map((entry, i) => (
              <li key={entry.txid || i} className="nh-mono">{entry.kind || 'event'} {entry.txid}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {action.status ? <p className="nh-status" data-kind={action.kind}>{action.status}</p> : null}
    </section>
  );
}

function WhyPage() {
  return (
    <article className="nh-page nh-copy">
      <h1>Why .k names</h1>
      <p className="nh-lede">Unique names on Kaspa that the network itself guards, no third-party trust required.</p>
      <h2>What it is</h2>
      <p>A .k name is a coin on Kaspa&apos;s base layer. Registering one creates it, transferring it moves it, and releasing it destroys it and frees the name.</p>
      <h2>Price</h2>
      <p>Shorter names are scarce, so each step down costs more. Every posted price includes KAS that stays in the name and comes back in full when you release it. Only network fees are charged on top, plus 1 extra KAS on this hall.</p>
      <table>
        <thead><tr><th>Length</th><th>Posted price</th></tr></thead>
        <tbody>
          {POSTED_TIERS.map((row) => (
            <tr key={row.length}><td>{row.length}</td><td>{row.priceKas.toLocaleString()} KAS</td></tr>
          ))}
        </tbody>
      </table>
      <p>{venueLine()} People who register on the original page pay this hall nothing.</p>
      <h2>Why it exists</h2>
      <p>When two people race for the same name, one transaction is accepted and the other is rejected the way a double spend is. Uniqueness is settled by consensus.</p>
      <h2>How it works</h2>
      <p>Every possible name hashes to a point in a 256-bit keyspace. At every moment the whole of it is accounted for on chain, each point either taken by a registration or covered by a standing record that it is free.</p>
    </article>
  );
}

function NextPage() {
  return (
    <article className="nh-page nh-copy">
      <h1>What&apos;s next</h1>
      <p className="nh-lede">Names already resolve to addresses. Records, subnames, and wallet fields are the work that carries them into daily use.</p>
      <p>A name can carry a URL, an avatar, and a primary flag on a card minted beside the deed. A label on that card is a subname: bob.alice.k is an entry the owner of alice.k set.</p>
      <p>Wallets and apps can show a .k name in place of a long address once they resolve it against the registry. This hall uses the same MIT engine the original product publishes, against the live covenant id.</p>
      <p>Marketplace listings stay on the original venue. This hall moves the deed with a transfer you sign in your wallet.</p>
    </article>
  );
}

function IntegratorsPage() {
  return (
    <article className="nh-page nh-copy">
      <h1>For integrators</h1>
      <p className="nh-lede">Resolve .k names from your own code, and prove every answer against Kaspa yourself.</p>
      <p>A registration is a single unspent output, a deed, holding the name, its key and its owner. A name&apos;s key is blake3(name). Every deed carries the registry&apos;s covenant id.</p>
      <p>This hall reads the directory through same-origin /api/dotk, inside Covex CSP. Integrators talking to the registry from their own app use the public host api.dotk.name, with no version segment; the SDK appends /v1.</p>
      <p>GET /v1/names/{'{name}'} answers who owns a name. GET /v1/names/{'{name}'}/key says whether it is free, pending, or active. A 404 on the name endpoint is not proof the name is free; ask the key endpoint.</p>
      <p>npm install @dotk/sdk. recipientFor turns whatever a person typed into an address to pay, or why there is none.</p>
    </article>
  );
}

function DevelopersPage() {
  return (
    <article className="nh-page nh-copy">
      <h1>For developers</h1>
      <p className="nh-lede">What the covenants enforce.</p>
      <p>Every possible name hashes with blake3 to a 256-bit key. The registry holds two kinds of covenant UTXO. Between them they account for that keyspace completely: gaps cover free ranges, deeds hold taken names.</p>
      <p>A registration is two transactions. split spends a gap and writes a PENDING deed. activate spends that deed, publishes the name, pays the destfund address for the tier, and leaves an ACTIVE deed. This hall adds a separate {displayKas(VENUE_SOMPI)} output on activate, after those protocol seats.</p>
      <p>Owner schemes follow KCC-2. A schnorr kaspa:q address is owner type {OwnerType.Pubkey}.</p>
      <p>The compiler bakes destfund_spk into the gap and deed templates. A different fee address is a different registry and a different covenant id. This hall does not change that address.</p>
    </article>
  );
}

function MarketPage() {
  const navigate = useNavigate();
  return (
    <section className="nh-page">
      <h1>Market</h1>
      <p className="nh-lede">
        Live listings stay on the original venue. This hall hands a name you own to another address
        with the same transfer the registry enforces. Look up a name you hold, then transfer it.
      </p>
      <SearchBox onGo={(raw) => {
        const classified = classifyDotk(raw.endsWith('.k') ? raw : `${raw}.k`);
        if (classified?.ok) navigate(nameHref(classified.parent));
      }}
      />
    </section>
  );
}

function KeyspacePage() {
  const dotk = useDotk();
  const { key } = useParams();
  const [query, setQuery] = useState(key || '');
  const [body, setBody] = useState(null);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState(null);

  useEffect(() => {
    let live = true;
    dotk.api?.keyspace?.().then((row) => { if (live) setSummary(row); }).catch(() => {});
    return () => { live = false; };
  }, [dotk]);

  async function lookup(event) {
    event?.preventDefault?.();
    setError('');
    try {
      const hex = query.trim().toLowerCase().replace(/^0x/, '');
      const row = await dotk.api.key(hex);
      setBody(row);
    } catch (err) {
      setBody(null);
      setError(friendlyError(err));
    }
  }

  const activeKeys = Number(summary?.totals?.active ?? summary?.active);

  return (
    <section className="nh-page">
      <h1>Keyspace</h1>
      <p className="nh-lede">Every name hashes with blake3 to a 256-bit key. Look up a key, or start from a name.</p>
      {summary ? (
        <div className="nh-stats">
          <div className="nh-stat"><b>{Number.isFinite(activeKeys) ? activeKeys.toLocaleString() : '-'}</b><span>Active keys</span></div>
        </div>
      ) : null}
      <form className="nh-form" onSubmit={lookup}>
        <label>
          Key hex
          <input value={query} onChange={(event) => setQuery(event.target.value)} className="nh-mono" />
        </label>
        <button type="submit" className="nh-btn">Look up key</button>
      </form>
      {error ? <p className="nh-status" data-kind="err">{error}</p> : null}
      {body ? (
        <div className="nh-card">
          <pre>{JSON.stringify(body, null, 2)}</pre>
        </div>
      ) : null}
    </section>
  );
}

export default function NamesHall() {
  return (
    <Routes>
      <Route element={<HallShell />}>
        <Route index element={<HomePage />} />
        <Route path="names" element={<DirectoryPage />} />
        <Route path="all" element={<Navigate to="/names/names" replace />} />
        <Route path="items" element={<Navigate to="/names/names" replace />} />
        <Route path="market" element={<MarketPage />} />
        <Route path="keyspace" element={<KeyspacePage />} />
        <Route path="keyspace/:key" element={<KeyspacePage />} />
        <Route path="why" element={<WhyPage />} />
        <Route path="next" element={<NextPage />} />
        <Route path="integrators" element={<IntegratorsPage />} />
        <Route path="developers" element={<DevelopersPage />} />
        <Route path="n/:name" element={<NameDetail />} />
        <Route path=":name" element={<NameDetail />} />
      </Route>
    </Routes>
  );
}
