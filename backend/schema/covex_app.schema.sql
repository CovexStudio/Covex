--
-- PostgreSQL database dump
--


-- Dumped from database version 18.6 (Ubuntu 18.6-0ubuntu0.26.04.1)
-- Dumped by pg_dump version 18.6 (Ubuntu 18.6-0ubuntu0.26.04.1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: app; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA app;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: _sqlx_migrations; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app._sqlx_migrations (
    version bigint NOT NULL,
    description text NOT NULL,
    installed_on timestamp with time zone DEFAULT now() NOT NULL,
    success boolean NOT NULL,
    checksum bytea NOT NULL,
    execution_time bigint NOT NULL
);


--
-- Name: accounts; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.accounts (
    address text NOT NULL,
    tier text DEFAULT 'FREE'::text NOT NULL,
    payment_tx_id text,
    paid_at bigint,
    expires_at bigint,
    max_deployments bigint DEFAULT 1 NOT NULL,
    deployments_used bigint DEFAULT 0 NOT NULL,
    is_active smallint DEFAULT 1 NOT NULL,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    network text DEFAULT 'testnet-12'::text NOT NULL,
    renewal_prompt_enabled smallint DEFAULT 1 NOT NULL
);


--
-- Name: address_attestations; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.address_attestations (
    address text NOT NULL,
    kas_domain text NOT NULL,
    network text DEFAULT 'mainnet'::text NOT NULL,
    claimed_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: address_profiles; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.address_profiles (
    address text NOT NULL,
    display_name text NOT NULL,
    network text DEFAULT 'mainnet'::text NOT NULL,
    name_set_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: auth_tokens; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.auth_tokens (
    token text NOT NULL,
    address text NOT NULL,
    network text NOT NULL,
    tier text NOT NULL,
    used_for_deploy smallint DEFAULT 0 NOT NULL,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    expires_at bigint DEFAULT ((EXTRACT(epoch FROM now()))::bigint + 3600) NOT NULL
);


--
-- Name: chain_facts; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.chain_facts (
    id bigint NOT NULL,
    tx_id text NOT NULL,
    outpoint_index integer NOT NULL,
    amount_sompi bigint,
    address text,
    script_hex text,
    accept_response text NOT NULL,
    daa_score bigint,
    observed_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: chain_facts_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.chain_facts ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.chain_facts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: chess_tables; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.chess_tables (
    id text NOT NULL,
    document jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chess_tables_id_check CHECK ((id ~ '^[0-9a-f]{64}$'::text))
);


--
-- Name: covenants; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.covenants (
    tx_id text NOT NULL,
    address text NOT NULL,
    amount_kaspa double precision DEFAULT 0 NOT NULL,
    script_hash text DEFAULT ''::text NOT NULL,
    script_hex text DEFAULT ''::text NOT NULL,
    covenant_type text DEFAULT ''::text NOT NULL,
    category text DEFAULT 'general'::text NOT NULL,
    creator_addr text DEFAULT ''::text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    verified_tier text DEFAULT 'FREE'::text NOT NULL,
    verified_payment_tx text,
    verified_at bigint,
    custom_ui_enabled smallint DEFAULT 0 NOT NULL,
    full_logic_summary text DEFAULT ''::text NOT NULL,
    receiving_addresses text DEFAULT ''::text NOT NULL,
    is_active smallint DEFAULT 1 NOT NULL,
    block_daa_score bigint DEFAULT 0 NOT NULL,
    "timestamp" bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    tier_rank bigint DEFAULT 0 NOT NULL,
    network text DEFAULT 'testnet-12'::text NOT NULL,
    block_hash text DEFAULT ''::text NOT NULL,
    reorged smallint DEFAULT 0 NOT NULL,
    source text DEFAULT 'crawler'::text NOT NULL,
    current_balance_kas double precision,
    balance_checked_at bigint DEFAULT 0 NOT NULL,
    classification_source text DEFAULT 'structural'::text NOT NULL,
    genesis_covenant_id text DEFAULT ''::text NOT NULL
);


--
-- Name: crawler_state; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.crawler_state (
    id bigint DEFAULT 1 NOT NULL,
    network text DEFAULT 'testnet-12'::text NOT NULL,
    last_scanned_daa bigint DEFAULT 0 NOT NULL,
    backfill_gap_top bigint DEFAULT 0 NOT NULL,
    backfill_covered_top bigint DEFAULT 0 NOT NULL,
    backfill_seed_top bigint DEFAULT 0 NOT NULL,
    backfill_cursor_daa bigint DEFAULT 0 NOT NULL,
    backfill_cursor_hash text
);


--
-- Name: csp_reports; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.csp_reports (
    id bigint NOT NULL,
    received_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    body_kind text NOT NULL,
    report_disposition text NOT NULL,
    effective_directive text NOT NULL,
    blocked text NOT NULL,
    document_path text NOT NULL,
    source_origin text,
    report_json text NOT NULL
);


--
-- Name: csp_reports_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.csp_reports ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.csp_reports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: effect_authorizations; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.effect_authorizations (
    id bigint NOT NULL,
    nonce text NOT NULL,
    signer_address text NOT NULL,
    signed_statement text NOT NULL,
    signature_hex text NOT NULL,
    output_index integer NOT NULL,
    amount_sompi bigint NOT NULL,
    tier text NOT NULL,
    tx_id text,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    consumed_effect_id bigint
);


--
-- Name: effect_authorizations_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.effect_authorizations ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.effect_authorizations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: event_covenant_links; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.event_covenant_links (
    event_id text NOT NULL,
    covenant_tx_id text NOT NULL,
    role text DEFAULT 'publication'::text NOT NULL
);


--
-- Name: event_identities; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.event_identities (
    event_id text NOT NULL,
    market_id text,
    source text NOT NULL,
    mapping_version integer DEFAULT 1 NOT NULL,
    reviewed_by text NOT NULL,
    reviewed_at timestamp with time zone DEFAULT now() NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    deadline_kind text DEFAULT 'unverified'::text NOT NULL,
    publication_section text DEFAULT 'unavailable'::text NOT NULL,
    reversed_at timestamp with time zone,
    reverse_reason text,
    CONSTRAINT event_identities_mapping_version_positive CHECK ((mapping_version >= 1)),
    CONSTRAINT event_identities_source_valid CHECK ((source = ANY (ARRAY['structured_market'::text, 'reviewed_legacy'::text])))
);


--
-- Name: events; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.events (
    id bigint NOT NULL,
    event_type text NOT NULL,
    covenant_id text DEFAULT ''::text NOT NULL,
    network text DEFAULT 'mainnet'::text NOT NULL,
    amount_kaspa double precision DEFAULT 0 NOT NULL,
    detail text DEFAULT ''::text NOT NULL,
    "timestamp" bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: events_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: generated_uis; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.generated_uis (
    id bigint NOT NULL,
    covenant_id text NOT NULL,
    owner_address text NOT NULL,
    tier text NOT NULL,
    ui_html text DEFAULT ''::text NOT NULL,
    ui_config text DEFAULT '{}'::text NOT NULL,
    slug text NOT NULL,
    is_published smallint DEFAULT 1 NOT NULL,
    featured smallint DEFAULT 0 NOT NULL,
    ui_generated_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    content_digest text DEFAULT ''::text NOT NULL,
    event_id text,
    ui_schema_version integer DEFAULT 0 NOT NULL,
    renderer_version integer DEFAULT 0 NOT NULL,
    published_at timestamp with time zone,
    migration_provenance text DEFAULT ''::text NOT NULL,
    CONSTRAINT generated_uis_content_digest_shape CHECK (((content_digest = ''::text) OR (content_digest ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT generated_uis_revision_positive CHECK ((revision >= 1))
);


--
-- Name: generated_uis_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.generated_uis ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.generated_uis_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: internal_effects; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.internal_effects (
    id bigint NOT NULL,
    chain_fact_id bigint NOT NULL,
    effect_kind text NOT NULL,
    effect_key text NOT NULL,
    covenant_id text,
    payment_id bigint,
    tier_window_id bigint,
    wallet_account_id text,
    market_id text,
    ticket_id text,
    page_id text,
    posted_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: internal_effects_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.internal_effects ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.internal_effects_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: market_bids; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.market_bids (
    id text NOT NULL,
    market_id text NOT NULL,
    side integer NOT NULL,
    xonly_hex text NOT NULL,
    stake_sompi bigint NOT NULL,
    deploy_tx_id text,
    p2sh text,
    state text DEFAULT 'intent'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    legacy_below_minimum boolean DEFAULT false NOT NULL,
    deploy_outpoint_index bigint,
    chain_spent boolean DEFAULT false NOT NULL,
    chain_spent_checked_at timestamp with time zone
);


--
-- Name: market_settlement_outbox; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.market_settlement_outbox (
    market_id text NOT NULL,
    status text NOT NULL,
    claim_token text NOT NULL,
    claim_expires_at timestamp with time zone NOT NULL,
    tx_id text,
    submission_anchor text,
    transaction_json jsonb,
    input_outpoints jsonb DEFAULT '[]'::jsonb NOT NULL,
    output_outpoints jsonb DEFAULT '[]'::jsonb NOT NULL,
    winning_side integer NOT NULL,
    revealed_secret text NOT NULL,
    attempt_count integer DEFAULT 1 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT market_settlement_outbox_anchor_shape CHECK (((submission_anchor IS NULL) OR (submission_anchor ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT market_settlement_outbox_side_valid CHECK ((winning_side = ANY (ARRAY[0, 1]))),
    CONSTRAINT market_settlement_outbox_status_valid CHECK ((status = ANY (ARRAY['building'::text, 'prepared'::text, 'submitted'::text, 'reconcile_required'::text, 'finalized'::text]))),
    CONSTRAINT market_settlement_outbox_tx_shape CHECK (((status = 'building'::text) OR ((tx_id ~ '^[0-9a-f]{64}$'::text) AND (transaction_json IS NOT NULL) AND (jsonb_array_length(input_outpoints) > 0) AND (jsonb_array_length(output_outpoints) > 0))))
);


--
-- Name: market_studio; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.market_studio (
    market_id text NOT NULL,
    display_name text NOT NULL,
    feed_symbol text DEFAULT 'KAS-USD'::text NOT NULL,
    strike text DEFAULT ''::text NOT NULL,
    ui_html text NOT NULL,
    event_id text,
    ui_schema_version integer DEFAULT 1 NOT NULL,
    renderer_version integer DEFAULT 1 NOT NULL,
    published_at timestamp with time zone,
    migration_provenance text DEFAULT ''::text NOT NULL
);


--
-- Name: markets; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.markets (
    id text NOT NULL,
    request_id text NOT NULL,
    hash_a text NOT NULL,
    hash_b text NOT NULL,
    question text DEFAULT ''::text NOT NULL,
    outcomes jsonb DEFAULT '[]'::jsonb NOT NULL,
    fee_bps integer DEFAULT 200 NOT NULL,
    tx_fee_sompi bigint DEFAULT 1000000 NOT NULL,
    fee_xonly text NOT NULL,
    csv_daa bigint DEFAULT 432000 NOT NULL,
    state text DEFAULT 'joining'::text NOT NULL,
    participants jsonb DEFAULT '{}'::jsonb NOT NULL,
    settle_tx_id text,
    revealed_secret text,
    winning_side integer,
    frozen_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    attestor_status text DEFAULT 'pending'::text NOT NULL,
    attestor_last_error text,
    attestor_checked_at timestamp with time zone,
    request_claimed boolean DEFAULT true NOT NULL,
    admission_open boolean DEFAULT true NOT NULL,
    settlement_watch_anchor text,
    creator_address text DEFAULT ''::text NOT NULL,
    outcome_resolved_at timestamp with time zone,
    resolution_deadline_daa bigint,
    attestor_observed_tip_daa bigint,
    attestor_lifecycle_version smallint DEFAULT 0 NOT NULL,
    event_id text,
    attestor_waiting_for_deadline boolean DEFAULT false NOT NULL
);


--
-- Name: p2sh_covenants; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.p2sh_covenants (
    tx_id text NOT NULL,
    network text NOT NULL,
    p2sh_address text NOT NULL,
    redeem_script_hex text NOT NULL,
    redeem_kind text NOT NULL,
    amount_sompi bigint NOT NULL,
    outpoint_index bigint NOT NULL,
    owner_addr text NOT NULL,
    spent_tx_id text,
    created_at bigint NOT NULL
);


--
-- Name: payments; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.payments (
    id bigint NOT NULL,
    tx_id text NOT NULL,
    from_address text NOT NULL,
    to_address text NOT NULL,
    amount_sompi bigint NOT NULL,
    amount_kaspa double precision DEFAULT 0 NOT NULL,
    tier text NOT NULL,
    confirmations bigint DEFAULT 0 NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    covenant_id text,
    "timestamp" bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    network text DEFAULT 'testnet-12'::text NOT NULL,
    CONSTRAINT payments_confirmed_has_txid CHECK (((status <> 'confirmed'::text) OR ((tx_id IS NOT NULL) AND (btrim(tx_id) <> ''::text))))
);


--
-- Name: payments_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.payments ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: tier_quotes; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.tier_quotes (
    id bigint NOT NULL,
    tier text NOT NULL,
    eur_cents bigint NOT NULL,
    sompi bigint NOT NULL,
    rate_microeur bigint NOT NULL,
    issued_at bigint NOT NULL,
    valid_until bigint NOT NULL
);


--
-- Name: tier_quotes_id_seq; Type: SEQUENCE; Schema: app; Owner: -
--

ALTER TABLE app.tier_quotes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app.tier_quotes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: visibilities; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.visibilities (
    covenant_id text NOT NULL,
    tier text DEFAULT 'FREE'::text NOT NULL,
    featured smallint DEFAULT 0 NOT NULL,
    priority bigint DEFAULT 0 NOT NULL,
    custom_domain text
);


--
-- Name: zkmarket_jobs; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.zkmarket_jobs (
    deploy_tx_id text NOT NULL,
    network text NOT NULL,
    circuit_id text DEFAULT 'custom'::text NOT NULL,
    vk_hex text NOT NULL,
    vk_hash text NOT NULL,
    public_inputs_hex text DEFAULT '[]'::text NOT NULL,
    bounty_sompi bigint NOT NULL,
    fee_sompi bigint NOT NULL,
    fee_to text DEFAULT 'treasury'::text NOT NULL,
    deadline_daa bigint NOT NULL,
    origin_covenant_id text,
    creator_addr text DEFAULT ''::text NOT NULL,
    escrow_address text NOT NULL,
    outpoint_index bigint DEFAULT 0 NOT NULL,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: zkmarket_proofs; Type: TABLE; Schema: app; Owner: -
--

CREATE TABLE app.zkmarket_proofs (
    job_id text NOT NULL,
    proof_hex text NOT NULL,
    public_inputs_hex text NOT NULL,
    prover_payout_addr text NOT NULL,
    verified_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    created_at bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL
);


--
-- Name: _sqlx_migrations _sqlx_migrations_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app._sqlx_migrations
    ADD CONSTRAINT _sqlx_migrations_pkey PRIMARY KEY (version);


--
-- Name: accounts accounts_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (address);


--
-- Name: address_attestations address_attestations_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.address_attestations
    ADD CONSTRAINT address_attestations_pkey PRIMARY KEY (address);


--
-- Name: address_profiles address_profiles_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.address_profiles
    ADD CONSTRAINT address_profiles_pkey PRIMARY KEY (address);


--
-- Name: auth_tokens auth_tokens_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.auth_tokens
    ADD CONSTRAINT auth_tokens_pkey PRIMARY KEY (token);


--
-- Name: chain_facts chain_facts_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.chain_facts
    ADD CONSTRAINT chain_facts_pkey PRIMARY KEY (id);


--
-- Name: chain_facts chain_facts_tx_id_outpoint_index_key; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.chain_facts
    ADD CONSTRAINT chain_facts_tx_id_outpoint_index_key UNIQUE (tx_id, outpoint_index);


--
-- Name: chess_tables chess_tables_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.chess_tables
    ADD CONSTRAINT chess_tables_pkey PRIMARY KEY (id);


--
-- Name: covenants covenants_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.covenants
    ADD CONSTRAINT covenants_pkey PRIMARY KEY (tx_id);


--
-- Name: crawler_state crawler_state_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.crawler_state
    ADD CONSTRAINT crawler_state_pkey PRIMARY KEY (id, network);


--
-- Name: csp_reports csp_reports_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.csp_reports
    ADD CONSTRAINT csp_reports_pkey PRIMARY KEY (id);


--
-- Name: effect_authorizations effect_authorizations_nonce_key; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.effect_authorizations
    ADD CONSTRAINT effect_authorizations_nonce_key UNIQUE (nonce);


--
-- Name: effect_authorizations effect_authorizations_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.effect_authorizations
    ADD CONSTRAINT effect_authorizations_pkey PRIMARY KEY (id);


--
-- Name: event_covenant_links event_covenant_links_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.event_covenant_links
    ADD CONSTRAINT event_covenant_links_pkey PRIMARY KEY (event_id, covenant_tx_id);


--
-- Name: event_identities event_identities_market_id_key; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.event_identities
    ADD CONSTRAINT event_identities_market_id_key UNIQUE (market_id);


--
-- Name: event_identities event_identities_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.event_identities
    ADD CONSTRAINT event_identities_pkey PRIMARY KEY (event_id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: generated_uis generated_uis_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.generated_uis
    ADD CONSTRAINT generated_uis_pkey PRIMARY KEY (id);


--
-- Name: generated_uis generated_uis_slug_key; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.generated_uis
    ADD CONSTRAINT generated_uis_slug_key UNIQUE (slug);


--
-- Name: internal_effects internal_effects_effect_kind_effect_key_key; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.internal_effects
    ADD CONSTRAINT internal_effects_effect_kind_effect_key_key UNIQUE (effect_kind, effect_key);


--
-- Name: internal_effects internal_effects_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.internal_effects
    ADD CONSTRAINT internal_effects_pkey PRIMARY KEY (id);


--
-- Name: market_bids market_bids_locked_outpoint_complete; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_locked_outpoint_complete CHECK (((state = 'intent'::text) OR ((deploy_tx_id IS NOT NULL) AND (p2sh IS NOT NULL) AND (deploy_outpoint_index IS NOT NULL)))) NOT VALID;


--
-- Name: market_bids market_bids_outpoint_index_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_outpoint_index_valid CHECK (((deploy_outpoint_index IS NULL) OR ((deploy_outpoint_index >= 0) AND (deploy_outpoint_index <= '4294967295'::bigint)))) NOT VALID;


--
-- Name: market_bids market_bids_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.market_bids
    ADD CONSTRAINT market_bids_pkey PRIMARY KEY (id);


--
-- Name: market_bids market_bids_side_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_side_valid CHECK ((side = ANY (ARRAY[0, 1]))) NOT VALID;


--
-- Name: market_bids market_bids_stake_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_stake_valid CHECK (((stake_sompi >= 50000000) OR legacy_below_minimum)) NOT VALID;


--
-- Name: market_bids market_bids_state_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_state_valid CHECK ((state = ANY (ARRAY['intent'::text, 'locked'::text, 'settled'::text]))) NOT VALID;


--
-- Name: market_settlement_outbox market_settlement_outbox_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.market_settlement_outbox
    ADD CONSTRAINT market_settlement_outbox_pkey PRIMARY KEY (market_id);


--
-- Name: market_studio market_studio_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.market_studio
    ADD CONSTRAINT market_studio_pkey PRIMARY KEY (market_id);


--
-- Name: markets markets_attestor_lifecycle_version_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_lifecycle_version_valid CHECK ((attestor_lifecycle_version >= 0)) NOT VALID;


--
-- Name: markets markets_attestor_observed_tip_daa_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_observed_tip_daa_valid CHECK (((attestor_observed_tip_daa IS NULL) OR (attestor_observed_tip_daa >= 0))) NOT VALID;


--
-- Name: markets markets_attestor_status_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_status_valid CHECK ((attestor_status = ANY (ARRAY['pending'::text, 'usable'::text, 'closed_unusable'::text, 'quarantined'::text, 'invalid'::text, 'unavailable'::text]))) NOT VALID;


--
-- Name: markets markets_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.markets
    ADD CONSTRAINT markets_pkey PRIMARY KEY (id);


--
-- Name: markets markets_request_id_nonempty; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_request_id_nonempty CHECK (((char_length(btrim(request_id)) >= 1) AND (char_length(btrim(request_id)) <= 256))) NOT VALID;


--
-- Name: markets markets_resolution_deadline_daa_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_resolution_deadline_daa_valid CHECK (((resolution_deadline_daa IS NULL) OR (resolution_deadline_daa >= 0))) NOT VALID;


--
-- Name: markets markets_settlement_watch_anchor_shape; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_settlement_watch_anchor_shape CHECK (((settlement_watch_anchor IS NULL) OR (settlement_watch_anchor ~ '^[0-9a-f]{64}$'::text))) NOT VALID;


--
-- Name: markets markets_state_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_state_valid CHECK ((state = ANY (ARRAY['joining'::text, 'frozen'::text, 'funded'::text, 'expired'::text, 'settled'::text]))) NOT VALID;


--
-- Name: markets markets_winning_side_valid; Type: CHECK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE app.markets
    ADD CONSTRAINT markets_winning_side_valid CHECK (((winning_side IS NULL) OR (winning_side = ANY (ARRAY[0, 1])))) NOT VALID;


--
-- Name: p2sh_covenants p2sh_covenants_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.p2sh_covenants
    ADD CONSTRAINT p2sh_covenants_pkey PRIMARY KEY (tx_id);


--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);


--
-- Name: payments payments_tx_id_key; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.payments
    ADD CONSTRAINT payments_tx_id_key UNIQUE (tx_id);


--
-- Name: tier_quotes tier_quotes_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.tier_quotes
    ADD CONSTRAINT tier_quotes_pkey PRIMARY KEY (id);


--
-- Name: visibilities visibilities_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.visibilities
    ADD CONSTRAINT visibilities_pkey PRIMARY KEY (covenant_id);


--
-- Name: zkmarket_jobs zkmarket_jobs_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.zkmarket_jobs
    ADD CONSTRAINT zkmarket_jobs_pkey PRIMARY KEY (deploy_tx_id);


--
-- Name: zkmarket_proofs zkmarket_proofs_pkey; Type: CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.zkmarket_proofs
    ADD CONSTRAINT zkmarket_proofs_pkey PRIMARY KEY (job_id);


--
-- Name: address_profiles_name_key_uidx; Type: INDEX; Schema: app; Owner: -
--

CREATE UNIQUE INDEX address_profiles_name_key_uidx ON app.address_profiles USING btree (translate(lower(display_name), ' ._-'::text, ''::text));


--
-- Name: csp_reports_group_idx; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX csp_reports_group_idx ON app.csp_reports USING btree (effective_directive, blocked, document_path);


--
-- Name: csp_reports_received_at_idx; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX csp_reports_received_at_idx ON app.csp_reports USING btree (received_at);


--
-- Name: effect_authorizations_open_idx; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX effect_authorizations_open_idx ON app.effect_authorizations USING btree (output_index, amount_sompi) WHERE (consumed_effect_id IS NULL);


--
-- Name: idx_accounts_network; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_accounts_network ON app.accounts USING btree (network);


--
-- Name: idx_accounts_tier; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_accounts_tier ON app.accounts USING btree (tier);


--
-- Name: idx_auth_tokens_addr_net; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_auth_tokens_addr_net ON app.auth_tokens USING btree (address, network);


--
-- Name: idx_auth_tokens_expires; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_auth_tokens_expires ON app.auth_tokens USING btree (expires_at);


--
-- Name: idx_covenants_active; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_active ON app.covenants USING btree (is_active);


--
-- Name: idx_covenants_address; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_address ON app.covenants USING btree (address);


--
-- Name: idx_covenants_balance_checked; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_balance_checked ON app.covenants USING btree (balance_checked_at);


--
-- Name: idx_covenants_block_hash; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_block_hash ON app.covenants USING btree (block_hash);


--
-- Name: idx_covenants_category; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_category ON app.covenants USING btree (category);


--
-- Name: idx_covenants_creator; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_creator ON app.covenants USING btree (creator_addr);


--
-- Name: idx_covenants_current_balance; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_current_balance ON app.covenants USING btree (current_balance_kas);


--
-- Name: idx_covenants_net_scripthex; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_net_scripthex ON app.covenants USING btree (network, script_hex);


--
-- Name: idx_covenants_network; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_network ON app.covenants USING btree (network);


--
-- Name: idx_covenants_rank; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_rank ON app.covenants USING btree (is_active, tier_rank DESC, amount_kaspa DESC, "timestamp" DESC);


--
-- Name: idx_covenants_source; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_source ON app.covenants USING btree (source);


--
-- Name: idx_covenants_timestamp; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_timestamp ON app.covenants USING btree ("timestamp");


--
-- Name: idx_covenants_type; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_type ON app.covenants USING btree (covenant_type);


--
-- Name: idx_covenants_verified; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_covenants_verified ON app.covenants USING btree (verified_tier);


--
-- Name: idx_event_covenant_links_tx; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_event_covenant_links_tx ON app.event_covenant_links USING btree (covenant_tx_id);


--
-- Name: idx_events_covenant; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_events_covenant ON app.events USING btree (covenant_id);


--
-- Name: idx_events_network; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_events_network ON app.events USING btree (network);


--
-- Name: idx_events_time; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_events_time ON app.events USING btree ("timestamp" DESC);


--
-- Name: idx_market_bids_market; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_market_bids_market ON app.market_bids USING btree (market_id);


--
-- Name: idx_market_settlement_outbox_reconcile; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_market_settlement_outbox_reconcile ON app.market_settlement_outbox USING btree (status, claim_expires_at) WHERE (status <> 'finalized'::text);


--
-- Name: idx_markets_resolution_lifecycle; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_markets_resolution_lifecycle ON app.markets USING btree (state, attestor_status, outcome_resolved_at DESC);


--
-- Name: idx_markets_state; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_markets_state ON app.markets USING btree (state, created_at DESC);


--
-- Name: idx_p2sh_address; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_p2sh_address ON app.p2sh_covenants USING btree (p2sh_address);


--
-- Name: idx_payments_from; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_payments_from ON app.payments USING btree (from_address);


--
-- Name: idx_payments_network; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_payments_network ON app.payments USING btree (network);


--
-- Name: idx_payments_status; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_payments_status ON app.payments USING btree (status);


--
-- Name: idx_payments_tier; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_payments_tier ON app.payments USING btree (tier);


--
-- Name: idx_uis_covenant; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_uis_covenant ON app.generated_uis USING btree (covenant_id);


--
-- Name: idx_uis_featured; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_uis_featured ON app.generated_uis USING btree (featured);


--
-- Name: idx_uis_owner; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_uis_owner ON app.generated_uis USING btree (owner_address);


--
-- Name: idx_vis_featured; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_vis_featured ON app.visibilities USING btree (featured);


--
-- Name: idx_vis_tier; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_vis_tier ON app.visibilities USING btree (tier);


--
-- Name: idx_zkmarket_jobs_feed; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_zkmarket_jobs_feed ON app.zkmarket_jobs USING btree (network, created_at DESC);


--
-- Name: idx_zkmarket_jobs_network; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_zkmarket_jobs_network ON app.zkmarket_jobs USING btree (network);


--
-- Name: idx_zkmarket_proofs_prover; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX idx_zkmarket_proofs_prover ON app.zkmarket_proofs USING btree (prover_payout_addr);


--
-- Name: tier_quotes_valid_until_idx; Type: INDEX; Schema: app; Owner: -
--

CREATE INDEX tier_quotes_valid_until_idx ON app.tier_quotes USING btree (valid_until);


--
-- Name: ux_market_bids_exact_deploy_outpoint; Type: INDEX; Schema: app; Owner: -
--

CREATE UNIQUE INDEX ux_market_bids_exact_deploy_outpoint ON app.market_bids USING btree (lower(btrim(deploy_tx_id)), deploy_outpoint_index) WHERE ((deploy_tx_id IS NOT NULL) AND (deploy_outpoint_index IS NOT NULL));


--
-- Name: ux_market_bids_owner_side; Type: INDEX; Schema: app; Owner: -
--

CREATE UNIQUE INDEX ux_market_bids_owner_side ON app.market_bids USING btree (market_id, side, lower(btrim(xonly_hex)));


--
-- Name: ux_market_settlement_outbox_tx_id; Type: INDEX; Schema: app; Owner: -
--

CREATE UNIQUE INDEX ux_market_settlement_outbox_tx_id ON app.market_settlement_outbox USING btree (tx_id) WHERE (tx_id IS NOT NULL);


--
-- Name: ux_markets_request_id_claimed; Type: INDEX; Schema: app; Owner: -
--

CREATE UNIQUE INDEX ux_markets_request_id_claimed ON app.markets USING btree (lower(btrim(request_id))) WHERE (request_claimed = true);


--
-- Name: event_covenant_links event_covenant_links_event_id_fkey; Type: FK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.event_covenant_links
    ADD CONSTRAINT event_covenant_links_event_id_fkey FOREIGN KEY (event_id) REFERENCES app.event_identities(event_id);


--
-- Name: event_identities event_identities_market_id_fkey; Type: FK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.event_identities
    ADD CONSTRAINT event_identities_market_id_fkey FOREIGN KEY (market_id) REFERENCES app.markets(id);


--
-- Name: internal_effects internal_effects_chain_fact_id_fkey; Type: FK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.internal_effects
    ADD CONSTRAINT internal_effects_chain_fact_id_fkey FOREIGN KEY (chain_fact_id) REFERENCES app.chain_facts(id);


--
-- Name: market_bids market_bids_market_id_fkey; Type: FK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.market_bids
    ADD CONSTRAINT market_bids_market_id_fkey FOREIGN KEY (market_id) REFERENCES app.markets(id);


--
-- Name: market_settlement_outbox market_settlement_outbox_market_id_fkey; Type: FK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.market_settlement_outbox
    ADD CONSTRAINT market_settlement_outbox_market_id_fkey FOREIGN KEY (market_id) REFERENCES app.markets(id);


--
-- Name: market_studio market_studio_market_id_fkey; Type: FK CONSTRAINT; Schema: app; Owner: -
--

ALTER TABLE ONLY app.market_studio
    ADD CONSTRAINT market_studio_market_id_fkey FOREIGN KEY (market_id) REFERENCES app.markets(id);


--
-- PostgreSQL database dump complete
--


