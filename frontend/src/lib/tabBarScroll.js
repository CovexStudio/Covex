// tabBarScroll.js - keeps the active tab of a sideways scrolling tab bar fully visible (grokbot3, owner pt147u).
//
// On a 390px phone an event with six tabs is a few pixels wider than the screen, so the bar scrolls
// sideways. The active tab (Details from a #details link, or any tab the visitor picks) must never sit
// half past the edge. This moves only the bar, never the page, and marks which edge still has more tabs
// so the CSS can fade it.

const EDGE_PAD = 20;

/** Scroll `bar` sideways so its active tab is fully inside with a little air on both sides. Returns true when it moved. */
export function revealActiveTab(bar, activeSelector = '.cs-tab-on') {
  if (!bar || bar.scrollWidth <= bar.clientWidth + 1) return false;
  const on = bar.querySelector(activeSelector);
  if (!on) return false;
  const b = bar.getBoundingClientRect();
  const t = on.getBoundingClientRect();
  const left = t.left - b.left + bar.scrollLeft;
  const right = left + t.width;
  const max = bar.scrollWidth - bar.clientWidth;
  let next = bar.scrollLeft;
  if (left - EDGE_PAD < next) next = left - EDGE_PAD;
  else if (right + EDGE_PAD > next + bar.clientWidth) next = right + EDGE_PAD - bar.clientWidth;
  next = Math.max(0, Math.min(max, Math.round(next)));
  if (next === Math.round(bar.scrollLeft)) return false;
  bar.scrollLeft = next;
  return true;
}

/** Writes data-more-left and data-more-right on the bar so the edge that still hides tabs can fade. */
export function markTabBarOverflow(bar) {
  if (!bar) return;
  const over = bar.scrollWidth > bar.clientWidth + 1;
  const left = over && bar.scrollLeft > 1;
  const right = over && bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 1;
  if (left) bar.setAttribute('data-more-left', '1'); else bar.removeAttribute('data-more-left');
  if (right) bar.setAttribute('data-more-right', '1'); else bar.removeAttribute('data-more-right');
}

/**
 * Reveal the active tab now, again once layout and fonts have settled, and keep the edge marks current.
 * Returns the cleanup.
 */
export function watchTabBar(bar, win = typeof window === 'undefined' ? null : window) {
  if (!bar || !win) return () => {};
  const run = () => { revealActiveTab(bar); markTabBarOverflow(bar); };
  const onScroll = () => markTabBarOverflow(bar);
  run();
  const raf = win.requestAnimationFrame ? win.requestAnimationFrame(run) : 0;
  const late = win.setTimeout(run, 350);
  bar.addEventListener('scroll', onScroll, { passive: true });
  win.addEventListener('resize', run);
  return () => {
    if (raf && win.cancelAnimationFrame) win.cancelAnimationFrame(raf);
    win.clearTimeout(late);
    bar.removeEventListener('scroll', onScroll);
    win.removeEventListener('resize', run);
  };
}

const HASH_TABS = { details: 'terminal', terminal: 'terminal', create: 'create', how: 'how', history: 'history', play: 'play', games: 'games', events: 'games' };

/** The tab a URL fragment such as #details names, or '' when it names none. */
export function tabFromHash(hash) {
  const word = String(hash || '').replace(/^#/, '').trim().toLowerCase();
  return HASH_TABS[word] || '';
}
