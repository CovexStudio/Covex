// Only cached pre-migration shells reference this file. The legacy route loads the app and replaces the history entry.
// This is a file, not an inline script, because the site CSP does not allow inline scripts.
location.replace('/sandbox' + location.search + location.hash);
