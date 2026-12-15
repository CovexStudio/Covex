-- Bind every Studio/Terminal publish to a monotonic row revision and the
-- digest that the creator wallet signed. Existing rows start at revision 1;
-- an absent row is represented by revision 0 at the API boundary.

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;

ALTER TABLE app.generated_uis
    ADD COLUMN IF NOT EXISTS content_digest text NOT NULL DEFAULT '';

ALTER TABLE app.generated_uis
    ADD CONSTRAINT generated_uis_revision_positive
    CHECK (revision >= 1);

ALTER TABLE app.generated_uis
    ADD CONSTRAINT generated_uis_content_digest_shape
    CHECK (content_digest = '' OR content_digest ~ '^[0-9a-f]{64}$');
