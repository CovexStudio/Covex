-- Record the Studio presentation table in the migration ledger. The production table predates
-- this migration, so IF NOT EXISTS adopts it without changing the matching live schema while
-- fresh databases now receive the table the market API already reads.
CREATE TABLE IF NOT EXISTS app.market_studio (
    market_id    text PRIMARY KEY REFERENCES app.markets(id),
    display_name text NOT NULL,
    feed_symbol  text NOT NULL DEFAULT 'KAS-USD',
    strike       text NOT NULL DEFAULT '',
    ui_html      text NOT NULL
);

-- IF NOT EXISTS adopts the pre-ledger production table. Refuse to record this migration if an
-- environment has a look-alike table with a different column order, type, nullability, default,
-- primary key, or market reference. The API uses positional row reads, so "close enough" is not
-- a safe schema here.
DO $market_studio_shape$
DECLARE
    actual_columns jsonb;
    has_expected_primary_key boolean;
    has_expected_market_reference boolean;
BEGIN
    actual_columns := (
        SELECT jsonb_agg(
                   jsonb_build_array(
                       attribute.attnum,
                       attribute.attname,
                       pg_catalog.format_type(attribute.atttypid, attribute.atttypmod),
                       attribute.attnotnull,
                       COALESCE(pg_get_expr(attribute_default.adbin, attribute_default.adrelid), '')
                   )
                   ORDER BY attribute.attnum
               )
          FROM pg_attribute AS attribute
          LEFT JOIN pg_attrdef AS attribute_default
            ON attribute_default.adrelid = attribute.attrelid
           AND attribute_default.adnum = attribute.attnum
         WHERE attribute.attrelid = 'app.market_studio'::regclass
           AND attribute.attnum > 0
           AND NOT attribute.attisdropped
    );

    IF actual_columns IS DISTINCT FROM
       '[[1,"market_id","text",true,""],
         [2,"display_name","text",true,""],
         [3,"feed_symbol","text",true,"''KAS-USD''::text"],
         [4,"strike","text",true,"''''::text"],
         [5,"ui_html","text",true,""]]'::jsonb
    THEN
        RAISE EXCEPTION
            'app.market_studio has an incompatible pre-ledger column shape: %',
            actual_columns;
    END IF;

    has_expected_primary_key := (
        SELECT EXISTS (
        SELECT 1
          FROM pg_constraint AS constraint_row
         WHERE constraint_row.conrelid = 'app.market_studio'::regclass
           AND constraint_row.contype = 'p'
           AND constraint_row.conkey = ARRAY[
               (SELECT attnum
                  FROM pg_attribute
                 WHERE attrelid = 'app.market_studio'::regclass
                   AND attname = 'market_id')
           ]::smallint[]
        )
    );

    has_expected_market_reference := (
        SELECT EXISTS (
        SELECT 1
          FROM pg_constraint AS constraint_row
         WHERE constraint_row.conrelid = 'app.market_studio'::regclass
           AND constraint_row.contype = 'f'
           AND constraint_row.confrelid = 'app.markets'::regclass
           AND constraint_row.conkey = ARRAY[
               (SELECT attnum
                  FROM pg_attribute
                 WHERE attrelid = 'app.market_studio'::regclass
                   AND attname = 'market_id')
           ]::smallint[]
           AND constraint_row.confkey = ARRAY[
               (SELECT attnum
                  FROM pg_attribute
                 WHERE attrelid = 'app.markets'::regclass
                   AND attname = 'id')
           ]::smallint[]
        )
    );

    IF NOT has_expected_primary_key OR NOT has_expected_market_reference THEN
        RAISE EXCEPTION
            'app.market_studio must have PRIMARY KEY (market_id) and FOREIGN KEY (market_id) REFERENCES app.markets(id)';
    END IF;
END
$market_studio_shape$;
