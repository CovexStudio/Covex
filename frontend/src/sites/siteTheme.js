// Which colours an event site wears (CC-POLISH, grokbot2). The owner is choosing between each event
// keeping its own theme (siteThemes.css, keyed on data-theme=<kind>) and one dark green Covex theme
// for every event. Switching is this one line: 'kind' or 'covex'. Layout does not depend on it:
// eventLayout.css keys on data-site-kind, which always names the kind.
export const SITE_THEME_MODE = 'kind';

export const COVEX_ACCENT = '#49EACB';

/** The data-theme value for a kind's site and Explore card. */
export function siteThemeOf(kind, mode = SITE_THEME_MODE) {
  return mode === 'covex' ? 'covex' : kind;
}

/** The accent colour for a kind, given its own accent. */
export function siteAccentOf(accent, mode = SITE_THEME_MODE) {
  return mode === 'covex' ? COVEX_ACCENT : accent || COVEX_ACCENT;
}
