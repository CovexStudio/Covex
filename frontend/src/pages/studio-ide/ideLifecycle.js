// These are author-selected design scenarios. They never enter the wallet,
// bridge, contract state or project metadata.
export const SCENES = Object.freeze({
  draft: ['Draft', 'Unpublished design', 'Review the interface before publishing.'],
  pending: ['Pending confirmation', 'Checking the funding output', 'Explain how to check the transaction while indexing catches up.'],
  upcoming: ['Upcoming', 'Before opening', 'Describe when participation begins.'],
  waiting: ['Awaiting participants', 'Waiting for participants', 'Describe how to join and what happens next.'],
  active: ['Active', 'Available actions', 'Explain whose action is needed and when.'],
  signature: ['Awaiting signature', 'Review the request', 'Describe what the signer must verify.'],
  oracle: ['Awaiting oracle', 'Waiting for evidence', 'Explain the source, timing and fallback conditions.'],
  settling: ['Awaiting settlement', 'Settlement in progress', 'Explain what evidence or confirmation is needed.'],
  completed: ['Resolved', 'Review the result', 'Show how to verify the outcome.'],
  claimable: ['Claimable', 'Claim conditions', 'Describe the proof required to claim.'],
  claimed: ['Claimed', 'Claim received', 'Show where to inspect the claim transaction.'],
  expired: ['Expired', 'Deadline reached', 'Explain which options remain after expiry.'],
  refund: ['Refundable', 'Refund instructions', 'Describe who can request a refund and how to verify eligibility.'],
  refunded: ['Refunded', 'Refund received', 'Show where to inspect the refund transaction.'],
  cancelled: ['Cancelled', 'Event cancelled', 'Explain any remaining spending conditions.'],
  error: ['Error', 'Unable to continue', 'Explain how to check the last transaction before retrying.'],
});
const colors = { mint: '#55dfc8', neutral: '#b5c3cf', amber: '#f1bf79' };
const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const decode = text => text.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function markers(scene) {
  if (!Object.hasOwn(SCENES, scene)) throw new Error('Choose a preview screen.');
  return ['<!-- covex-screen ' + scene + ' -->', '<!-- /covex-screen ' + scene + ' -->'];
}

export function screenBlock(scene, { title, message, tone }) {
  const [start, end] = markers(scene);
  if (!Object.hasOwn(colors, tone)) throw new Error('Choose a screen accent.');
  return [start,
    '<template data-covex-screen="' + scene + '">',
    '<section data-covex-screen="' + scene + '" data-tone="' + tone + '" style="border-inline-start:3px solid ' + colors[tone] + ';padding:16px;margin-block:16px;overflow-wrap:anywhere">',
    '  <h2>' + escape(title) + '</h2>', '  <p>' + escape(message) + '</p>', '</section>', '</template>', end].join('\n');
}

export function readScreen(html, scene) {
  const [start, end] = markers(scene);
  const a = html.indexOf(start), b = html.indexOf(end);
  if (a < 0 && b < 0) return { title: SCENES[scene][1], message: SCENES[scene][2], tone: 'mint', saved: false };
  if (a >= 0 && b > a && a === html.lastIndexOf(start) && b === html.lastIndexOf(end)) {
    const raw = html.slice(a, b + end.length);
    const match = raw.match(/data-tone="(mint|neutral|amber)"[^>]*>\n {2}<h2>([^<]*)<\/h2>\n {2}<p>([^<]*)<\/p>/);
    if (match) {
      const current = { title: decode(match[2]), message: decode(match[3]), tone: match[1], saved: true };
      if (screenBlock(scene, current) === raw) return current;
    }
  }
  return { conflict: true };
}

export function setScreen(html, scene, next) {
  const current = readScreen(html, scene);
  if (current.conflict) throw new Error('This screen has custom markup. Edit it directly in index.html.');
  if (current.saved) return html.replace(screenBlock(scene, current), () => next ? screenBlock(scene, next) : '');
  if (!next) return html;
  const block = screenBlock(scene, next);
  if (/<body\b[^>]*>/i.test(html)) return html.replace(/<body\b[^>]*>/i, tag => tag + '\n' + block);
  return block + '\n' + html;
}

export function staticLook(files, scene = '', localPage = '') {
  // A local preview may embed project media. Bound repeated references
  // separately from the input size so a tiny file cannot multiply a large asset.
  let remaining = 20 * 1024 * 1024;
  function media(ref, base) {
    const path = resolveLocalPath(ref, base, files);
    if (!path || !Object.hasOwn(LOCAL_MIME,path.split('.').pop().toLowerCase())) return '';
    const size = files[path]?.bytes?.length ?? (files[path]?.text?.length ?? 0)*3;
    if (!size || size > remaining) return '';
    remaining -= size;
    return fileDataUrl(path, files[path]);
  }
  let html = files['index.html']?.text;
  if (!html) return '';
  if (scene) {
    const current = readScreen(html, scene);
    if (!current.conflict) {
      if (!current.saved) html = setScreen(html, scene, current);
      // Authored sections are inert templates, even when the site's CSS
      // overrides [hidden]. Only materialize the selected local preview.
      const block = screenBlock(scene, current);
      const section = block.slice(block.indexOf('<section'), block.indexOf('</template>'));
      html = html.replace(block, () => section);
    }
  }
  let out = String(html).replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, '');
  out = out.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, tag => {
    const ref = tag.match(/href=["']?([^"'\s>]+)/i)?.[1];
    const p = localPage ? resolveLocalPath(ref, localPage, files) : ref?.replace(/^\.?\//, '');
    let css = p && files[p]?.text;
    if (css == null || css.length > remaining) return '';
    remaining -= css.length;
    if (localPage) css = String(css).replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (original, _, url) => {
      const data = media(url,p);
      return data ? 'url("' + data + '")' : original;
    });
    return '<style>' + String(css).replace(/<\/style/gi, '<\\/style') + '</style>';
  });
  if (localPage) {
    out = out.replace(/(<(?:img|source)\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (_, before, ref, after) =>
      before + (media(ref,localPage) || 'data:,') + after);
  }
  const visibility = scene ? '<style>:where(body){font:16px/1.6 system-ui,sans-serif}:where(h2){line-height:1.3}[data-covex-screen]{display:none!important}[data-covex-screen="' + scene + '"]{display:block!important}</style>' : '';
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'; form-action \'none\'">' + visibility + out;
}

const LOCAL_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
};

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function resolveLocalPath(ref, fromPath, files) {
  const r = String(ref || '').trim().split('#')[0].split('?')[0];
  if (!r || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(r)) return '';
  const parts = r.startsWith('/') ? [] : String(fromPath || '').split('/').slice(0, -1);
  for (const seg of r.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  const p = parts.join('/');
  return files && Object.prototype.hasOwnProperty.call(files, p) ? p : '';
}

function fileDataUrl(path, entry) {
  const ext = String(path || '').split('.').pop().toLowerCase();
  const mime = LOCAL_MIME[ext] || 'application/octet-stream';
  const bytes = entry?.bytes instanceof Uint8Array
    ? entry.bytes
    : new TextEncoder().encode(typeof entry?.text === 'string' ? entry.text : '');
  return 'data:' + mime + ';base64,' + bytesToB64(bytes);
}

function inlineLocalCssUrls(css, cssPath, files) {
  return String(css).replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, _q, ref) => {
    const p = resolveLocalPath(ref, cssPath, files);
    return p ? 'url("' + fileDataUrl(p, files[p]) + '")' : m;
  });
}

const scriptTags = () => /<script\b([^>]*?\s)src\s*=\s*["']?([^"'\s>]+)["']?([^>]*)>\s*<\/script\s*>/gi;
const isSdk = src => /^\/?site-sdk\/v1\.js(?:[?#]|$)/.test(src);

export function requiresStudioSdk(html) {
  for (const match of String(html || '').matchAll(scriptTags())) {
    if (isSdk(match[2])) return true;
  }
  return false;
}

/** Build an isolated srcDoc document that runs the page scripts inside sandbox="allow-scripts allow-forms allow-pointer-lock". */
export function liveLocalLook(files, page = 'index.html', origin = '', sdkCode = '', cid = '') {
  const target = files?.[page]?.text != null ? page : 'index.html';
  const html = files?.[target]?.text;
  if (!html) return '';
  const safeOrigin = /^https?:\/\//i.test(String(origin || '')) ? String(origin).replace(/\/+$/, '') : '';
  let out = String(html).replace(/<meta\b[^>]*http-equiv[^>]*>/gi, '');
  out = out.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = tag.match(/href=["']?([^"'\s>]+)/i)?.[1] || '';
    const p = resolveLocalPath(href, target, files);
    const css = p && files[p]?.text;
    if (css == null) return '';
    return '<style>' + inlineLocalCssUrls(css, p, files).replace(/<\/style/gi, '<\\/style') + '</style>';
  });
  out = out.replace(scriptTags(), (tag, pre, src, post) => {
    if (isSdk(src)) {
      if (sdkCode) return '<script>' + String(sdkCode).replace(/<\/script/gi, '<\\/script') + '</script>';
      if (safeOrigin) return '<script' + pre + 'src="' + safeOrigin + '/site-sdk/v1.js"' + post + '></script>';
      return '';
    }
    const p = resolveLocalPath(src, target, files);
    if (p && typeof files[p]?.text === 'string') {
      const isMod = /\btype\s*=\s*["']?module["']?/i.test(pre + ' ' + post);
      return '<script' + (isMod ? ' type="module"' : '') + '>' + files[p].text.replace(/<\/script/gi, '<\\/script') + '</script>';
    }
    return '';
  });
  out = out.replace(/(<(?:img|source)\b[^>]*\bsrc=["'])([^"']+)(["'])/gi, (m, pre, src, post) => {
    const p = resolveLocalPath(src, target, files);
    return p ? pre + fileDataUrl(p, files[p]) + post : m;
  });
  const hashBoot = cid
    ? '<script>try{if(!location.hash)location.hash="#covenant=' + String(cid).replace(/[^0-9a-f]/gi, '') + '";}catch(e){}</script>'
    : '';
  const scriptSrc = safeOrigin ? "'unsafe-inline' " + safeOrigin : "'unsafe-inline'";
  const csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src " + scriptSrc + "; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'\">";
  if (/<head\b[^>]*>/i.test(out)) return out.replace(/<head\b[^>]*>/i, (tag) => tag + csp + hashBoot);
  return '<!doctype html>' + csp + hashBoot + out;
}
