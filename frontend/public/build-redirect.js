// /build is another name for /sandbox. Keep the query and hash so /build?step=fund opens Fund.
// This is a file, not an inline script, because the site CSP does not allow inline scripts.
location.replace('/sandbox' + location.search + location.hash);
