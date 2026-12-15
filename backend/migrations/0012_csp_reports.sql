-- Content-Security-Policy violation reports, collected from visitors' browsers.
--
-- WHY A TABLE. The site serves its candidate script policy in report-only mode. A report-only
-- policy with no sink collects nothing: "no violations reported" only ever meant "nobody was
-- listening", and the config header says so in capitals. This table is the sink. The browser
-- posts one small JSON document per violation to /api/csp-report; the backend keeps the few
-- fields a policy decision needs and nothing about the visitor.
--
-- WHAT IS KEPT, AND WHAT IS NOT. The directive that fired, the origin (never the full URL) of
-- what was blocked or the token the browser sends for inline and eval, the PATH of the page
-- (never its query string), the disposition, the origin of the source file when there is one,
-- and a bounded copy of the raw report for the one time a field turns out to matter. No
-- address, no user agent, no cookie, no visitor identifier of any kind: a violation report is
-- an observation about the SITE, and the summary the owner reads groups them by directive and
-- blocked origin, which is all a policy decision consumes.
--
-- BOUNDED BY CONSTRUCTION. The handler refuses bodies over 16 KiB, is rate-limited per address
-- like every other write, and the raw column is cut to 4 KiB before it is stored. Reports older
-- than the retention the handler enforces (60 days) are deleted on insert, so the table cannot
-- grow without bound even if the summary is never read.
CREATE TABLE IF NOT EXISTS app.csp_reports (
    -- The shape this schema already uses for a surrogate key (0001_schema.sql three times):
    -- Postgres reports an identity column as bigint, and a bigserial declaration would make the
    -- schema cross-check compare a declared bigserial with a reported bigint, and fail, correctly.
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    received_at         bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    -- 'report-uri' (the legacy body, one report per POST) or 'report-to' (the Reporting API
    -- body, a list of reports per POST), recorded so a change in what browsers send is visible.
    body_kind           text NOT NULL,
    -- 'enforce' or 'report': the same policy in enforcing mode would have blocked, or did block.
    report_disposition         text NOT NULL,
    effective_directive text NOT NULL,
    -- An origin ("https://host"), or one of the browser's tokens: 'inline', 'eval', 'wasm-eval',
    -- 'data', 'blob', 'self'. Never a path, never a query.
    blocked             text NOT NULL,
    -- The page path the violation happened on, without its query string or fragment.
    document_path       text NOT NULL,
    -- The origin of the script or stylesheet that caused it, when the browser names one.
    source_origin       text,
    -- The report as posted, cut to 4 KiB. Diagnostic only; nothing reads it in a query.
    report_json         text NOT NULL
);

-- The summary groups by these; the retention delete scans by time.
CREATE INDEX IF NOT EXISTS csp_reports_received_at_idx ON app.csp_reports (received_at);
CREATE INDEX IF NOT EXISTS csp_reports_group_idx ON app.csp_reports (effective_directive, blocked, document_path);
