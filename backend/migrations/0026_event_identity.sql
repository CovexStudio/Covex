-- Canonical event identity, Studio document versioning, and a reviewed backfill
-- of known live incident events. Idempotent: every INSERT uses ON CONFLICT DO NOTHING
-- and every ALTER uses IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS app.event_identities (
    event_id          text PRIMARY KEY,
    market_id         text UNIQUE REFERENCES app.markets(id),
    source            text NOT NULL,
    mapping_version   integer NOT NULL DEFAULT 1,
    reviewed_by       text NOT NULL,
    reviewed_at       timestamptz NOT NULL DEFAULT now(),
    notes             text NOT NULL DEFAULT '',
    deadline_kind     text NOT NULL DEFAULT 'unverified',
    publication_section text NOT NULL DEFAULT 'unavailable',
    reversed_at       timestamptz,
    reverse_reason    text,
    CONSTRAINT event_identities_source_valid CHECK (source IN ('structured_market', 'reviewed_legacy')),
    CONSTRAINT event_identities_mapping_version_positive CHECK (mapping_version >= 1)
);

CREATE TABLE IF NOT EXISTS app.event_covenant_links (
    event_id        text NOT NULL REFERENCES app.event_identities(event_id),
    covenant_tx_id  text NOT NULL,
    role            text NOT NULL DEFAULT 'publication',
    PRIMARY KEY (event_id, covenant_tx_id)
);

CREATE INDEX IF NOT EXISTS idx_event_covenant_links_tx
    ON app.event_covenant_links (covenant_tx_id);

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS event_id text;

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS event_id text;

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS ui_schema_version integer NOT NULL DEFAULT 0;

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS renderer_version integer NOT NULL DEFAULT 0;

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS published_at timestamptz;

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS migration_provenance text NOT NULL DEFAULT '';

ALTER TABLE app.market_studio
    ADD COLUMN IF NOT EXISTS event_id text;

ALTER TABLE app.market_studio
    ADD COLUMN IF NOT EXISTS ui_schema_version integer NOT NULL DEFAULT 1;

ALTER TABLE app.market_studio
    ADD COLUMN IF NOT EXISTS renderer_version integer NOT NULL DEFAULT 1;

ALTER TABLE app.market_studio
    ADD COLUMN IF NOT EXISTS published_at timestamptz;

ALTER TABLE app.market_studio
    ADD COLUMN IF NOT EXISTS migration_provenance text NOT NULL DEFAULT '';

-- New event-log rows are mainnet. Historical rows keep the value they were stored with.
ALTER TABLE app.events
    ALTER COLUMN network SET DEFAULT 'mainnet';

-- Structured markets: the market id is the event id.
INSERT INTO app.event_identities (
    event_id, market_id, source, mapping_version, reviewed_by, notes, deadline_kind, publication_section
)
SELECT
    id,
    id,
    'structured_market',
    1,
    'owner-incident-review-20260921',
    'market id is the event id',
    CASE
        WHEN resolution_deadline_daa IS NULL THEN 'missing'
        WHEN resolution_deadline_daa <= 1 THEN 'catalog_sentinel'
        ELSE 'future_daa_at_booking'
    END,
    CASE
        WHEN state = 'settled' THEN 'history'
        WHEN attestor_status IN ('quarantined', 'invalid') THEN 'quarantined'
        ELSE 'unavailable'
    END
FROM app.markets
ON CONFLICT (event_id) DO NOTHING;

UPDATE app.markets
SET event_id = id
WHERE event_id IS NULL;

UPDATE app.market_studio
SET event_id = market_id,
    migration_provenance = CASE
        WHEN migration_provenance = '' THEN 'structured-market-identity-20260921'
        ELSE migration_provenance
    END
WHERE event_id IS NULL;

-- Reviewed legacy events that are not structured markets.
INSERT INTO app.event_identities (
    event_id, market_id, source, mapping_version, reviewed_by, notes, deadline_kind, publication_section
) VALUES
    (
        '09bc6331-634a-4ebb-886c-810da8482735',
        NULL,
        'reviewed_legacy',
        1,
        'owner-incident-review-20260921',
        'Ether 2500 dummy catalog deadline, remaining locked funds.',
        'catalog_sentinel',
        'recovery_or_settlement'
    ),
    (
        'b296139e-539a-4987-a613-1ca983470af4',
        NULL,
        'reviewed_legacy',
        1,
        'owner-incident-review-20260921',
        'Kaspa ATH 2026 legacy hashlock, wall-clock 2027-01-01 deadline, no structured market_id.',
        'wall_clock_only',
        'awaiting_resolution'
    ),
    (
        '1c4e1c3f-7a5c-473d-98e6-b13fb7616f17',
        NULL,
        'reviewed_legacy',
        1,
        'owner-incident-review-20260921',
        'Bitcoin 78k at FOMC, settled empty addresses.',
        'past_daa',
        'history'
    ),
    (
        '75cd7255-4f9f-4555-a0fe-7a547d6cd8fe',
        NULL,
        'reviewed_legacy',
        1,
        'owner-incident-review-20260921',
        'Bitcoin 78000 after FOMC, empty address.',
        'past_daa',
        'history'
    )
ON CONFLICT (event_id) DO NOTHING;

-- Bitcoin 80k and Kaspa 4 cents are structured markets. Their identities exist only
-- when those market rows do (the INSERT above copies app.markets). A fresh database
-- has neither, and a foreign key must not reject the whole migration for a link
-- whose event is absent. Reviewed legacy identities inserted above always match.
INSERT INTO app.event_covenant_links (event_id, covenant_tx_id, role)
SELECT v.event_id, v.covenant_tx_id, v.role
FROM (
    VALUES
        ('ca156dee-7be2-4804-90f7-0a12a15b028b'::text, 'a6db3549540085d8252efbe3ab81027165f747e212c3a2ba3bc608928b45e258'::text, 'dummy_shell'::text),
        ('60ff025d-7039-48d1-b2b4-1cf55b92c6ac'::text, '22be1afd385a89a4b2a3fb3fce27e7f2b1e96c9bb8163446b3cf3b8928b7c7e0'::text, 'dummy_shell'::text),
        ('09bc6331-634a-4ebb-886c-810da8482735'::text, '09bc6331634aeebbd86c810da8482735c87adfdeb992eeaec84fb250bc7e6c9f'::text, 'yes'::text),
        ('b296139e-539a-4987-a613-1ca983470af4'::text, 'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237'::text, 'yes'::text),
        ('b296139e-539a-4987-a613-1ca983470af4'::text, '026c8d708704f40ff5b02bb155d32d30433e07c49842c87ead26189628670679'::text, 'no'::text),
        ('1c4e1c3f-7a5c-473d-98e6-b13fb7616f17'::text, '1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929'::text, 'yes'::text),
        ('1c4e1c3f-7a5c-473d-98e6-b13fb7616f17'::text, '3b15a234c51a831bb7180167fabb253d55c5f9afff8d1c2406598f2ae23ef60b'::text, 'no'::text),
        ('75cd7255-4f9f-4555-a0fe-7a547d6cd8fe'::text, '75cd72554f9fe55560fe7a547d6cd8fef23ce3a03540e5f3d723fee069cf411c'::text, 'yes'::text)
) AS v(event_id, covenant_tx_id, role)
WHERE EXISTS (
    SELECT 1
    FROM app.event_identities AS identity
    WHERE identity.event_id = v.event_id
)
ON CONFLICT (event_id, covenant_tx_id) DO NOTHING;

UPDATE app.generated_uis AS ui
SET event_id = link.event_id,
    migration_provenance = CASE
        WHEN ui.migration_provenance = '' THEN 'reviewed-event-identity-20260921'
        ELSE ui.migration_provenance
    END
FROM app.event_covenant_links AS link
WHERE ui.event_id IS NULL
  AND split_part(ui.covenant_id, ':', 1) = link.covenant_tx_id;
