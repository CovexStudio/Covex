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
    const match = raw.match(/data-tone="(mint|neutral|amber)"[^>]*>\n  <h2>([^<]*)<\/h2>\n  <p>([^<]*)<\/p>/);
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

export function staticLook(files, scene = '') {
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
    const p = tag.match(/href=["']?([^"'\s>]+)/i)?.[1]?.replace(/^\.?\//, '');
    const css = p && files[p]?.text;
    return css == null ? '' : '<style>' + String(css).replace(/<\/style/gi, '<\\/style') + '</style>';
  });
  const visibility = scene ? '<style>:where(body){font:16px/1.6 system-ui,sans-serif}:where(h2){line-height:1.3}[data-covex-screen]{display:none!important}[data-covex-screen="' + scene + '"]{display:block!important}</style>' : '';
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'; form-action \'none\'">' + visibility + out;
}
