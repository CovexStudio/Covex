import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// THE "OPEN GRAPH PREVIEW" TAB SHOWED CREATORS A CARD THEIR AUDIENCE COULD NEVER RECEIVE.
//
// ShareEmbedModal's third tab draws a per-covenant unfurl card, badge included, and captions
// it "How this covenant unfurls on social and chat". What the site actually served for
// /covenant/<id> was the app shell, whose only meta tags are the site-wide defaults baked into
// frontend/index.html. Measured 2026-08-16 with the request an unfurler really sends:
//
//   curl -A 'Twitterbot/1.0' 'https://covex.studio/covenant/0d7d399c1553...?network=mainnet'
//     -> og:title "Covex: The Covenant Explorer and Studio for Kaspa"
//        og:url   "https://covex.studio/"          (the homepage, not the covenant)
//        og:image "https://covex.studio/og-cover.png"
//
// no covenant type, no enforcement label, nothing per-covenant at all. Plain curl returned the
// same bytes, so this was not one fetcher misbehaving.
//
// The backend has built the per-covenant document all along (GET /og/covenant/:id in
// backend/src/main.rs), and both frontend/index.html and components/RouteMeta.jsx state as fact
// that "nginx routes bot User-Agents there". Nothing in deploy/nginx-covex-site.conf ever did:
// /covenant/ fell through to `location /` and was answered with the shell like any other route.
// RouteMeta cannot cover for that, because no unfurler runs the SPA's JavaScript. The edge is
// the only place this can be answered, so the edge config is what this file grades.
//
// It grades it by SIMULATING the routing: the real user-agent regex is run against the real
// strings these fetchers send, and the rewrite plus proxy_pass are applied to a request URI to
// see which upstream path a covenant link would actually reach. A test that looked for a
// hostname in the file would pass on a config that routes nothing.

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// Comments are dropped line by line before any brace counting, exactly as
// scripts/check-www-api-no-redirect.sh reads this same file: its prose contains braces, and no
// directive value in it contains a '#'.
const CONF = read('../../../../deploy/nginx-covex-site.conf')
  .split('\n')
  .map((line) => line.replace(/#.*$/, ''))
  .join('\n');
const MODAL = read('../ShareEmbedModal.jsx');
const BACKEND_ROUTES = read('../../../../backend/src/main.rs');

/** Every `<header> { ... }` block at the top level of `src`, with its header text. */
function blocks(src) {
  const out = [];
  let depth = 0;
  let openIdx = -1;
  let headerStart = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') {
      if (depth === 0) openIdx = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        out.push({
          header: src.slice(headerStart, openIdx).trim().split('\n').pop().trim(),
          body: src.slice(openIdx + 1, i),
        });
        headerStart = i + 1;
      }
    }
  }
  return out;
}

const TOP = blocks(CONF);
const APEX = TOP.find(
  (b) =>
    b.header === 'server' &&
    /server_name\s+covex\.studio\s*;/.test(b.body) &&
    /listen\s+443/.test(b.body)
);
const APEX_BLOCKS = APEX ? blocks(APEX.body) : [];
const locationNamed = (list, re) => list.find((b) => re.test(b.header));

// The user-agent classifier. nginx reads map rows in order and falls back to `default`; "" and
// "0" are its two false values, everything else is true.
const UA_MAP = TOP.find((b) => /^map\s+\$http_user_agent\s+\$\w+$/.test(b.header));
const UA_VAR = UA_MAP ? UA_MAP.header.split(/\s+/)[2] : '';
const UA_ROWS = (UA_MAP ? UA_MAP.body : '')
  .split('\n')
  .map((l) => l.trim())
  .map((l) => /^"(~\*?)([^"]*)"\s+(\S+)\s*;$/.exec(l))
  .filter(Boolean)
  .map(([, tilde, pattern, value]) => ({ re: new RegExp(pattern, tilde === '~*' ? 'i' : ''), value }));
const UA_DEFAULT = /(^|\n)\s*default\s+(\S+)\s*;/.exec(UA_MAP ? UA_MAP.body : '');

function routedToUnfurl(ua) {
  const row = UA_ROWS.find((r) => r.re.test(ua));
  const value = row ? row.value : UA_DEFAULT && UA_DEFAULT[2];
  return Boolean(value) && value !== '0' && value !== '""';
}

// What a link pasted into a feed or a chat is fetched by. Real strings, as sent.
const UNFURLERS = [
  ['X / Twitter', 'Twitterbot/1.0'],
  ['Facebook', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'],
  ['Slack', 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'],
  ['Discord', 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'],
  ['Telegram', 'TelegramBot (like TwitterBot)'],
  ['WhatsApp', 'WhatsApp/2.23.20.0 A'],
  ['LinkedIn', 'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)'],
];

// Who must keep getting the app shell. Googlebot is in this list on purpose: it runs the SPA
// and gets RouteMeta.jsx's per-route tags, and handing a search engine a different document
// than a reader sees is cloaking.
const NOT_UNFURLERS = [
  [
    'a reader in Chrome',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
  ],
  [
    'a reader on iOS Safari',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  ],
  ['Googlebot, which runs the SPA', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'],
];

const SAMPLE_ID = '0d7d399c1553aa9f1e0b6c2d4a7f8e3b5c1d9a2f4e6b8c0d2a4f6e8b0c2d4a6f:0';

describe('the edge answers a covenant link with the per-covenant Open Graph document', () => {
  it('parses the apex TLS server block and the user-agent map out of the edge config', () => {
    // Non-vacuity first: everything below reads these two, and a check that graded an empty
    // set is not a pass (AGENTS.md rule 7).
    expect(APEX, 'no TLS server block for covex.studio in deploy/nginx-covex-site.conf').toBeTruthy();
    expect(UA_MAP, 'no $http_user_agent map, so nothing classifies an unfurler at the edge').toBeTruthy();
    expect(UA_ROWS.length, 'the user-agent map matches no pattern at all').toBeGreaterThan(0);
  });

  for (const [who, ua] of UNFURLERS) {
    it(`routes ${who} to the covenant's own unfurl document`, () => {
      expect(routedToUnfurl(ua), `${ua} still gets the site-wide shell`).toBe(true);
    });
  }

  for (const [who, ua] of NOT_UNFURLERS) {
    it(`leaves ${who} on the app shell`, () => {
      expect(routedToUnfurl(ua), `${ua} would be served the unfurl stub instead of the SPA`).toBe(false);
    });
  }

  it('hands a matched request to the backend route that builds the document', () => {
    const covenantLoc = locationNamed(APEX_BLOCKS, /^location\s+(\^~\s+)?\/covenant\/$/);
    expect(covenantLoc, 'no location for /covenant/, so it falls through to the app shell').toBeTruthy();

    const branch = blocks(covenantLoc.body).find((b) => b.header.includes(UA_VAR));
    expect(branch, `nothing in location /covenant/ branches on ${UA_VAR}`).toBeTruthy();

    const rewrite = /rewrite\s+(\S+)\s+(\/\S+)\s+last\s*;/.exec(branch.body);
    expect(rewrite, 'the unfurler branch does not hand the request anywhere').toBeTruthy();
    const [, from, to] = rewrite;

    // Walk the request the way nginx does: rewrite, re-match the location, then let
    // proxy_pass swap that location's prefix for the upstream one.
    const rewritten = `/covenant/${SAMPLE_ID}`.replace(new RegExp(from), to);
    const prefix = to.split('$')[0];
    expect(rewritten.startsWith(prefix)).toBe(true);

    const unfurlLoc = locationNamed(APEX_BLOCKS, new RegExp(`^location\\s+(\\^~\\s+)?${prefix}$`));
    expect(unfurlLoc, `the rewrite targets ${prefix}, which no location serves`).toBeTruthy();

    const proxy = /proxy_pass\s+(\S+?)\s*;/.exec(unfurlLoc.body);
    expect(proxy, `${prefix} does not proxy anywhere`).toBeTruthy();
    const upstream = new URL(proxy[1]);
    expect(`${upstream.protocol}//${upstream.host}`).toBe('http://127.0.0.1:3006');

    const path = upstream.pathname + rewritten.slice(prefix.length);
    expect(path, 'a covenant link would reach the wrong backend path').toBe(`/og/covenant/${SAMPLE_ID}`);
    // and that path is a route the backend actually registers.
    expect(BACKEND_ROUTES).toContain('.route("/og/covenant/:covenant_id"');
  });

  it('keeps that unfurl path off the public URL space', () => {
    // The SPA route stays the one link anyone shares. Without `internal` the rewrite target is
    // a second public URL for the same covenant, and what it serves is a redirect stub.
    const covenantLoc = locationNamed(APEX_BLOCKS, /^location\s+(\^~\s+)?\/covenant\/$/);
    const branch = blocks(covenantLoc.body).find((b) => b.header.includes(UA_VAR));
    const prefix = /rewrite\s+\S+\s+(\/\S+)\s+last\s*;/.exec(branch.body)[1].split('$')[0];
    const unfurlLoc = locationNamed(APEX_BLOCKS, new RegExp(`^location\\s+(\\^~\\s+)?${prefix}$`));
    expect(/(^|\n)\s*internal\s*;/.test(unfurlLoc.body)).toBe(true);
  });
});

describe('a reader still gets exactly the app shell they got before', () => {
  const lines = (body, re) =>
    body
      .split('\n')
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .filter((l) => re.test(l))
      .sort();

  it('serves /covenant/ with the same try_files and the same headers as location /', () => {
    const covenantLoc = locationNamed(APEX_BLOCKS, /^location\s+(\^~\s+)?\/covenant\/$/);
    const rootLoc = locationNamed(APEX_BLOCKS, /^location\s+\/$/);
    expect(covenantLoc && rootLoc).toBeTruthy();

    // Same fallback chain: a real file, a nested static page, then the shell.
    expect(lines(covenantLoc.body, /^try_files\b/)).toEqual(lines(rootLoc.body, /^try_files\b/));
    // Same security headers. A location that sets one add_header inherits none of the
    // server-level set, so a new location is exactly how a CSP goes missing on one path.
    expect(lines(covenantLoc.body, /^add_header\b/)).toEqual(lines(rootLoc.body, /^add_header\b/));
  });
});

describe('the claim the edge routing backs', () => {
  it('the Share dialog still tells creators this is how the covenant unfurls', () => {
    // If this ever goes red, read it as the promise moving rather than the routing being
    // unnecessary: the tab is the surface that made the missing document a broken promise.
    expect(MODAL).toContain('How this covenant unfurls on social and chat');
  });
});
