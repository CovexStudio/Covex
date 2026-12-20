// DesignedSite.jsx ( UI Studio). The one renderer for a covenant site made in
// UI Studio. Build's live preview and /studio/s/<id> both draw through it, so what is designed is
// what is published. It only reads the strict spec from lib/siteDesign.js: plain text, fixed
// choices and checked colours. No HTML or script from the spec ever reaches the page.
import { arrangeActions, designVars, normalizeDesign, pagePalette } from '../lib/siteDesign.js';
import ContentGroup from './ContentGroup.jsx';
import DesignEvidence from './DesignEvidence.jsx';
import './covenantSite.css';
import '../pages/claimCovenant.css';
import './claimedCraft.css';
import './designedSite.css';

function hexToRgba(hex, a) {
  const h = String(hex || '#07090d').replace('#', '');
  const n = parseInt(h.length === 6 ? h : '07090d', 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

const paras = (text) => String(text || '').split(/\n{2,}/).map((t) => t.trim()).filter(Boolean);

function DsAction({ a, d, open, renderActionBody }) {
  const label = d?.label || a.label;
  return (
    <details className={`ds-act${d?.primary ? ' ds-act-primary' : ''}`} data-testid={`ds-action-${a.name}`} data-entry={a.name} open={open || undefined}>
      <summary aria-label={`Open ${label}`}>
        <span className="ds-act-name">{label}</span>
        <span className="ds-act-go">{d?.button || 'Open'}</span>
        <span className="ds-act-who">{a.keyless ? 'Anyone can call this when its rules hold.' : a.who || 'Needs a signature'}</span>
      </summary>
      <div className="ds-act-body">
        {d?.description ? paras(d.description).map((p) => <p key={p} className="ds-act-desc">{p}</p>) : null}
        {renderActionBody ? renderActionBody(a, d) : null}
      </div>
    </details>
  );
}

function Section({ s, ctx }) {
  const title = s.title ? <h2 className="ds-h2" data-title-plain="1">{s.title}</h2> : null;
  if (['columns', 'tabs', 'schedule'].includes(s.type)) {
    return <ContentGroup section={s} heading={title} preview={ctx.preview} index={ctx.design.sections.indexOf(s)}/>;
  }
  if (s.type === 'notice') {
    if (!s.body && !s.title) return null;
    return <div className={`ds-notice ds-notice-${s.tone || 'info'}`} role="note" data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-notice">{s.title ? <strong>{s.title}</strong> : null}{s.body ? <span>{s.body}</span> : null}</div>;
  }
  if (['outputs','script','record'].includes(s.type)) {
    return <DesignEvidence type={s.type} title={s.title} preview={ctx.preview} evidence={ctx.evidence}
      stage={ctx.previewStage} redeem={ctx.previewRedeem} index={ctx.design.sections.indexOf(s)}/>;
  }
  if (s.type === 'stats') {
    return (
      <section className="ds-panel ds-stats" aria-label={s.title || 'Balance'} data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-stats">
        {title}
        {ctx.chips?.length ? <div className="ds-chips">{ctx.chips.map((c) => <div key={c.label} className="ds-chip"><span className="ds-chip-k">{c.label}</span><strong className="ds-chip-v">{c.value}</strong></div>)}</div> : null}
        {ctx.statsNode || null}
      </section>
    );
  }
  if (s.type === 'actions') {
    const list = arrangeActions(ctx.actions, ctx.design);
    return (
      <section className="ds-panel ds-actions" aria-label={s.title || 'Actions'} data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-actions">
        {title}
        {list.length ? <div className="ds-acts">{list.map(({ a, d }, i) => <DsAction key={a.name} a={a} d={d} open={ctx.openFirst && i === 0 && !!d?.primary} renderActionBody={ctx.renderActionBody} />)}</div> : <p className="ds-muted">{ctx.emptyActions || 'No actions are shown on this page.'}</p>}
      </section>
    );
  }
  if (s.type === 'steps') {
    if (!s.items?.length) return null;
    return (
      <section className="ds-panel" aria-label={s.title || 'Steps'} data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-steps">
        {title}
        <div className="ds-steps">{s.items.map((it, i) => <div key={`${i}-${it.title}`} className="ds-step"><span className="ds-step-n" aria-hidden="true">{i + 1}</span><div><p className="ds-step-t">{it.title}</p>{it.body ? <p className="ds-muted">{it.body}</p> : null}</div></div>)}</div>
      </section>
    );
  }
  if (s.type === 'faq') {
    if (!s.items?.length) return null;
    return (
      <section className="ds-panel" aria-label={s.title || 'Questions'} data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-faq">
        {title}
        <div className="ds-faq">{s.items.map((it, i) => <details key={`${i}-${it.title}`} className="ds-q"><summary>{it.title || 'Question'}</summary>{paras(it.body).map((p) => <p key={p} className="ds-muted">{p}</p>)}</details>)}</div>
      </section>
    );
  }
  if (s.type === 'info') {
    if (!s.body) return null;
    return <section className="ds-panel" aria-label={s.title || 'Info'} data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-info">{title}{paras(s.body).map((p) => <p key={p} className="ds-prose">{p}</p>)}</section>;
  }
  if (s.type === 'source') {
    if (!ctx.detailsNode) return null;
    return <div className="ds-source" data-design-layer={ctx.preview?ctx.design.sections.indexOf(s):undefined} data-testid="ds-source">{ctx.detailsNode}</div>;
  }
  return null;
}

const SIDE = new Set(['faq', 'info', 'source']);

export default function DesignedSite({ site = {}, design: rawDesign, kicker = '', chips = [], statsNode = null, actions = [], renderActionBody = null, detailsNode = null, preview = false, evidence = null, previewStage, previewRedeem, viewport = 'desktop', top = null, below = null, emptyActions = '', openFirst = true }) {
  const design = normalizeDesign(rawDesign);
  const st = design.style;
  const preset = pagePalette(st);
  const vars = designVars(design);
  const veilAlpha = st.background ? 1 : preset.light ? Math.max(0.9, Number(vars['--ds-veil'])) : Number(vars['--ds-veil']);
  const style = { ...vars, '--ds-veil-bg': hexToRgba(preset.bg, veilAlpha), '--ds-veil-top': hexToRgba(preset.bg, Math.min(1, veilAlpha + 0.18)) };
  for (const key of ['titleSize','phoneSize','gap','corners','inset','bodySize','phoneInset','measure']) {
    if (st[key]!=null) style['--studio-'+key] = st[key]+'px';
  }
  if (st.weight) style['--studio-weight']=st.weight;
  const on = design.sections.filter((s) => s.on);
  const notices = on.filter((s) => s.type === 'notice');
  const rest = on.filter((s) => s.type !== 'notice');
  const split = st.layout === 'split';
  const main = split ? rest.filter((s) => !SIDE.has(s.type)) : rest;
  const side = split ? rest.filter((s) => SIDE.has(s.type)) : [];
  const ctx = { preview, evidence, previewStage, previewRedeem, chips, statsNode, actions, renderActionBody, detailsNode, design, emptyActions, openFirst };
  const name = site.name || 'Covenant';
  return (
    <div
      data-measure={st.measure} data-weight={st.weight} data-copy={st.bodySize}
      data-text-align={st.textAlign} data-phone-inset={st.phoneInset}
      data-align={st.align} data-motion={st.motion}
      data-spacing={st.gap!=null||st.corners!=null||st.inset!=null?'custom':undefined}
      data-heading={st.titleSize!=null||st.phoneSize!=null?'custom':undefined}
      className={`ds-site cs-site cx-site${preview ? ' ds-preview' : ''}`}
      data-testid={preview ? 'ds-preview-site' : 'ds-live-site'}
      data-layout={st.layout}
      data-surface={st.surface}
      data-font={st.font}
      data-buttons={st.buttons}
      data-light={preset.light ? '1' : undefined}
      data-viewport={preview ? viewport : undefined}
      data-preset={preset.id}
      style={style}
    >
      <div className="ds-veil" aria-hidden="true" />
      {top}
      <div className="ds-wrap">
        <header className="ds-hero">
          <p className="ds-eyebrow">{design.eyebrow || kicker || `${name} on Kaspa`}</p>
          <h1 className="ds-title" data-title-plain="1">{name}</h1>
          {site.subtitle ? <p className="ds-sub">{site.subtitle}</p> : null}
          {site.description ? paras(site.description).map((p) => <p key={p} className="ds-lede">{p}</p>) : null}
          {design.links.length ? <nav className="ds-links" aria-label="Links">{design.links.map((l) => <a key={l.url} className="ds-link" href={l.url} target="_blank" rel="noopener noreferrer nofollow">{l.label}</a>)}</nav> : null}
        </header>
        {notices.map((s, i) => <Section key={`n${i}`} s={s} ctx={ctx} />)}
        <div className="ds-body">
          <div className="ds-main">{main.map((s, i) => <Section key={`${s.type}${i}`} s={s} ctx={ctx} />)}</div>
          {side.length ? <aside className="ds-side">{side.map((s, i) => <Section key={`${s.type}${i}`} s={s} ctx={ctx} />)}</aside> : null}
        </div>
        {below}
        {design.footer || design.links.length ? (
          <footer className="ds-footer">
            {design.footer ? <p>{design.footer}</p> : null}
            {design.links.length ? <div className="ds-links">{design.links.map((l) => <a key={l.url} className="ds-link ds-link-quiet" href={l.url} target="_blank" rel="noopener noreferrer nofollow">{l.label}</a>)}</div> : null}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
