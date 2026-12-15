// navActive.js (owner t234). Which top nav item is lit for a path. One table for desktop and the
// mobile drawer, so direct loads, clicks, back and forward, and sub routes all agree. There is no
// Claim item (owner t238u): /claim redirects to Build's claim section.
const SECTIONS = [
  ['build', [/^\/sandbox(\/|$)/, /^\/claim(\/|$)/, /^\/build(\/|$)/, /^\/studio\/?$/, /^\/studio\/publish(\/|$)/, /^\/studio\/games(\/|$)/, /^\/composer(\/|$)/, /^\/zk-studio(\/|$)/, /^\/zk(\/|$)/, /^\/covenant\/[^/]+\/studio(\/|$)/]],
  ['pricing', [/^\/pricing(\/|$)/, /^\/premium(\/|$)/, /^\/paid-builder(\/|$)/]],
  ['explore', [/^\/$/, /^\/explore(\/|$)/, /^\/studio\/c(\/|$)/, /^\/c(\/|$)/, /^\/studio\/s\//, /^\/studio\/p\//, /^\/covenant(\/|$)/, /^\/address\//]],
];

export function navSection(pathname = '/') {
  const p = String(pathname || '/');
  for (const [key, res] of SECTIONS) if (res.some((re) => re.test(p))) return key;
  return '';
}
