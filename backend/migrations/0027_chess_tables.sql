-- Shared Kaspa Chess seats. The id is the unguessable table link.
-- The document is display state. Stake payments stay on the indexed covenant.

CREATE TABLE IF NOT EXISTS app.chess_tables (
    id          text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
    document    jsonb NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
