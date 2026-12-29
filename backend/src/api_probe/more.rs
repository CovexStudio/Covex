//! Public event and project delivery through the production router.
//! All files are synthetic. No listener or RPC connection is started.
use super::{fields, record, write, Report, Service};
use serde_json::{json, Value};
use std::{env, fs, process::Command};

const TEST: &str = "api_probe::more::published_outcomes";

// Public parts only of a disposable metadata vector. Simnet, no outpoints,
// no issued challenge, no private keys or signing logic in this test.
const OWNER: &str = "c87e5f73cd8d7e8c3d91a944c1a0db715b5ebea5dd73c6785a0de5778782d416";
const SIGNATURE: &str = concat!(
    "7eca3ee6178d5aa8c4102c5b7190984913dd1ec30762097b1ea84101bf0df91e",
    "204b7d3b58bd6333aeb4a898020100f617c5f4284add12dc2219845a0a35b84e",
);
const DIGEST: &str = "32a918414ef798f45359a68875a1afedb53ee10924b103da9759e26c124e5248";
const MANIFEST: &str = "987ba1c5ac161b63e83c61b20915e1b31ec09735eb937d2862390803d0a3daaf";
const HTML: &[u8] = b"<title>North & South</title>";
const DATA: &[u8] = br#"{"sources":[]}"#;
const BIN: &[u8] = &[0, 1, 2, 255];
const COVER: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="#222"/></svg>"##;
const CARD: &[u8] = b"<p>North & South</p>";

fn sha(bytes: &[u8]) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(bytes))
}

fn meta(bytes: &[u8]) -> Value {
    json!({"size":bytes.len(),"sha256":sha(bytes)})
}

fn save(project: &Value) {
    let mut unverified = project.clone();
    unverified["id"] = json!("ef".repeat(32));
    unverified["record"]["name"] = json!("Unverified");
    // Match the atomic replacement used by the real store even for the
    // transitions which leave the visible payload the same length.
    write(
        "data/projects.new",
        &json!({
            (project["id"].as_str().unwrap()):project, ("ef".repeat(32)): unverified,
        }),
    );
    fs::rename("data/projects.new", "data/projects.json").unwrap();
}

fn prepare(id: &str, cid: &str, hash: &str) -> Value {
    use kaspa_addresses::{Address, Prefix, Version};
    let address = Address::new(
        Prefix::Simnet,
        Version::PubKey,
        &hex::decode(OWNER).unwrap(),
    )
    .to_string();
    let mut cover = meta(COVER);
    cover["type"] = json!("image/svg+xml");
    let source = "contract Review() {}";
    let record = json!({
        "name":"North & South", "summary":"Shared field notes",
        "kind":{"slug":"field-notes","title":"Field notes"},
        "contracts":[{"name":"Review","source":source}],
        "roots":[{"contract":"Review","covenant_id":cid}],
        "ui":{"digest":MANIFEST,"entry":"index.html","files":{
            "index.html":meta(HTML), "data.bin":meta(BIN), "covex-data.json":meta(DATA)
        }},
        "cover":cover,"card":{"mode":"code","code":meta(CARD)}
    });
    assert_eq!(sha(&serde_json::to_vec(&record).unwrap()), DIGEST);
    let mut p = json!({
        "id":id,"record":record,"digest":DIGEST,"signature":SIGNATURE,
        "signed_message":format!("Covex creator platform\npurpose: project\ntarget: {id}\ndigest: {DIGEST}\nnonce: offline-fixture-not-a-challenge"),
        "owner_xonly":OWNER,"owner_address":address,
        "revision":3,"created_at":100,"updated_at":120,
        "ui":{"entry":"index.html","review":"passed","version":7,"digest":MANIFEST},
        "cover":cover,"card_code":meta(CARD),"site":{"live":7},
        "compiled":{"Review":{"source_sha256":sha(source.as_bytes()),"script_hash":hash,
            "script_hex":"51","code_prefix_hex":"00","code_suffix_hex":"51"}}
    });
    for key in ["cover", "card_code"] {
        p[key]["review"] = json!("passed");
    }
    write("data/coins.json", &json!({}));
    write(
        "claims/claims.json",
        &json!({(hash):{
            "script_hash":hash,"claimer_address":address,"covenant_id":cid
        }}),
    );
    save(&p);
    for (path, bytes) in [
        (format!("sites/{id}/7/files/index.html"), HTML),
        (format!("sites/{id}/7/files/data.bin"), BIN),
        (format!("sites/{id}/7/files/covex-data.json"), DATA),
        (format!("covers/{id}/{}.svg", sha(COVER)), COVER),
        (format!("cards/{id}/{}.html", sha(CARD)), CARD),
    ] {
        let path = std::path::Path::new("data").join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    p
}

fn public_list(list: &Value, project: &Value) -> Value {
    let mut public = project.clone();
    for field in ["script_hex", "code_prefix_hex", "code_suffix_hex"] {
        public["compiled"]["Review"]
            .as_object_mut()
            .unwrap()
            .remove(field);
    }
    public["record"]["contracts"][0]
        .as_object_mut()
        .unwrap()
        .remove("source");
    public["listed_now"] = json!(true);
    public["creator_hidden_now"] = json!(false);
    public["live_flagged"] = json!(false);
    assert_eq!(list, &json!([public]));
    fields(&list[0], &["id", "revision", "digest", "listed_now"])
}

// Compare the real body with independent fixture bytes. Record only the
// digest and delivery policy, never creator-authored executable markup.
fn delivery(reply: &super::Reply, expected: &[u8]) -> Value {
    assert_eq!(reply.bytes, expected);
    let mut observation = meta(&reply.bytes);
    for key in [
        "content-type",
        "x-content-type-options",
        "content-security-policy",
        "content-disposition",
        "cross-origin-resource-policy",
        "access-control-allow-origin",
    ] {
        if let Some(value) = reply.headers.get(key) {
            observation[key] = json!(value.to_str().unwrap());
        }
    }
    observation
}

fn altered(path: &str, bytes: &[u8]) {
    let mut replaced = bytes.to_vec();
    replaced[0] ^= 1;
    fs::write(path, replaced).unwrap();
}

async fn files(api: &Service, report: &mut Report, id: &str) {
    let dir = format!("data/sites/{id}/7/files");
    let frame = format!("/site-bundle/{id}/7/index.html");
    let page = api.call("GET", &frame, Value::Null, "iframe", 200).await;
    let served = delivery(&page, HTML);
    let direct = api.call("GET", &frame, Value::Null, "document", 403).await;
    assert_eq!(
        direct.bytes,
        b"This event UI opens only inside its event page on Covex."
    );
    for (segment, name, wrong, bytes) in [
        ("source", "index.html", "data.bin", HTML),
        ("asset", "data.bin", "index.html", BIN),
    ] {
        let base = format!("/platform/projects/{id}/{segment}");
        let url = format!("{base}/7/{name}");
        let file = format!("{dir}/{name}");
        let got = api.call("GET", &url, Value::Null, "", 200).await;
        let metadata = delivery(&got, bytes);
        let expired = api
            .call("GET", &format!("{base}/6/{name}"), Value::Null, "", 404)
            .await;
        let mismatch = api
            .call("GET", &format!("{base}/7/{wrong}"), Value::Null, "", 404)
            .await;
        altered(&file, bytes);
        let changed = api.call("GET", &url, Value::Null, "", 409).await;
        if segment == "source" {
            let replaced = api.call("GET", &frame, Value::Null, "iframe", 409).await;
            assert_eq!(
                replaced.bytes,
                b"Cannot verify the current event files. Reload the event."
            );
            record(
                report,
                "GET /site-bundle/:id/:ver/*path",
                served.clone(),
                json!({"standalone":direct.status,"changed":replaced.status}),
            );
        }
        fs::write(&file, bytes).unwrap();
        let recovered = api.call("GET", &url, Value::Null, "", 200).await;
        assert_eq!(delivery(&recovered, bytes), metadata);
        record(
            report,
            &format!("GET /platform/projects/:key/{segment}/:ver/*path"),
            metadata,
            json!({"version":expired.status,"wrong_type":mismatch.status,"replaced":changed.failure()}),
        );
    }
    let restored = api.call("GET", &frame, Value::Null, "iframe", 200).await;
    assert_eq!(delivery(&restored, HTML), served);
    let site_data = format!("/site-data/{id}");
    let cfg = api.get(&site_data).await;
    let config_file = format!("{dir}/covex-data.json");
    altered(&config_file, DATA);
    let warning = api.get(&site_data).await;
    fs::write(&config_file, DATA).unwrap();
    assert_eq!(api.get(&site_data).await, cfg);
    record(report, "GET /site-data/:id", cfg, warning);
    for (segment, dir, ext, bytes) in [
        ("cover", "covers", "svg", COVER),
        ("card", "cards", "html", CARD),
    ] {
        let file = format!("data/{dir}/{id}/{}.{ext}", sha(bytes));
        let path = format!("/platform/projects/{id}/{segment}");
        let check = api.call("GET", &path, Value::Null, "", 200).await;
        let policy = delivery(&check, bytes);
        altered(&file, bytes);
        let missing = api.call("GET", &path, Value::Null, "", 404).await;
        assert_eq!(missing.bytes, b"not found");
        fs::write(&file, bytes).unwrap();
        assert_eq!(
            delivery(&api.call("GET", &path, Value::Null, "", 200).await, bytes),
            policy
        );
        record(
            report,
            &format!("GET /platform/projects/:key/{segment}"),
            policy,
            json!({"status":missing.status,"body":String::from_utf8(missing.bytes).unwrap()}),
        );
    }
}

fn partial(removed: &Value) -> Value {
    assert!(removed["last_complete_at"].as_i64().is_some_and(|v| v > 0));
    fields(
        removed,
        &[
            "success",
            "complete",
            "studio_complete",
            "failed_reads",
            "kept_from_last_complete",
            "removed",
        ],
    )
}

fn preview(reply: super::Reply) -> Value {
    let html = String::from_utf8(reply.bytes).unwrap();
    let attr = |prefix: &str| {
        let (_, value) = html.split_once(prefix).unwrap();
        assert!(!value.contains(prefix));
        value.split_once('"').unwrap().0.to_string()
    };
    let url = attr("<link rel=\"canonical\" href=\"");
    let title = attr("<meta property=\"og:title\" content=\"");
    let summary = attr("<meta property=\"og:description\" content=\"");
    let image = attr("<meta property=\"og:image\" content=\"");
    assert_eq!(attr("<meta property=\"og:url\" content=\""), url);
    assert_eq!(attr("<meta name=\"twitter:image\" content=\""), image);
    assert_eq!(attr("<meta name=\"twitter:title\" content=\""), title);
    assert_eq!(
        attr("<meta name=\"twitter:description\" content=\""),
        summary
    );
    assert!(html.contains(&format!("<title>{title}</title>")));
    assert!(html.contains(&format!("<a href=\"{url}\">{title}</a>")));
    assert!(!html.contains("North & South") && !html.contains("KAS"));
    json!({"url":url,"title":title,"summary":summary,"image":image,
        "type":reply.headers["content-type"].to_str().unwrap(),
        "referrer":reply.headers["referrer-policy"].to_str().unwrap()})
}

async fn share(api: &Service, report: &mut Report, id: &str, cid: &str, project: &mut Value) {
    let page = format!("/og/covenant/e/{id}");
    let permalink = format!("{page}/{cid}");
    let image = format!("/og-event/{id}/card.png");
    let mut previews = Vec::new();
    for (key, url) in [
        ("GET /og/covenant/e/:id", &page),
        ("GET /og/covenant/e/:id/:cid", &permalink),
    ] {
        let response = api
            .call("GET", &format!("{url}?ignored=1"), Value::Null, "", 200)
            .await;
        previews.push((key, url, preview(response)));
    }
    let rendered = api.call("GET", &image, Value::Null, "", 200).await;
    assert_eq!(
        api.call("GET", &image, Value::Null, "", 200).await.bytes,
        rendered.bytes
    );
    let pixmap = resvg::tiny_skia::Pixmap::decode_png(&rendered.bytes).unwrap();
    let first = pixmap.pixels()[0];
    assert!(
        pixmap
            .pixels()
            .iter()
            .filter(|p| **p != first && p.alpha() > 0)
            .count()
            > 1000
    );
    previews.push((
        "GET /og-event/:id/:file",
        &image,
        json!({
            "width":pixmap.width(),"height":pixmap.height(),
            "type":rendered.headers["content-type"].to_str().unwrap(),
            "sniff":rendered.headers["x-content-type-options"].to_str().unwrap()
        }),
    ));

    // A cached PNG must not keep a hidden event in discovery. Its direct
    // link remains available to people holding the event reference.
    project["creator_hidden"] = json!({"at":121});
    save(project);
    let direct = api.get(&format!("/platform/projects/{id}")).await;
    assert_eq!(direct["project"]["creator_hidden_now"], true);
    assert_eq!(direct["project"]["listed_now"], false);
    for (key, url, public) in previews {
        let hidden = api.call("GET", url, Value::Null, "", 404).await;
        assert!(hidden.bytes.is_empty());
        record(
            report,
            key,
            public,
            json!({"status":hidden.status,
            "robots":hidden.headers["x-robots-tag"].to_str().unwrap()}),
        );
    }
}

// A closed pool cannot certify Free membership, expiry or any byte quota.
// Check the complete error envelope before testing the publication itself.
async fn unavailable_membership(api: &Service, address: &str) {
    let path = format!("/platform/storage?address={address}&network=simnet");
    let reply = api.send("GET", &path, Value::Null, "").await;
    let body = reply.json();
    assert_eq!(
        reply.status, 503,
        "closed membership database returned {body}"
    );
    let message = body["message"].as_str().unwrap();
    assert!(!message.trim().is_empty() && !message.to_ascii_lowercase().contains("free"));
    assert_eq!(
        body,
        json!({"ok":false,"error":"tier_unavailable","message":message})
    );
}

async fn inspect(api: &Service, report: &mut Report) {
    let id = "ab".repeat(32);
    let cid = "bc".repeat(32);
    let hash = "cd".repeat(32);
    let mut p = prepare(&id, &cid, &hash);
    unavailable_membership(api, p["owner_address"].as_str().unwrap()).await;
    let list = api.get("/platform/projects").await;
    assert_eq!(list["ok"], true);
    let summary = public_list(&list["projects"], &p);
    assert_eq!(
        api.get(&format!("/platform/projects?owner={OWNER}")).await,
        list
    );
    let other = api
        .get(&format!("/platform/projects?owner={}", "99".repeat(32)))
        .await;
    record(report, "GET /platform/projects", summary, other);

    let catalog = api
        .call(
            "POST",
            "/platform/catalog",
            json!({"q":"FIELD notes"}),
            "",
            200,
        )
        .await;
    let denied = api
        .call(
            "POST",
            "/platform/catalog",
            json!({"q":"x".repeat(97)}),
            "",
            400,
        )
        .await;
    record(
        report,
        "POST /platform/catalog",
        catalog.json(),
        denied.json(),
    );

    let kinds = api.get("/platform/kinds").await;
    let instance = api
        .get(&format!(
            "/platform/projects/{id}/instances?contract=Review"
        ))
        .await;
    let missing = api
        .call(
            "GET",
            "/platform/projects/missing/instances",
            Value::Null,
            "",
            404,
        )
        .await;
    record(
        report,
        "GET /platform/projects/:key/instances",
        instance,
        missing.failure(),
    );

    let hide = api
        .get(&format!("/platform/projects/{id}/hide-check"))
        .await;
    let missing = api
        .call(
            "GET",
            "/platform/projects/missing/hide-check",
            Value::Null,
            "",
            404,
        )
        .await;
    assert!(!hide["rule"].as_str().unwrap().trim().is_empty());
    record(
        report,
        "GET /platform/projects/:key/hide-check",
        fields(
            &hide,
            &[
                "ok",
                "project",
                "hidden",
                "checked",
                "can_hide",
                "reason",
                "transactions_read",
                "outside_sompi",
                "outside_addresses",
                "outside_transactions",
            ],
        ),
        missing.failure(),
    );

    let by_claim = api.get(&format!("/platform/by-claim/{hash}")).await;
    assert_eq!(
        api.get(&format!("/platform/by-claim/{cid}")).await,
        by_claim
    );
    let unknown = api
        .get(&format!("/platform/by-claim/{}", "99".repeat(32)))
        .await;
    record(report, "GET /platform/by-claim/:hash", by_claim, unknown);

    let removed = api.get("/explore/removed-pages").await;
    let method = api.unsupported("POST", "/explore/removed-pages").await;
    record(
        report,
        "GET /explore/removed-pages",
        partial(&removed),
        method,
    );

    let mut explore = api.get("/explore/bundle").await;
    explore["projects"] = public_list(&explore["projects"], &p);
    explore["removed"] = partial(&explore["removed"]);
    assert!(explore["instances"][&id]["children"]
        .as_object_mut()
        .unwrap()
        .remove("checked_at")
        .unwrap()
        .as_i64()
        .is_some_and(|v| v > 0));
    let covers = api.get("/explore/covers").await;
    assert_eq!(explore["covers_key"], covers["covers_key"]);
    let embed = format!("/platform/projects/{id}/embed");
    let details = api.get(&embed).await;

    files(api, report, &id).await;
    share(api, report, &id, &cid, &mut p).await;
    let hidden = api.get("/platform/kinds").await;
    record(report, "GET /platform/kinds", kinds, hidden);
    let mut unlisted = api.get("/explore/bundle").await;
    unlisted["removed"] = partial(&unlisted["removed"]);
    record(report, "GET /explore/bundle", explore, unlisted);
    let invisible = api.get("/explore/covers").await;
    record(report, "GET /explore/covers", covers, invisible);
    let unavailable = api.call("GET", &embed, Value::Null, "", 404).await;
    record(
        report,
        "GET /platform/projects/:key/embed",
        details,
        unavailable.unsupported(),
    );

    // A cached hint with an unavailable node is not an authoritative live coin.
    let hint = json!({"project_id":id,"covenant_id":cid,"contract":"Review",
        "txid":"11".repeat(32),"index":3,"value":"650012345","address":p["owner_address"]});
    write("data/coins.json", &json!({(&cid):hint}));
    let coin = api.get(&format!("/platform/coins/{cid}")).await;
    let unknown = api
        .call(
            "GET",
            &format!("/platform/coins/{}", "99".repeat(32)),
            Value::Null,
            "",
            404,
        )
        .await;
    record(report, "GET /platform/coins/:cid", coin, unknown.failure());
}

/// Each process runs at most once against a fresh directory, a closed SQL
/// pool and a disconnected client. Nothing in this probe opens a wallet.
#[tokio::test]
async fn published_outcomes() {
    let marker = "COVEX_PUBLICATION_FIXTURE";
    if let Ok(name) = env::var(marker) {
        let cwd = env::current_dir().unwrap();
        assert_eq!(cwd.file_name().unwrap().to_str(), Some(name.as_str()));
        assert!(name.starts_with("covex-published-") && cwd.read_dir().unwrap().next().is_none());
        for (env, dir) in [
            ("COVEX_PLATFORM_DIR", "./data"),
            ("COVEX_CLAIMS_DIR", "./claims"),
        ] {
            assert_eq!(std::env::var(env).unwrap(), dir);
            fs::create_dir(dir).unwrap();
        }
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy_with(sqlx::postgres::PgConnectOptions::new());
        pool.close().await;
        let api = Service(crate::app_router(
            pool,
            crate::wrpc::direct_client("ws://127.0.0.1:1").unwrap(),
        ));
        let mut report = Report::new();
        inspect(&api, &mut report).await;
        println!("COVEX_PUBLISHED {}", Value::Object(report));
        return;
    }
    let name = format!("covex-published-{}", uuid::Uuid::new_v4());
    let temp = env::temp_dir().join(&name);
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&temp).unwrap();
    let out = Command::new(env::current_exe().unwrap())
        .args(["--exact", TEST, "--nocapture", "--test-threads=1"])
        .env_clear()
        .env(marker, name)
        .env("COVEX_PLATFORM_DIR", "./data")
        .env("COVEX_CLAIMS_DIR", "./claims")
        .env("COVEX_TIER_PRICING_FILE", "./absent-prices.json")
        .current_dir(&temp)
        .output()
        .unwrap();
    fs::remove_dir_all(&temp).unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let actual = String::from_utf8(out.stdout).unwrap();
    let (_, raw) = actual
        .split_once("COVEX_PUBLISHED ")
        .expect("missing in-memory report");
    let result: Value = serde_json::from_str(raw.lines().next().unwrap()).unwrap();
    println!("COVEX_PUBLISHED {result}");
}
