import { explorePageKey, matchesExploreId } from './explorePageKey.js';
import { readStudioConfigByAlias, studioConfigAliases } from './studioConfigAlias.js';
import { apiUrl } from './apiBase';
import { covenantDisplayName } from './covenantName.js';
import { balanceStatusLabel } from './eventLifecycle.js';

const loadPuckRenderer = () => Promise.all([import('@measured/puck'), import('./puckConfig.jsx')]);

function inertPreviewFallback(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/\s*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*$/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<meta\b(?=[^>]*\bhttp-equiv\s*=)[^>]*>/gi, '')
    .replace(/\s+on[a-z][\w:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

/**
 * Catalogue cards are inert pictures of published pages. Their iframe deliberately has an
 * empty sandbox, so scripts cannot run, but leaving executable markup in srcDoc still makes the
 * browser try (and noisily refuse) it. Parse the creator document while it is detached, remove
 * scripts, automatic navigation, base-URL overrides, and inline handlers, then serialize the
 * inert result. The empty iframe sandbox remains the security boundary.
 */
export function inertCreatorPreviewHtml(html) {
  const source = String(html || '');
  if (typeof DOMParser !== 'function') return inertPreviewFallback(source);

  const parsed = new DOMParser().parseFromString(source, 'text/html');
  parsed.querySelectorAll('script, base, meta[http-equiv]').forEach((node) => node.remove());
  parsed.querySelectorAll('*').forEach((element) => {
    Array.from(element.attributes).forEach((attribute) => {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
    });
  });
  return `<!doctype html>${parsed.documentElement.outerHTML}`;
}

// A config belongs to a transaction; the indexed covenant record may include an output suffix.
// Keep the full id for the covenant read and use the bare id for its published Studio config.
export async function loadCreatorSitePreview(covenantId, {
  previewHtml,
  request,
  live: liveIn,
  loadPuck = loadPuckRenderer,
} = {}) {
  if (!covenantId) return { state: 'empty', doc: null };
  if (typeof previewHtml === 'string' && previewHtml.trim().charAt(0) === '{') {
    try {
      const data = JSON.parse(previewHtml);
      if (data && Array.isArray(data.content) && data.content.length > 0) {
        let puckMod;
        let cfgMod;
        try {
          [puckMod, cfgMod] = await loadPuck();
        } catch {
          return { state: 'failed', doc: null };
        }
        return {
          state: 'ready',
          doc: {
            kind: 'puck',
            data,
            Render: puckMod.Render,
            config: cfgMod.default || cfgMod.puckConfig,
            live: {
              name: '',
              network: 'mainnet',
              status: '',
              total_locked: '',
              amount_kaspa: 0,
              pool_yes: '',
              pool_no: '',
              enforcement_reality: 'hybrid',
              actions: [],
              loading: false,
              ...(liveIn && typeof liveIn === 'object' ? liveIn : {}),
            },
          },
        };
      }
    } catch { /* fall through to HTML */ }
  }
  if (typeof previewHtml === 'string' && previewHtml.length > 10) {
    return { state: 'ready', doc: { kind: 'html', html: inertCreatorPreviewHtml(previewHtml) } };
  }
  if (String(covenantId).startsWith('market:')) {
    return { state: 'empty', doc: null };
  }
  const requested = explorePageKey(covenantId);
  if (!requested && /^[a-f0-9]{64}:/i.test(covenantId)) return { state: 'empty', doc: null };
  const detail = await request(apiUrl(`/covenants/${encodeURIComponent(covenantId)}`), 6000);
  const cov = detail?.covenant || {};
  if (detail?.covenant && requested && !matchesExploreId(cov, covenantId)) {
    return { state: 'empty', doc: null };
  }
  const puck = cov.custom_ui_config && cov.custom_ui_config.puck_data;
  if (puck && Array.isArray(puck.content) && puck.content.length > 0) {
    const [puckMod, cfgMod] = await loadPuck();
    const amount = Number(cov.amount_kaspa) || 0;
    return {
      state: 'ready',
      doc: {
        kind: 'puck', data: puck, Render: puckMod.Render, config: cfgMod.default || cfgMod.puckConfig,
        live: {
          name: covenantDisplayName(cov), network: cov.network || 'mainnet',
          status: balanceStatusLabel(cov, cov.funding_state),
          amount_kaspa: amount, total_locked: `${amount.toLocaleString()} KAS`,
          enforcement_reality: cov.enforcement_reality || '', actions: [], loading: false,
        },
      },
    };
  }
  let html = cov.custom_ui_source === 'creator' ? String(cov.custom_ui_html || '') : '';
  if (html.length <= 10) {
    const key = explorePageKey(cov.tx_id, cov.outpoint_index);
    const configId = key?.key.includes(':') ? key.key : covenantId;
    const saved = await readStudioConfigByAlias(configId, path => request(apiUrl(path), 4000), studioConfigAliases([cov]));
    html = String(saved?.ui_html || saved?.config?.custom_ui_html || saved?.config?.custom_ui_code || '');
  }
  if (html.length > 10) return { state: 'ready', doc: { kind: 'html', html: inertCreatorPreviewHtml(html) } };
  return { state: 'empty', doc: null };
}
