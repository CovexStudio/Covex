// Public event card. This standalone script runs on the publisher's page.
// Only the compact listing endpoint is read. No creator HTML, wallet or frame.
(() => {
  'use strict';
  if (!window.customElements || customElements.get('covex-event')) return;
  const origin = 'https://covex.studio';
  const nonce = document.currentScript?.nonce;
  const light = '--bg:#f8fafb;--text:#14202b;--muted:#4b5c69;--line:#c3ccd1;--accent:#056454';
  const styles = `
    :host {display:block;max-width:100%;min-width:0;--bg:#11151a;--text:#f4f6f7;--muted:#a9b5c3;--line:#364049;--accent:#54ddc4}
    :host([hidden]) {display:none}
    :host([theme="light"]) {${light}}
    @media(prefers-color-scheme:light) { :host(:not([theme="dark"])) {${light}} }
    article {box-sizing:border-box;display:grid;gap:12px;padding:clamp(16px,5%,24px);background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:16px;font:400 15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;text-align:left;direction:ltr}
    header,footer {display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
    header {color:var(--accent);font-weight:650;letter-spacing:-.02em}
    small,p {color:var(--muted);font-weight:400;margin:0}
    small {font-size:13px}
    strong {display:block;font:600 1.35em/1.25 system-ui,sans-serif;letter-spacing:-.025em}
    code {font:13px/1.6 ui-monospace,monospace;color:var(--muted)}
    footer {padding-top:12px;border-top:1px solid var(--line)}
    a,button {display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:46px;max-width:100%;padding:8px 14px;border:1px solid var(--line);border-radius:10px;cursor:pointer;background:transparent;color:var(--text);font:600 14px/1.4 system-ui,sans-serif}
    a {color:#071b19;background:#54ddc4;text-decoration:none}
    a:hover,button:hover {text-decoration:underline}
    :focus-visible {outline:3px solid var(--accent);outline-offset:3px}
  `;
  function node(tag, value) {
    const el = document.createElement(tag);
    if (value) el.textContent = value;
    return el;
  }
  // Display text only. Bound its size and remove bidi overrides that could
  // visually reorder surrounding trust labels on the embedding page.
  function display(value, limit) {
    if (typeof value !== 'string') return '';
    const s = Array.from(value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim());
    return s.length > limit ? s.slice(0, limit - 1).join('') + '\u2026' : s.join('');
  }
  const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
  async function summary(id, signal) {
    const response = await fetch(origin + '/api/platform/projects/' + id + '/embed', {
      method: 'GET', signal, mode: 'cors', credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type'))) throw new Error();
    const data = await response.json();
    const p = data?.project;
    const record = p?.record;
    const title = display(record?.name, 120);
    if (data?.ok !== true || p?.id !== id || p.listed_now !== true || !title ||
        p.ui?.review !== 'passed' || !Number.isSafeInteger(p.ui.version) || p.ui.version < 1 ||
        !Array.isArray(record.contracts) || !Array.isArray(record.roots)) throw new Error();
    return { title, description: display(record.summary, 320), version: p.ui.version,
      contracts: record.contracts.length, roots: record.roots.length };
  }

  class CovexEvent extends HTMLElement {
    static get observedAttributes() { return ['event-id']; }
    #request;
    #card;
    constructor() {
      super();
      const style = node('style', styles);
      if (nonce) style.nonce = nonce;
      this.#card = node('article');
      this.#card.setAttribute('aria-label', 'Covex event');
      this.#card.setAttribute('aria-live', 'polite');
      this.attachShadow({ mode: 'open' }).append(style, this.#card);
    }
    connectedCallback() { if (!this.#request) this.#refresh(); }
    disconnectedCallback() { this.#cancel(); }
    attributeChangedCallback(name, old, value) {
      if (old !== value && this.isConnected) this.#refresh();
    }
    #cancel() {
      this.#request?.abort();
      this.#request = undefined;
    }
    async #refresh() {
      this.#cancel();
      const id = (this.getAttribute('event-id') || '').toLowerCase();
      const head = node('header', 'Covex');
      const body = node('div');
      const foot = node('footer');
      this.#card.setAttribute('aria-busy', 'false');
      this.#card.replaceChildren(head, body);
      if (!/^[0-9a-f]{64}$/.test(id)) {
        body.append(node('p', 'Enter a 64-digit hexadecimal Covex event ID.'));
        return;
      }
      head.append(node('small', 'Read only'));
      const link = node('a', 'Open in Covex \u2197');
      link.href = origin + '/studio/c/' + id;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      foot.append(node('code', id.slice(0, 8) + '\u2026' + id.slice(-8)), link);
      this.#card.append(foot);
      body.append(node('p', 'Loading event\u2026'));
      this.#card.setAttribute('aria-busy', 'true');
      const request = new AbortController();
      this.#request = request;
      const timer = setTimeout(() => request.abort(), 8000);
      try {
        const data = await summary(id, request.signal);
        if (this.#request !== request) return;
        const title = node('strong', data.title);
        title.dir = 'auto';
        body.replaceChildren(title);
        if (data.description) {
          const description = node('p', data.description);
          description.dir = 'auto';
          body.append(description);
        }
        body.append(node('small', [count(data.contracts, 'contract'), count(data.roots, 'root'), 'Website v' + data.version].join(' \u00b7 ')));
      } catch {
        if (this.#request !== request) return;
        body.replaceChildren(node('p', 'Event summary unavailable. Open Covex to check this event.'));
        const retry = node('button', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', () => this.#refresh(), { once: true });
        foot.prepend(retry);
      } finally {
        clearTimeout(timer);
        if (this.#request === request) {
          this.#request = undefined;
          this.#card.setAttribute('aria-busy', 'false');
        }
      }
    }
  }
  customElements.define('covex-event', CovexEvent);
})();
