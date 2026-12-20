// check-no-standalone.mjs. No creator site, project page or chosen path
// ever stands on its own, and creator events are never listed outside Explore's one events list.
// Run on every publish by check-no-premade.mjs and in vitest (noStandaloneGate.test.js).
//   1. Only the Covex event page frames creator UI (/site-bundle/); nothing else references it.
// 2. /studio/p/:key is a redirect only. There is no Claim page: /claim only
//      redirects to Build's claim section, and Deploy has no claim option of its own.
// 3. Explore has no separate creator block: creator rows go through sortPublicEvents with the rest.
//   4. No frontend call to the retired site endpoints, and no Studio wording for a free site.
//   5. Studio offers no field that picks a path, a slot, a position or a listing switch.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const SRC = join(ROOT, 'src');

// cardFrame.js (runtime stream G5, 2026-12-10): a code card loads scripts, images and fonts of its
// own event's live bundle ({{site}}) into the sealed card frame. HTML of a bundle is still refused
// outside the event page frame by the backend (frame_request_ok), so no creator page shows there.
export const FRAME_ALLOW = ['src/sites/CreatorEventPage.jsx', 'src/lib/platform/cardFrame.js'];
const RETIRED = ['/platform/site-digest', '/site/live', 'uploadSiteChunked', 'setLiveSite', 'uploadSite('];
const STUDIO_DENY = [/Upload a site/i, /Your projects/i, /Show on Explore/i, /Publish a project/i, /project page/i, /standalone/i];
const STUDIO_FIELD_DENY = [/\b(slot|position|custom path|url path|choose (a|the) (url|path))\b/i, /checked=\{meta\.listed\}/];

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === '__tests__' || n.startsWith('.')) continue;
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(jsx?|mjs)$/.test(n) && !/\.(bak|before|orig)/.test(n)) out.push(p);
  }
  return out;
}

export function checkNoStandalone(root = ROOT) {
  const problems = [];
  const src = join(root, 'src');
  const rel = (p) => relative(root, p).split('\\').join('/');
  const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '');
  for (const f of walk(src)) {
    const r = rel(f);
    const t = readFileSync(f, 'utf8');
    if (/site-bundle\//.test(t) && !FRAME_ALLOW.includes(r)) problems.push(`${r} references creator UI bundles outside the event page frame`);
    for (const x of RETIRED) if (t.includes(x)) problems.push(`${r} still uses the retired ${x}`);
  }
  const project = read('src/sites/ProjectSite.jsx');
  if (!/<Navigate\b/.test(project) || /<iframe\b|site-bundle|dangerouslySetInnerHTML/.test(project)) problems.push('src/sites/ProjectSite.jsx must only redirect to the event page');
  const page = read('src/sites/CreatorEventPage.jsx');
  const sandbox = (page.match(/const SANDBOX\s*=\s*'([^']*)'/) || [])[1] || '';
  if (!/sandbox=\{SANDBOX\}/.test(page) || !/^allow-scripts\b/.test(sandbox) || /allow-same-origin|allow-top-navigation|allow-popups-to-escape/.test(sandbox)) problems.push('CreatorEventPage.jsx must frame the creator UI in the sandbox (allow-scripts, no same origin, no top navigation)');
  const app = read('src/App.jsx');
  if (/<StudioPublish start=|ClaimCovenant|ClaimOrPublish/.test(app)) problems.push('App.jsx still mounts a Claim page; claiming lives in Build');
  if (!/<Route path="\/claim" element=\{<ClaimToBuild \/>\} \/>/.test(app)) problems.push('App.jsx: /claim must only redirect to Build\'s claim section');
  if (/<NavLink to="\/claim"/.test(app)) problems.push('App.jsx: the nav still has a Claim item');
  if (existsSync(join(root, 'src/pages/ClaimCovenant.jsx'))) problems.push('src/pages/ClaimCovenant.jsx: the Claim page must be gone');
  const sandboxPage = read('src/pages/Sandbox.jsx');
  if (!/<BuildClaim\b/.test(sandboxPage)) problems.push('Sandbox.jsx: Build must hold the claim section (BuildClaim)');
  const explorer = read('src/pages/Explorer.jsx');
  if (/ProjectCards|ClaimedExploreCards/.test(explorer)) problems.push('Explorer.jsx renders a separate creator block');
  if (!/sortPublicEvents\(\s*\[[^\]]*\.\.\.creatorEventRows[^\]]*\]/.test(explorer)) problems.push('Explorer.jsx: creator events must be sorted in the one events list with every other row');
  const studio = read('src/pages/StudioPublish.jsx');
  for (const re of STUDIO_DENY) if (re.test(studio)) problems.push(`StudioPublish.jsx says ${re}`);
  const studioCode = studio.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const re of STUDIO_FIELD_DENY) if (re.test(studioCode)) problems.push(`StudioPublish.jsx offers a field matching ${re}`);
  if (!/onClick=\{deploy\}[^\n]*Publish update/.test(studio) || /fundRootCoin|planRoot/.test(studio)) problems.push('StudioPublish.jsx must only publish updates to funded events');
  if (/Claim an existing covenant|ClaimCovenant|start === 'claim'/.test(studio)) problems.push('StudioPublish.jsx must not offer its own claim option; claiming lives in Build');
  const wb = read('src/lib/platform/workbench.js');
  if (!/listed: true,/.test(wb)) problems.push('workbench.buildRecord must always list a deployed event');
  return { problems };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { problems } = checkNoStandalone();
  if (problems.length) { console.error(`check-no-standalone: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`); process.exit(1); }
  console.log('check-no-standalone: ok');
}
