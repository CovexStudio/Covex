import './docsReading.css';
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LearnHero } from '../components/LearnShell.jsx';
import CodeViewport from '../components/CodeViewport.jsx';
import CopyButton from '../components/CopyButton';
import { apiUrl } from '../lib/apiBase';
import { syncHeaderScroll } from '../lib/scrollToHash.js';
import {
  API_ENDPOINTS,
  API_GROUPS,
  AUTH_LAYERS,
  COMPILE_SAMPLE,
  EXPERIMENTAL_PATHS,
  LIVE_API_ORIGIN,
  formatApiResponse,
  PUBLIC_API_PATHS,
  WALLET_ACTIONS,
  WALLET_PROVIDER_METHODS,
  buildEndpointRequest,
  curlForEndpoint,
  endpointById,
  fetchSnippetForEndpoint,
  runDisabledReason,
} from '../lib/developerApi.js';
import { ExternalLink, Loader2, Play, Search } from '../lib/routeIcons.js';
import { AGENT_API_BASE, AGENT_RULES, AGENT_STEPS, ARGENT_NOTE, SILVERLATEST_NOTE, SITE_DESIGN_NOTE } from '../lib/agentBrief.js';
import './developersCraft.css';

const consolePaths = PUBLIC_API_PATHS.map(endpointById).filter(item => item.group !== 'reports');

const LAYER_ROWS = [
  ['Transport', AUTH_LAYERS.transport],
  ['Authentication', AUTH_LAYERS.authentication],
  ['Organization', AUTH_LAYERS.organization],
  ['Covenant', AUTH_LAYERS.covenant],
];

function MethodBadge({ method }) {
  const get = method === 'GET';
  return (
    <span
      className={`api-method inline-flex min-w-12 shrink-0 justify-center font-mono text-[12px] font-semibold ${
        get ? 'api-get text-[#49eacb]' : 'api-post'
      }`}
    >
      {method}
    </span>
  );
}

// A narrow console stacks the selected request below the entire list.
// Preserve the current scroll position if the heading is already in view.
function focusConsoleItem(item) {
  if (!item?.isConnected) return;
  item.focus({ preventScroll: true });
  const row = item.closest('.api-detail > div') || item;
  const { top, bottom } = row.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  if (top < inset || bottom > window.innerHeight) {
    row.scrollIntoView({ block: 'start', behavior: 'instant' });
    syncHeaderScroll(document);
  }
}

export default function Developers() {
  const [selectedId, setSelectedId] = useState('GET /status');
  const [values, setValues] = useState({});
  const [source, setSource] = useState(COMPILE_SAMPLE);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [snippet, setSnippet] = useState('curl');
  const [health, setHealth] = useState(null);
  const abortRef = useRef(null);
  const titleRef = useRef(null);
  const chosenPath = useRef(null);
  const selected = endpointById(selectedId) || API_ENDPOINTS[0];
  const blocked = runDisabledReason(selected, values, { source });
  const request = buildEndpointRequest(selected, values);
  const curl = curlForEndpoint(selected, values, { source });
  const fetchSnippet = fetchSnippetForEndpoint(selected, values, { source });
  const liveUrl = `${LIVE_API_ORIGIN}${request.path}`;

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return API_GROUPS.map((group) => ({
      ...group,
      items: consolePaths.filter((item) => {
        if (item.group !== group.id) return false;
        if (!q) return true;
        return `${item.id} ${item.summary}`.toLowerCase().includes(q);
      }),
    })).filter((group) => group.id !== 'reports' && group.items.length > 0);
  }, [filter]);

  function clearRequest() {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setResult(null);
  }

  async function run(endpoint, nextValues, nextSource, { follow } = {}) {
    const reason = runDisabledReason(endpoint, nextValues, { source: nextSource });
    if (reason) {
      setResult({ blocked: true, ok: false, status: 0, ms: 0, body: reason });
      return;
    }
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const built = buildEndpointRequest(endpoint, nextValues);
    const url = apiUrl(built.path);
    const started = performance.now();
    const timeout = setTimeout(() => {
      if (controller.signal.aborted || abortRef.current !== controller) return;
      clearRequest();
      setResult({ ok: false, status: 0, ms: Math.round(performance.now() - started),
        body: 'No response within 30 seconds. Check the request and try again.' });
    }, 30000);
    if (endpoint.id === 'GET /status') setHealth(null);
    setBusy(true);
    setResult(null);
    try {
      const init = { method: endpoint.method, signal: controller.signal };
      if (endpoint.try === 'compile') {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify({ source: nextSource });
      }
      const response = await fetch(url, init);
      const text = await response.text();
      const ms = Math.round(performance.now() - started);
      const pretty = formatApiResponse(text);
      const body = pretty.length > 80000 ? `${pretty.slice(0, 80000)}\ntruncated` : pretty;
      if (!controller.signal.aborted) {
        setResult({ ok: response.ok, status: response.status, ms, body });
        if (endpoint.id === 'GET /status' && response.ok) {
          try {
            const data = JSON.parse(text);
            const commit = String(data.git_commit_full || data.git_commit || data.commit || '');
            const network = String(data.network || '');
            setHealth({ commit: commit.slice(0, 12), network });
          } catch {
            setHealth(null);
          }
        }
        if (follow) {
          requestAnimationFrame(() => {
            const node = document.querySelector('[data-api-response="1"]');
            if (node && !controller.signal.aborted) node.scrollIntoView({ block: 'nearest', behavior: 'auto' });
          });
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const ms = Math.round(performance.now() - started);
      setResult({ ok: false, status: 0, ms, body: error.message || 'The request did not complete.' });
    } finally {
      clearTimeout(timeout);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    const status = endpointById('GET /status');
    let mounted = true;
    queueMicrotask(() => {
      if (mounted && status) run(status, {}, source);
    });
    return () => {
      mounted = false;
      abortRef.current?.abort();
    };
    // First paint only: prove the console talks to the live indexer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    if (chosenPath.current) focusConsoleItem(titleRef.current);
  }, [selectedId]);

  function choose(id, button) {
    chosenPath.current = button;
    if (id === selectedId) focusConsoleItem(titleRef.current);
    clearRequest();
    const next = endpointById(id) || API_ENDPOINTS[0];
    setSelectedId(id);
    // Opening a documentation entry must never mint a one-use challenge.
    if (next.group === 'write') return;
    const reason = runDisabledReason(next, values, { source });
    if (!reason && next.method === 'GET') run(next, values, source);
  }

  const onKey = useEffectEvent(event => {
    if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
    event.preventDefault();
    if (!busy && !abortRef.current) run(selected, values, source, { follow: true });
  });
  useEffect(() => {
    const listener = event => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  return (
    <div data-covex-document="developers" className="pb-24 dev-page">
      <LearnHero
        scrim={false}
        titleClass="text-white light:text-slate-900"
        kicker="Live indexer"
        title={<>Developer <span className="text-kaspa-green light:text-teal-700">API</span></>}
        lede="Public reads need no key. Run them below against the live indexer. Writes that change a name need a signature from its owner. This page never broadcasts a transaction."
      >
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <Link className="inline-flex min-h-11 items-center text-sm text-kaspa-green" to="/roadmap">Covex roadmap</Link>
          <a
            href={apiUrl('/openapi.json')}
            className="inline-flex min-h-11 items-center text-[13px] font-semibold text-[#49eacb] hover:underline"
          >
            Open schema
          </a>
          <span className="inline-flex min-w-0 max-w-full min-h-11 items-center gap-3 font-mono text-[13px] text-[#c5cad3]">
            <span className="min-w-0 [overflow-wrap:anywhere]">{LIVE_API_ORIGIN}</span>
            <CopyButton value={LIVE_API_ORIGIN} label="Copy API origin" className="shrink-0 min-w-11 min-h-11" />
          </span>
          {health?.commit ? (
            <span className="inline-flex min-h-11 items-center font-mono text-[13px] text-[#8b919a]">
              {health.network && health.network !== 'mainnet' ? `${health.network}, ` : ''}{health.commit}
            </span>
          ) : null}
          <span className="inline-flex min-h-11 items-center text-[13px] text-[#8b919a]">{consolePaths.length} console paths</span>
        </div>
      </LearnHero>

      <div className="mx-auto max-w-5xl px-5 sm:px-8">
        <section className="dev-agent" aria-label="How a covenant is built" data-testid="developers-agents">
          <div className="dev-agent-card">
            <div className="dev-agent-head">
              <div>
                <h2 className="dev-agent-title">How a covenant is built</h2>
                <p className="dev-agent-lede">Draft the interface locally in Studio. Compile, test and fund in Build. Publication requires verified funding and a separate signature. Review each wallet request before approving it.</p>
              </div>
            </div>
            <ol className="dev-agent-steps">
              {AGENT_STEPS.map((step) => (
                <li key={step.id} className="dev-agent-step" data-testid={`agent-step-${step.id}`}>
                  <div className="dev-agent-route">
                    <span className="dev-agent-name">{step.title}</span>
                    <span className="dev-agent-method">{step.method}</span>
                    <code className="dev-agent-path">{(step.method === 'WEB' ? `${AGENT_API_BASE.replace(/\/api$/, '')}${step.path}` : `${AGENT_API_BASE}${step.path}`).split(/(?<=[^/])(?=\/)/).map((part, n) => (n ? <Fragment key={n}><wbr />{part}</Fragment> : part))}</code>
                  </div>
                  <p className="dev-agent-text">{step.text}</p>
                </li>
              ))}
            </ol>
            <p className="dev-agent-sub">Spending checks</p>
            <ul className="dev-agent-rules">
              {AGENT_RULES.map((rule) => <li key={rule}>{rule}</li>)}
            </ul>
            <p className="dev-agent-sub">SilverScript v1.0.2</p>
            <p className="dev-agent-text" data-testid="developers-silverlatest-note">{SILVERLATEST_NOTE}</p>
            <p className="dev-agent-sub">Argent, a test environment</p>
            <p className="dev-agent-text" data-testid="developers-argent-note">{ARGENT_NOTE} Try it in <Link to="/build?compiler=argent" className="inline-flex min-h-11 items-center">Build with Argent</Link>.</p>
            <p className="dev-agent-sub">Event interfaces</p>
            <p className="dev-agent-text" data-testid="developers-site-design-note">{SITE_DESIGN_NOTE}</p>
          </div>
        </section>

        <section data-api-console="1" className="api-console">
            <aside className="api-list">
              <label className="api-filter">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#49eacb]" aria-hidden="true" />
                <input
                  type="search"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  aria-label="Filter paths"
                  placeholder="Filter paths"
                  className="api-filter-input"
                />
              </label>
              {groups.length === 0 ? (
                <p className="px-1 py-4 text-sm text-[#f7f8fa]">No paths match.</p>
              ) : (
                groups.map((group) => (
                  <section key={group.id} className="api-group-block">
                    <h3 className="api-group text-kaspa-green light:text-teal-700">{group.label}</h3>
                    <ul className="api-paths">
                      {group.items.map((item) => {
                        const on = item.id === selected.id;
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              data-api-path={item.id}
                              aria-current={on ? 'true' : undefined}
                              aria-controls="api-detail"
                              onClick={(event) => choose(item.id, event.currentTarget)}
                              className={on ? 'api-path api-path-on' : 'api-path'}
                            >
                              <MethodBadge method={item.method} />
                              <span className="api-route">{item.path}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))
              )}
            </aside>

            <div id="api-detail" className="api-detail min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <MethodBadge method={selected.method} />
                <h2
                  ref={titleRef}
                  tabIndex={-1}
                  data-title-plain="1"
                  data-focus-fragment=""
                  aria-label={selected.id}
                  className="min-w-0 font-mono text-[15px] font-semibold text-white"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' || (event.shiftKey && event.key === 'Tab')) {
                      event.preventDefault();
                      focusConsoleItem(chosenPath.current);
                    }
                  }}
                >{selected.path}</h2>
                {EXPERIMENTAL_PATHS.includes(selected.id) ? (
                  <span className="text-[13px] text-amber-300">Experimental</span>
                ) : null}
              </div>
              <p className="mt-2 text-[14px] leading-relaxed text-[#f7f8fa]">{selected.summary}</p>

              {(selected.params || []).length > 0 ? (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {selected.params.map((param) => (
                    <label key={param.name} className="block">
                      <span className="mb-1.5 block text-[13px] text-[#8b919a]">
                        {param.label}
                        {param.required ? ' required' : ''}
                      </span>
                      <input
                        value={values[param.name] ?? param.default ?? ''}
                        onChange={(event) => {
                          const value = event.target.value;
                          clearRequest();
                          setValues(prev => ({ ...prev, [param.name]: value }));
                        }}
                        placeholder={param.in === 'path' ? param.name : param.default || ''}
                        className="api-field"
                      />
                    </label>
                  ))}
                </div>
              ) : null}

              {selected.try === 'compile' ? (
                <label className="mt-4 block">
                  <span className="mb-1.5 block text-[13px] text-[#8b919a]">
                    SilverScript
                  </span>
                  <textarea
                    value={source}
                    onChange={event => { clearRequest(); setSource(event.target.value); }}
                    rows={7}
                    spellCheck={false}
                    className="api-field"
                  />
                </label>
              ) : null}

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-api-run="1"
                  disabled={Boolean(blocked) || busy}
                  onClick={() => run(selected, values, source, { follow: true })}
                  className="api-run bg-[#49eacb] text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                  {busy ? 'Running' : 'Run'}
                </button>
                {selected.method === 'GET' && !blocked ? (
                  <a
                    href={liveUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[#49eacb] hover:underline"
                  >
                    Open <ExternalLink size={13} />
                  </a>
                ) : null}
                {blocked && !result?.blocked ? <p className="text-[13px] text-[#f7f8fa]">{blocked}</p> : (
                  <p className="min-w-0 flex-1 break-all font-mono text-[12px] text-[#f7f8fa]">{request.path}</p>
                )}
                <span className="hidden text-[12px] text-[#f7f8fa] sm:inline">Ctrl+Enter</span>
              </div>

              <div className="mt-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {['curl', 'fetch'].map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setSnippet(kind)}
                        className={snippet === kind ? 'api-snippet api-snippet-on' : 'api-snippet'}
                      >
                        {kind}
                      </button>
                    ))}
                  </div>
                  <CopyButton value={snippet === 'fetch' ? fetchSnippet : curl} label={snippet === 'fetch' ? 'Copy fetch' : 'Copy curl'} text="Copy" />
                </div>
                <CodeViewport label="Request example" className="api-code overflow-x-auto whitespace-pre-wrap break-all font-mono text-[13px] leading-relaxed text-[#c5cad3]">{snippet === 'fetch' ? fetchSnippet : curl}</CodeViewport>
              </div>

              <div className="mt-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[13px] text-[#8b919a]">Response</p>
                  {result ? (
                    <p className={`font-mono text-[12px] ${result.ok ? 'text-[#49eacb]' : 'text-rose-300'}`}>
                      {result.blocked ? 'No request sent' : `${result.status || 'failed'}, ${result.ms} ms`}
                    </p>
                  ) : (
                    <p className="font-mono text-[12px] text-[#f7f8fa]">{busy ? 'waiting' : 'idle'}</p>
                  )}
                </div>
                <CodeViewport label="API response"
                  data-api-response="1"
                  className="api-code max-h-[22rem] overflow-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-[#f7f8fa]"
                >
                  {result ? result.body : blocked ? 'No request sent.' : (busy ? 'Waiting for a response…' : 'Select Run to see the response.')}
                </CodeViewport>
                {result?.body && !result.blocked ? <div className="mt-2 flex justify-end"><CopyButton value={result.body} label="Copy response" text="Copy" /></div> : null}
              </div>
            </div>
        </section>

        <section className="api-section">
          <h2 className="api-chapter scroll-mt-28 text-[1.65rem] font-semibold leading-snug tracking-[-0.015em] text-white">
            How a request is <span className="text-kaspa-green light:text-teal-700">checked</span>
          </h2>
          <ol className="mt-6">
            {LAYER_ROWS.map(([label, copy]) => (
              <li key={label} className="py-5">
                <p className="text-[13px] text-[#8b919a]">{label}</p>
                <p className="mt-2 text-[15px] leading-relaxed text-[#c5cad3]">{copy}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="api-section">
          <h2 className="api-chapter scroll-mt-28 text-[1.65rem] font-semibold leading-snug tracking-[-0.015em] text-white">
            Wallet <span className="text-kaspa-green light:text-teal-700">actions</span>
          </h2>
          <p className="mt-5 text-[15px] leading-relaxed text-[#c5cad3]">
            The Covex Wallet extension exposes <code>window.covex</code>. Run this example when a visitor selects Connect on your HTTPS page. The wallet asks for permission before sharing an account with a new application.
          </p>
          <CodeViewport label="Wallet integration example" className="api-code api-wallet-example mt-4 overflow-x-auto text-[13px] leading-relaxed text-[#f7f8fa]"><code>{`async function connectWallet() {
  const wallet = window.covex;
  if (!wallet?.isCovex) {
    throw new Error(
      "Covex Wallet unavailable"
    );
  }
  const accounts = await
    wallet.requestAccounts();
  if (!accounts.length) {
    throw new Error(
      "No account connected"
    );
  }
  const address = await
    wallet.getReceiveAddress();
  return address;
}`}</code></CodeViewport>
          <p className="mt-5 text-[15px] leading-relaxed text-[#c5cad3]">
            Reading a balance or receiving address does not authorize spending. Signatures and payments require a separate wallet review. If a payment reply is lost, check the wallet history before trying again.
          </p>
          <dl className="mt-5 divide-y divide-white/10">
            {WALLET_PROVIDER_METHODS.map(key => (
              <div key={key} className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
                <dt className="font-mono text-[14px] text-[#f7f8fa]">{WALLET_ACTIONS[key].method}</dt>
                <dd className="text-[15px] leading-relaxed text-[#c5cad3]">{WALLET_ACTIONS[key].description}</dd>
              </div>
            ))}
          </dl>
        </section>

        <Link to="/sandbox" className="mt-10 inline-flex min-h-11 items-center text-sm font-semibold text-[#49eacb]">
          Open Build
        </Link>
      </div>
    </div>
  );
}
