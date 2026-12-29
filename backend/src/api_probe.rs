//! Test-only requests to the actual Axum service. The child process has no
//! inherited runtime configuration, no listener and only private scratch files.
//! The evidence collector separately requires a loopback-only network namespace.

mod additional;
mod creator;
mod indexed;
mod more;

use axum::{
    body::{to_bytes, Body},
    http::{header, HeaderMap, Request},
    Router,
};
use serde_json::{json, Map, Value};
use std::{env, fs, path::Path, process::Command, time::Duration};
use tower::ServiceExt;

type Report = Map<String, Value>;

fn record(report: &mut Report, key: &str, positive: Value, negative: Value) {
    let pair = json!({"positive": positive, "negative": negative});
    assert!(report.insert(format!("api:{key}"), pair).is_none());
}

fn fields(value: &Value, names: &[&str]) -> Value {
    Value::Object(
        names
            .iter()
            .map(|name| {
                let v = value.get(name).unwrap_or_else(|| panic!("missing {name}"));
                (name.to_string(), v.clone())
            })
            .collect(),
    )
}

fn write(path: &str, data: &Value) {
    fs::write(path, serde_json::to_vec(data).unwrap()).unwrap();
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

struct Reply {
    status: u16,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        assert_eq!(self.headers[header::CONTENT_TYPE], "application/json");
        serde_json::from_slice(&self.bytes).unwrap()
    }

    fn failure(&self) -> Value {
        let v = self.json();
        assert!(!v["message"].as_str().unwrap().trim().is_empty());
        json!({"status":self.status, "body":fields(&v, &["ok", "error"])})
    }

    fn unsupported(&self) -> Value {
        json!({"status":self.status, "bytes":self.bytes.len()})
    }
}

struct Service(Router);

impl Service {
    async fn call(&self, method: &str, path: &str, data: Value, auth: &str, status: u16) -> Reply {
        let reply = self.send(method, path, data, auth).await;
        assert_eq!(reply.status, status, "{method} {path}");
        reply
    }

    async fn send(&self, method: &str, path: &str, data: Value, auth: &str) -> Reply {
        let mut req = Request::builder().method(method).uri(path);
        if matches!(auth, "document" | "iframe") {
            req = req.header("sec-fetch-dest", auth);
        } else if !auth.is_empty() {
            req = req.header("x-covex-studio", auth);
        }
        let body = if data.is_null() {
            Body::empty()
        } else {
            req = req.header(header::CONTENT_TYPE, "application/json");
            Body::from(serde_json::to_vec(&data).unwrap())
        };
        let request = req.body(body).unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(3), self.0.clone().oneshot(request))
            .await
            .expect("handler did not finish in memory")
            .unwrap();
        let (head, body) = reply.into_parts();
        let reply = Reply {
            status: head.status.as_u16(),
            headers: head.headers,
            bytes: to_bytes(body, 1 << 20).await.unwrap().to_vec(),
        };
        assert_eq!(reply.headers[header::CACHE_CONTROL], "no-store");
        reply
    }

    async fn get(&self, path: &str) -> Value {
        self.call("GET", path, Value::Null, "", 200).await.json()
    }

    async fn unsupported(&self, method: &str, path: &str) -> Value {
        self.call(method, path, Value::Null, "", 405)
            .await
            .unsupported()
    }
}

fn price_data(body: &Value) -> Value {
    let mut result = fields(body, &["currency", "on_sale", "quote_valid_until"]);
    result["rate"] = body["rate"]["status"].clone();
    let mut tiers = Vec::new();
    for row in body["tiers"].as_array().unwrap() {
        let mut item = fields(
            row,
            &[
                "name",
                "storage_bytes",
                "price_kas_exact",
                "price_sompi_exact",
                "price_kas",
                "price_sompi",
            ],
        );
        // Preserve the actual legacy decimal on the wire, without passing a
        // floating point amount into the evidence catalog.
        if item["price_kas"].is_number() {
            item["price_kas"] = json!(item["price_kas"].to_string());
        }
        item["reason"] = json!(row["unavailable_reason"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty()));
        tiers.push(item);
    }
    result["tiers"] = json!(tiers);
    result
}

async fn capabilities(api: &Service, report: &mut Report) {
    let health = api.get("/health").await;
    let mut state = fields(
        &health,
        &[
            "status",
            "network",
            "oracle_key_mode",
            "oracle_pubkey",
            "oracle_scheme",
            "networks_configured",
            "mainnet_ready",
            "submit_ready",
        ],
    );
    state["build"] = json!(
        health["git_commit_full"].as_str() == Some(env!("COVEX_BUILD_GIT_COMMIT"))
            && env!("COVEX_BUILD_GIT_COMMIT") != "unknown"
    );
    record(
        report,
        "GET /health",
        state,
        api.unsupported("POST", "/health").await,
    );
    record(
        report,
        "GET /protocol-limits",
        api.get("/protocol-limits").await,
        api.unsupported("POST", "/protocol-limits").await,
    );
    let status = api.get("/external-crosscheck").await;
    record(
        report,
        "GET /external-crosscheck",
        fields(&status, &["enabled", "third_party", "available", "verdict"]),
        api.unsupported("POST", "/external-crosscheck").await,
    );

    write(
        "prices.json",
        &json!({"currency":"KAS", "tiers":{"EXPLORER":0, "BUILDER":3.25, "PRO":14, "MAX":70.01}}),
    );
    let quoted = price_data(&api.get("/tiers").await);
    fs::remove_file("prices.json").unwrap();
    let missing = price_data(&api.get("/tiers").await);
    record(report, "GET /tiers", quoted, missing);

    let catalog = api.get("/covenant/catalog?network=mainnet").await;
    let rows = catalog["catalog"].as_array().unwrap();
    let take = |ids: &[&str]| {
        let mut result = Map::new();
        for id in ids {
            let entries: Vec<_> = rows.iter().filter(|r| r["id"] == *id).collect();
            assert_eq!(entries.len(), 1);
            let e = entries[0];
            result.insert(id.to_string(), json!({
                "available": e["available"],
                "reason": e["gated_reason"].as_str().is_some_and(|reason| !reason.trim().is_empty())
            }));
        }
        json!({"network":catalog["network"], "items":result})
    };
    record(
        report,
        "GET /covenant/catalog",
        take(&[
            "p2sh_timelock",
            "p2sh_multisig",
            "p2sh_hashlock",
            "p2sh_htlc",
        ]),
        take(&[
            "oracle_enforced",
            "oracle_escrow",
            "p2sh_timedecay",
            "p2sh_zk_chess_event",
            "p2sh_zk_market_escrow",
        ]),
    );
}

async fn scripts(api: &Service, report: &mut Report) {
    let dis = "/script/disassemble";
    let good = api
        .call("POST", dis, json!({"script_hex":"0x515293"}), "", 200)
        .await
        .json();
    let mut outcome = fields(
        &good,
        &["ok", "byte_len", "opcode_count", "toccata", "error"],
    );
    outcome["tokens"] = Value::Array(
        good["tokens"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| fields(t, &["offset", "opcode", "size"]))
            .collect(),
    );
    let bad = api
        .call("POST", dis, json!({"script_hex":"0x"}), "", 400)
        .await;
    record(
        report,
        "POST /script/disassemble",
        outcome,
        json!({"status":bad.status,"body":bad.json()}),
    );
    let dec = "/script/decompile";
    let good = api
        .call("POST", dec, json!({"redeem_hex":"51"}), "", 200)
        .await
        .json();
    let mut outcome = fields(&good, &["ok", "commitment_match"]);
    outcome["decoded"] = fields(
        &good["decoded"],
        &[
            "matched", "kind", "verified", "params", "branches", "byte_len",
        ],
    );
    let bad = api
        .call("POST", dec, json!({"redeem_hex":""}), "", 400)
        .await;
    record(
        report,
        "POST /script/decompile",
        outcome,
        json!({"status":bad.status,"body":bad.json()}),
    );
}

fn one_child(root: &str) -> std::path::PathBuf {
    let children: Vec<_> = fs::read_dir(root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(children.len(), 1);
    children[0].clone()
}

// Synthetic owners exist only inside this child. No wallet, key material,
// signature, RPC or session-opening endpoint participates in these requests.
fn sessions() -> [String; 3] {
    use sha2::{Digest, Sha256};
    let mut store = Map::new();
    let mut seed = |address: &str, exp: i64| {
        let session = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let hash = hex::encode(Sha256::digest(session.as_bytes()));
        store.insert(hash, json!({"address":address, "exp":exp}));
        session
    };
    let time = chrono::Utc::now().timestamp();
    let ids = [
        seed("fixture-owner", time + 3600),
        seed("fixture-other", time + 3600),
        seed("fixture-expired", time - 3600),
    ];
    fs::create_dir("data/studio").unwrap();
    write("data/studio/sessions.json", &Value::Object(store));
    ids
}

// Start from the exact layout written by earlier Studio releases. No staged
// files, revision guards, upload identifiers or metadata have been backfilled.
fn studio_digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

async fn workspace_conflicts(api: &Service, owner: &str, report: &mut Report) {
    // This legacy client is a distinct visitor in the in-memory service.
    // Keep the normal per-visitor write throttle on for both test clients.
    let api = Service(
        api.0
            .clone()
            .layer(axum::Extension(axum::extract::ConnectInfo(
                std::net::SocketAddr::from(([127, 0, 0, 1], 8080)),
            ))),
    );
    let list = "/platform/studio/projects";
    let cid = "b9".repeat(32);
    let path = format!("{list}/{cid}");
    let file = format!("{path}/file/index.html");
    let snap = format!("{path}/snapshot");
    let root = one_child("data/studio/w").join(&cid);
    let manifest = root.join("project.json");
    let page = root.join("files/index.html");
    let view = "ba".repeat(16);
    let original = json!({
        "cid":cid, "owner":"fixture-owner", "created":1, "updated":2, "rev":7,
        "view":view, "meta":{"name":"Legacy"},
        "files":{"index.html":{"size":6,"sha256":studio_digest(b"before")}}
    });
    let seed = || {
        if root.exists() {
            fs::remove_dir_all(&root).unwrap();
        }
        fs::create_dir_all(root.join("files")).unwrap();
        fs::create_dir_all(root.join("staging")).unwrap();
        write(manifest.to_str().unwrap(), &original);
        fs::write(&page, b"before").unwrap();
    };
    let intact = || {
        manifest.exists()
            && read(&manifest) == original
            && fs::read(&page).is_ok_and(|bytes| bytes == b"before")
    };
    let result = |reply: Reply| {
        let v = reply.json();
        if reply.status != 200 {
            assert!(
                v["message"].as_str().is_some_and(|s| !s.trim().is_empty()),
                "missing explanation on status {} error {}",
                reply.status,
                v["error"]
            );
            assert!(
                v.get("project").is_none() && v.get("view").is_none() && v.get("data").is_none()
            );
        }
        json!([reply.status, v["error"], intact()])
    };

    let mut conflicts = Map::new();
    for (name, method, uri, data) in [
        ("unguarded_put", "PUT", &path, json!({"meta":{}})),
        (
            "unguarded_file",
            "POST",
            &file,
            json!({"data":"YWJj","sha256":studio_digest(b"abc")}),
        ),
        (
            "unguarded_snapshot",
            "POST",
            &snap,
            json!({"label":"Missing revision"}),
        ),
        ("unguarded_remove", "POST", &file, json!({"delete":true})),
        (
            "stale_put",
            "PUT",
            &path,
            json!({"meta":{},"expected_rev":6,"expected_view":view}),
        ),
        (
            "duplicate_create",
            "PUT",
            &path,
            json!({"meta":{},"expected_rev":0}),
        ),
        (
            "stale_snapshot",
            "POST",
            &snap,
            json!({"label":"Old tab","expected_rev":6,"expected_view":view}),
        ),
        (
            "stale_file",
            "POST",
            &file,
            json!({"data":"YWJj","sha256":studio_digest(b"abc"),"expected_rev":6,"expected_view":view}),
        ),
        (
            "stale_remove",
            "POST",
            &file,
            json!({"delete":true,"expected_rev":6,"expected_view":view}),
        ),
        (
            "old_view",
            "POST",
            &file,
            json!({"delete":true,"expected_rev":7,"expected_view":"bb".repeat(16)}),
        ),
        (
            "wrong_digest",
            "POST",
            &file,
            json!({"data":"YWJj","sha256":studio_digest(b"abd"),"expected_rev":7,"expected_view":view}),
        ),
        (
            "junk_after_padding",
            "POST",
            &file,
            json!({"data":"YQ=A","sha256":studio_digest(b"a"),"expected_rev":7,"expected_view":view}),
        ),
        (
            "offset_without_total",
            "POST",
            &file,
            json!({"data":"YWJj","sha256":studio_digest(b"abc"),"offset":1,"expected_rev":7,"expected_view":view}),
        ),
        (
            "stale_delete",
            "DELETE",
            &path,
            json!({"expected_rev":6,"expected_view":view}),
        ),
        ("unguarded_delete", "DELETE", &path, Value::Null),
    ] {
        seed();
        conflicts.insert(
            name.into(),
            result(api.send(method, uri, data, owner).await),
        );
    }
    let piece = |id: &str, at: usize, data: &str, content: &[u8]| {
        json!({
            "offset":at, "total":6, "data":data, "upload_id":id.repeat(16),
            "expected_rev":7, "expected_view":view, "sha256":studio_digest(content)
        })
    };
    seed();
    let loaded = api
        .call("GET", &format!("{path}?files=1"), Value::Null, owner, 200)
        .await
        .json();
    assert_eq!(loaded["project"]["data"]["index.html"], "YmVmb3Jl");
    api.call("POST", &file, piece("a1", 0, "QUFB", b"AAAaaa"), owner, 200)
        .await;
    api.call("POST", &file, piece("b2", 0, "QkJC", b"BBBbbb"), owner, 200)
        .await;
    let interrupted = api
        .send("POST", &file, piece("a1", 3, "YWFh", b"AAAaaa"), owner)
        .await;
    conflicts.insert("mixed_tabs".into(), result(interrupted));
    let intermediate = fs::read_to_string(&page).unwrap();

    let trial = |path: &Path| fs::read_to_string(path).unwrap();
    let staged = root.join("staging/upload");
    let identity = root.join("staging/identity.json");
    let stored = || read(&manifest);
    let load = format!("{path}?files=1");
    let preview = |rev: u64| format!("/platform/studio/view/{view}/{rev}/index.html");
    // A competing transfer cannot steal the pending ID or reuse its offset
    // under a different path, total, digest or workspace generation.
    let mut altered = piece("b2", 3, "YmJi", b"BBBbbb");
    altered["total"] = json!(7);
    for (name, uri, body) in [
        (
            "other_path",
            format!("{path}/file/page.html"),
            piece("b2", 3, "YmJi", b"BBBbbb"),
        ),
        ("other_id", file.clone(), piece("a1", 3, "YmJi", b"BBBbbb")),
        ("other_total", file.clone(), altered),
        (
            "other_digest",
            file.clone(),
            piece("b2", 3, "YmJi", b"BBBxxx"),
        ),
    ] {
        conflicts.insert(
            name.into(),
            result(api.send("POST", &uri, body, owner).await),
        );
    }
    assert_eq!(trial(&staged), "BBB");
    let prior = api
        .call("GET", &preview(7), Value::Null, "iframe", 200)
        .await;
    assert_eq!(prior.bytes, b"before");
    let last = api
        .call("POST", &file, piece("b2", 3, "YmJi", b"BBBbbb"), owner, 200)
        .await
        .json();
    assert_eq!(last["view"], view);
    let reopened = api.call("GET", &load, Value::Null, owner, 200).await.json();
    let committed = json!({"rev":last["rev"],"actual":trial(&page),"data":reopened["project"]["data"],
        "staged":staged.exists() || identity.exists(),"internal":stored().get("pending_file").is_some()});

    // A client that resends the same intermediate piece after a lost
    // acknowledgement does not append it twice.
    seed();
    let a = piece("ac", 0, "QUE=", b"AAAaaa");
    let b = piece("ac", 2, "QWE=", b"AAAaaa");
    let c = piece("ac", 4, "YWE=", b"AAAaaa");
    for (body, next) in [(a, 2), (b.clone(), 4), (b, 4)] {
        let out = api.call("POST", &file, body, owner, 200).await.json();
        assert_eq!(out["next"], next);
        assert!(intact());
    }
    api.call("POST", &file, c, owner, 200).await;
    assert_eq!(trial(&page), "AAAaaa");

    // A real metadata change retires an in-progress transfer. Stored bytes
    // remain the old bytes until a valid new file has finished.
    seed();
    api.call("POST", &file, piece("a1", 0, "QUFB", b"AAAaaa"), owner, 200)
        .await;
    let meta = json!({"meta":{"name":"Revised"},"expected_rev":7,"expected_view":view});
    let changed = api
        .call("PUT", &path, meta.clone(), owner, 200)
        .await
        .json();
    assert_eq!(changed["view"], view);
    assert_eq!(changed["rev"], 8);
    assert!(!staged.exists() && !identity.exists());
    let old_upload = api
        .call("POST", &file, piece("a1", 3, "YWFh", b"AAAaaa"), owner, 409)
        .await;
    let updated = api.call("GET", &load, Value::Null, owner, 200).await.json();
    let remove = json!({"delete":true,"expected_rev":8,"expected_view":view});
    let removed = api.call("POST", &file, remove, owner, 200).await.json();
    let after = api.call("GET", &load, Value::Null, owner, 200).await.json();
    let deleted = json!({"metadata":updated["project"]["meta"],"old_upload":old_upload.failure(),
        "before":updated["project"]["data"],"after":after["project"]["data"],"rev":removed["rev"],
        "exists":page.exists()});

    seed();
    let edit =
        json!({"data":"YWJj","sha256":studio_digest(b"abc"),"expected_rev":7,"expected_view":view});
    let (a, b) = tokio::join!(
        api.send("POST", &file, edit, owner),
        api.send("PUT", &path, meta, owner)
    );
    let mut statuses = [a.status, b.status];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    let project = stored();
    assert_eq!(project["rev"], 8);
    let correct = if a.status == 200 {
        trial(&page) == "abc" && project["meta"] == original["meta"]
    } else {
        trial(&page) == "before" && project["meta"]["name"] == "Revised"
    };
    assert!(correct);

    // Reconstruct both possible interruption points using the private
    // journal. The next reader must complete the selected revision and must
    // never expose a pending path, mixed data or the earlier preview URL.
    let mut recovered = Vec::new();
    for state in [
        "pre_commit",
        "pre_rename",
        "post_rename",
        "delete",
        "post_delete",
        "damaged",
    ] {
        seed();
        let mut next = original.clone();
        next["rev"] = json!(8);
        next["pending_file"] =
            json!({"name":"index.html","previous":original["files"]["index.html"]});
        next["files"]["index.html"] = json!({"size":3,"sha256":studio_digest(b"abc")});
        match state {
            "pre_commit" | "pre_rename" => fs::write(&staged, b"abc").unwrap(),
            "post_rename" => fs::write(&page, b"abc").unwrap(),
            "damaged" => fs::write(&staged, b"abd").unwrap(),
            _ => {
                next["files"] = json!({});
                if state == "post_delete" {
                    fs::remove_file(&page).unwrap();
                }
            }
        }
        if state == "pre_commit" {
            write(root.join("project.json.next").to_str().unwrap(), &next);
        } else {
            write(manifest.to_str().unwrap(), &next);
        }
        let display = api.send("GET", &preview(8), Value::Null, "iframe").await;
        let reply = api.send("GET", &load, Value::Null, owner).await;
        let value = reply.json();
        assert!(value["project"].get("pending_file").is_none());
        recovered.push(
            json!({"state":state,"status":reply.status,"preview":display.status,
            "rev":value["project"]["rev"],"data":value["project"]["data"],
            "disk":fs::read_to_string(&page).ok()}),
        );
    }
    report["api:POST /platform/studio/projects/:cid/file/*path"]["positive"]["staged_save"] =
        json!({"committed":committed,"delete":deleted,"writers":statuses,"recovery":recovered});

    // Block manifest replacement while leaving file and staging directories
    // writable. The old bytes must remain readable after every failure.
    for (name, method, uri, body) in [
        (
            "failed_file",
            "POST",
            &file,
            json!({"data":"YWJj","sha256":studio_digest(b"abc"),"expected_rev":7,"expected_view":view}),
        ),
        (
            "failed_remove",
            "POST",
            &file,
            json!({"delete":true,"expected_rev":7,"expected_view":view}),
        ),
        (
            "failed_meta",
            "PUT",
            &path,
            json!({"meta":{},"expected_rev":7,"expected_view":view}),
        ),
    ] {
        seed();
        let blocked = root.join("project.json.next");
        fs::create_dir(&blocked).unwrap();
        #[cfg(unix)]
        let original_mode = fs::metadata(&root).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o500)).unwrap();
        }
        let reply = api.send(method, uri, body, owner).await;
        #[cfg(unix)]
        fs::set_permissions(&root, original_mode).unwrap();
        fs::remove_dir(&blocked).unwrap();
        conflicts.insert(name.into(), result(reply));
    }
    assert!(conflicts.values().all(|v|v[0]!=200 && v[2]==true),
        "workspace guards did not protect the old revision: {conflicts:?}, interleaved page {intermediate:?}");
    report["api:POST /platform/studio/projects/:cid/file/*path"]["negative"]["conflicts"] =
        Value::Object(conflicts);
}

// Check the replacement manifest, two files and the old preview after
// a move. A denied operation must leave all three unchanged.
async fn workspace_rename(api: &Service, owner: &str, other: &str, report: &mut Report) {
    // Exercise the file move as a separate visitor, preserving throttles.
    let api = Service(
        api.0
            .clone()
            .layer(axum::Extension(axum::extract::ConnectInfo(
                std::net::SocketAddr::from(([127, 0, 0, 3], 8080)),
            ))),
    );
    let cid = "e6".repeat(32);
    let path = format!("/platform/studio/projects/{cid}");
    let opened = api
        .call(
            "PUT",
            &path,
            json!({"expected_rev":0,"meta":{"name":"Move"}}),
            owner,
            200,
        )
        .await
        .json();
    let view = opened["view"].as_str().unwrap();
    let file = |name: &str| format!("{path}/file/{name}");
    let from = "draft.html";
    let to = "pages/notes.html";
    for (name, rev, data, bytes) in [
        (from, 1, "YmVmb3Jl", b"before"),
        ("index.html", 2, "aG9tZSEh", b"home!!"),
    ] {
        let body = json!({"expected_rev":rev,"expected_view":view,"upload_id":format!("{rev:032x}"),
            "sha256":studio_digest(bytes),"offset":0,"total":bytes.len(),"data":data});
        api.call("POST", &file(name), body, owner, 200).await;
    }
    let root = one_child("data/studio/w").join(&cid);
    let manifest = root.join("project.json");
    let files = root.join("files");
    let original = read(&manifest);
    let url = format!("{path}/rename");
    let request = json!({"from":from,"to":to,"size":6,"sha256":studio_digest(b"before"),
                       "expected_view":view,"expected_rev":3});
    let mut failures = Map::new();
    for (name, session, key, value, expected) in [
        ("other", other, "size", json!(6), 404),
        ("unguarded", owner, "expected_rev", Value::Null, 428),
        ("stale", owner, "expected_rev", json!(2), 409),
        (
            "generation",
            owner,
            "expected_view",
            json!("00".repeat(16)),
            409,
        ),
        (
            "changed",
            owner,
            "sha256",
            json!(studio_digest(b"after!")),
            409,
        ),
        ("size", owner, "size", json!(5), 409),
        ("missing", owner, "from", json!("gone.html"), 409),
        ("same", owner, "to", json!(from), 400),
        ("occupied", owner, "to", json!("index.html"), 409),
    ] {
        let mut bad = request.clone();
        bad[key] = value;
        let reply = api.call("POST", &url, bad, session, expected).await;
        assert_eq!(read(&manifest), original);
        assert_eq!(fs::read(files.join(from)).unwrap(), b"before");
        assert_eq!(fs::read(files.join("index.html")).unwrap(), b"home!!");
        assert!(!files.join(to).exists());
        failures.insert(name.into(), reply.failure());
    }
    let renamed = api
        .call("POST", &url, request.clone(), owner, 200)
        .await
        .json();
    let saved = read(&manifest);
    let stale = api.call("POST", &url, request, owner, 409).await;
    assert_eq!(read(&manifest), saved);
    failures.insert("repeat".into(), stale.failure());
    let load = api
        .call("GET", &format!("{path}?files=1"), Value::Null, owner, 200)
        .await
        .json();
    let old = api
        .call(
            "GET",
            &format!("/platform/studio/view/{view}/3/{from}"),
            Value::Null,
            "iframe",
            409,
        )
        .await;
    let new = api
        .call(
            "GET",
            &format!("/platform/studio/view/{view}/4/{to}"),
            Value::Null,
            "iframe",
            200,
        )
        .await;
    let result = json!({
        "reply":fields(&renamed,&["ok","rev","from","to","size","sha256"]),
        "same_view":renamed["view"]==view && saved["view"]==view,
        "manifest":saved["files"],"old_preview":old.status,"data":load["project"]["data"],
        "rev":load["project"]["rev"],"preview":String::from_utf8(new.bytes).unwrap(),
        "old_file":files.join(from).exists(),"pending":saved.get("pending_rename").is_some()
    });
    record(
        report,
        "POST /platform/studio/projects/:cid/rename",
        result,
        Value::Object(failures),
    );
}

// Check the browser's real piece size, an empty file, deletion of a nested
// asset, snapshot retention and a stale writer after deleting and recreating
// the same covenant. All bytes and owner identities are synthetic.
async fn workspace_revision_edges(api: &Service, owner: &str) {
    let path = format!("/platform/studio/projects/{}", "d5".repeat(32));
    let api = Service(
        api.0
            .clone()
            .layer(axum::Extension(axum::extract::ConnectInfo(
                std::net::SocketAddr::from(([127, 0, 0, 2], 8080)),
            ))),
    );
    let create = json!({"expected_rev":0,"meta":{"name":"Media"}});
    let project = api
        .call("PUT", &path, create.clone(), owner, 200)
        .await
        .json();
    let v = &project["view"];
    let file = format!("{path}/file/public/media/readme.txt");
    let page = format!("{path}?files=1");
    let root = one_child("data/studio/w").join("d5".repeat(32));
    let upload_id = "ad".repeat(16);
    let mut bytes = vec![b'a'; 384 * 1024];
    bytes.extend(b"xyz");
    let sha256 = studio_digest(&bytes);
    let piece = |at: usize, data: String| {
        json!({
            "expected_rev":1,"expected_view":v,"sha256":sha256,"upload_id":upload_id,
            "total":bytes.len(),"offset":at,"data":data
        })
    };
    let started = api
        .call(
            "POST",
            &file,
            piece(0, "YWFh".repeat(128 * 1024)),
            owner,
            200,
        )
        .await
        .json();
    assert_eq!(started, json!({"ok":true,"next":384*1024}));
    // A snapshot during an upload may contain only the last committed
    // revision. It cannot consume, replace or publish partial bytes.
    let snap = format!("{path}/snapshot");
    let initial = api
        .call(
            "POST",
            &snap,
            json!({"expected_view":v,"expected_rev":1}),
            owner,
            200,
        )
        .await
        .json();
    assert_eq!(initial["rev"], 1);
    let version = api
        .call(
            "GET",
            &format!("{path}/versions/1"),
            Value::Null,
            owner,
            200,
        )
        .await
        .json();
    assert_eq!(version["version"]["data"], json!({}));
    let completed = api
        .call("POST", &file, piece(384 * 1024, "eHl6".into()), owner, 200)
        .await
        .json();
    assert_eq!(completed["rev"], 2);
    assert_eq!(
        fs::read(root.join("files/public/media/readme.txt")).unwrap(),
        bytes
    );
    let empty = json!({"data":"","sha256":studio_digest(b""),"expected_rev":2,"expected_view":v});
    api.call("POST", &file, empty, owner, 200).await;
    let loaded = api.call("GET", &page, Value::Null, owner, 200).await.json();
    assert_eq!(
        loaded["project"]["data"],
        json!({"public/media/readme.txt":""})
    );
    api.call(
        "POST",
        &file,
        json!({"delete":true,"expected_view":v,"expected_rev":3}),
        owner,
        200,
    )
    .await;
    assert!(!root.join("files/public").exists());
    let versions = root.join("versions");
    let mut version = version["version"].clone();
    for n in 2..=60 {
        version["n"] = json!(n);
        write(
            versions.join(format!("{n}.json")).to_str().unwrap(),
            &version,
        );
    }
    let guard = json!({"expected_view":v,"expected_rev":4});
    fs::create_dir(versions.join("61.json.next")).unwrap();
    api.call("POST", &snap, guard.clone(), owner, 500).await;
    assert!(versions.join("1.json").exists());
    fs::remove_dir(versions.join("61.json.next")).unwrap();
    write(versions.join("61.json.next").to_str().unwrap(), &version);
    let listed = api
        .call("GET", &format!("{path}/versions"), Value::Null, owner, 200)
        .await
        .json();
    assert_eq!(listed["versions"].as_array().unwrap().len(), 60);
    let saved = api
        .call("POST", &snap, guard.clone(), owner, 200)
        .await
        .json();
    assert_eq!(saved["n"], 61);
    assert!(!versions.join("1.json").exists());
    assert_eq!(versions.read_dir().unwrap().count(), 60);
    api.call("DELETE", &path, guard, owner, 200).await;
    let replacement = api.call("PUT", &path, create, owner, 200).await.json();
    assert_ne!(&replacement["view"], v);
    let old = json!({"expected_rev":1,"expected_view":v});
    for (method, uri, body) in [
        ("POST", &file, piece(384 * 1024, "eHl6".into())),
        ("POST", &snap, old.clone()),
        ("DELETE", &path, old),
    ] {
        let stale = api.call(method, uri, body, owner, 409).await.json();
        assert_eq!(stale["error"], "revision_conflict");
    }
    let reopened = api.call("GET", &page, Value::Null, owner, 200).await.json();
    assert_eq!(reopened["project"]["rev"], 1);
    assert_eq!(reopened["project"]["data"], json!({}));
}

async fn studio(api: &Service, report: &mut Report) {
    let address = format!("kaspa:{}", "q".repeat(55));
    let challenge = "/platform/studio/challenge";
    let good = api.get(&format!("{challenge}?address={address}")).await;
    let nonce = good["nonce"].as_str().unwrap();
    let message = format!("Covex Studio\npurpose: workspace\naddress: {address}\nnonce: {nonce}");
    let other = api.get(&format!("{challenge}?address={address}")).await;
    let bad = api
        .call(
            "GET",
            &format!("{challenge}?address=invalid"),
            Value::Null,
            "",
            400,
        )
        .await;
    record(
        report,
        "GET /platform/studio/challenge",
        json!({"ok":good["ok"],"message":good["message"]==message,
                  "unique":uuid::Uuid::parse_str(nonce).is_ok() && good["nonce"]!=other["nonce"],
                  "sessions":Path::new("data/studio/sessions.json").exists()}),
        bad.failure(),
    );

    let [owner, different, expired] = sessions();
    let me = "/platform/studio/me";
    let who = api.call("GET", me, Value::Null, &owner, 200).await.json();
    let ended = api.call("GET", me, Value::Null, &expired, 401).await;
    let anonymous = api.call("GET", me, Value::Null, "", 401).await;
    record(
        report,
        "GET /platform/studio/me",
        who,
        json!({"expired":ended.failure(),"anonymous":anonymous.failure()}),
    );

    let cid = "a7".repeat(32);
    let list = "/platform/studio/projects";
    let path = format!("{list}/{cid}");
    let put = api
        .call(
            "PUT",
            &path,
            json!({"expected_rev":0,"meta":{"name":"North", "title":"Field notes"}}),
            &owner,
            200,
        )
        .await
        .json();
    let root = one_child("data/studio/w").join(&cid);
    let project = root.join("project.json");
    let stored = read(&project);
    let reject = api
        .call("PUT", &path, json!({"meta":"bad"}), &owner, 400)
        .await;
    record(
        report,
        "PUT /platform/studio/projects/:cid",
        json!({"ok":put["ok"],"revision":put["project"]["rev"],
                  "stored":fields(&stored,&["cid","owner","rev","meta","files"])}),
        json!({"rejected":reject.failure(),"unchanged":stored==read(&project)}),
    );

    // Start a real two-part transfer. Out-of-order bytes must leave the
    // preceding part intact and cannot make an incomplete draft visible.
    let upload = format!("{path}/file/index.html");
    let page = root.join("files/index.html");
    let piece = |at: usize, data: &str| json!({"data":data,"total":12,"offset":at,"expected_rev":1,"expected_view":put["view"],"upload_id":"c3".repeat(16),"sha256":studio_digest(b"<p>First</p>")});
    let partial = api
        .call("POST", &upload, piece(0, "PHA+"), &owner, 200)
        .await
        .json();
    let gap = api
        .call("POST", &upload, piece(6, "PHA+"), &owner, 409)
        .await;
    let after_gap = json!({"rejected":gap.failure(), "published":page.exists(),
                           "unchanged":stored==read(&project),
                           "staged":fs::read_to_string(root.join("staging/upload")).unwrap()});
    let save = api
        .call("POST", &upload, piece(3, "Rmlyc3Q8L3A+"), &owner, 200)
        .await
        .json();
    let saved = read(&project);
    record(
        report,
        "POST /platform/studio/projects/:cid/file/*path",
        json!({"part":partial, "final":fields(&save,&["ok","rev"]),
                  "disk":fs::read_to_string(&page).unwrap(),"manifest":saved["files"],
                  "staged":root.join("staging/upload").exists()}),
        after_gap,
    );

    let gallery = api.call("GET", list, Value::Null, &owner, 200).await.json();
    let another = api
        .call("GET", list, Value::Null, &different, 200)
        .await
        .json();
    let summaries: Vec<_> = gallery["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            assert!(v.get("data").is_none() && v.get("view").is_none());
            fields(v, &["cid", "name", "title", "files", "rev"])
        })
        .collect();
    record(
        report,
        "GET /platform/studio/projects",
        json!({"ok":gallery["ok"],"projects":summaries}),
        another,
    );

    let reopen = format!("{path}?files=1");
    let loaded = api
        .call("GET", &reopen, Value::Null, &owner, 200)
        .await
        .json();
    let absent = api.call("GET", &reopen, Value::Null, &different, 404).await;
    record(
        report,
        "GET /platform/studio/projects/:cid",
        fields(
            &loaded["project"],
            &["cid", "owner", "rev", "files", "data", "meta"],
        ),
        absent.failure(),
    );

    let view = put["view"].as_str().unwrap();
    let uri = format!("/platform/studio/view/{view}/2/index.html");
    let shown = api.call("GET", &uri, Value::Null, "iframe", 200).await;
    let csp = shown.headers["content-security-policy"].to_str().unwrap();
    let denied = api.call("GET", &uri, Value::Null, "document", 403).await;
    let frame = json!({"status":shown.status, "html":String::from_utf8(shown.bytes).unwrap(),
                       "type":shown.headers[header::CONTENT_TYPE].to_str().unwrap(),
                       "sandbox":csp.contains("sandbox ") && !csp.contains("allow-same-origin"),
                       "network":csp.matches(&format!("/studio/view/{view}/2/")).count()==3
                                  && !csp.contains(&format!("/studio/view/{view}/ ")),
                       "cached":shown.headers[header::CACHE_CONTROL]!="no-store"});
    let direct = json!({"status":denied.status,"body":String::from_utf8(denied.bytes).unwrap()});

    let snap = format!("{path}/snapshot");
    let versions = format!("{path}/versions");
    let first = api
        .call(
            "POST",
            &snap,
            json!({"label":"First\n version","expected_rev":2,"expected_view":view}),
            &owner,
            200,
        )
        .await
        .json();
    let old = read(&root.join("versions/1.json"));
    let rejected = api
        .call("POST", &snap, json!({"label":"Other"}), &different, 404)
        .await;
    record(
        report,
        "POST /platform/studio/projects/:cid/snapshot",
        json!({"created":fields(&first,&["ok","n","rev"]), "same_view":first["view"]==view, "stored":fields(&old,&["n","rev","label","data","files","meta"])}),
        json!({"rejected":rejected.failure(), "unchanged":old==read(&root.join("versions/1.json")),
                  "versions":fs::read_dir(root.join("versions")).unwrap().count()}),
    );
    let replace = api
        .call(
            "POST",
            &upload,
            json!({"data":"PHA+U2Vjb25kPC9wPg==","sha256":studio_digest(b"<p>Second</p>"),"expected_rev":2,"expected_view":view}),
            &owner,
            200,
        )
        .await
        .json();
    assert_eq!(replace["rev"], 3);
    let second = api
        .call(
            "POST",
            &snap,
            json!({"label":"Second","expected_rev":3,"expected_view":view}),
            &owner,
            200,
        )
        .await
        .json();
    assert_eq!(second["n"], 2);
    let all = api
        .call("GET", &versions, Value::Null, &owner, 200)
        .await
        .json();
    let empty = api
        .call("GET", &versions, Value::Null, &different, 200)
        .await
        .json();
    let rows: Vec<_> = all["versions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            assert!(v.get("data").is_none());
            fields(v, &["n", "rev", "label", "files"])
        })
        .collect();
    record(
        report,
        "GET /platform/studio/projects/:cid/versions",
        json!({"ok":all["ok"],"versions":rows}),
        empty,
    );

    let old_path = format!("{versions}/1");
    let chosen = api
        .call("GET", &old_path, Value::Null, &owner, 200)
        .await
        .json();
    let other_copy = api
        .call("GET", &old_path, Value::Null, &different, 404)
        .await;
    let missing = api
        .call("GET", &format!("{versions}/3"), Value::Null, &owner, 404)
        .await;
    record(
        report,
        "GET /platform/studio/projects/:cid/versions/:n",
        json!({"revision":fields(&chosen["version"],&["n","rev","label","data","files","meta"]),
                  "current":fs::read_to_string(&page).unwrap(),"preserved":chosen["version"]==old}),
        json!({"missing":missing.failure(),"other":other_copy.failure()}),
    );

    // The old URL must not load a newer revision. Damage the current file
    // once by removing it, once with an equal-sized but incorrect copy.
    let stale = api.send("GET", &uri, Value::Null, "iframe").await;
    let current_uri = format!("/platform/studio/view/{view}/3/index.html");
    let second_bytes = fs::read(&page).unwrap();
    let mut opens = Vec::new();
    let mut snapshots = Vec::new();
    let mut previews = Vec::new();
    let outcome = |reply: Reply| {
        let v = reply.json();
        json!({"status":reply.status, "ok":v["ok"], "code":v["error"],
               "message":v["message"].as_str().is_some_and(|s| !s.trim().is_empty()),
               "partial":v.get("project").is_some() || v.get("version").is_some()})
    };
    for missing in [true, false] {
        if missing {
            fs::remove_file(&page).unwrap();
        } else {
            fs::write(&page, vec![b'!'; second_bytes.len()]).unwrap();
        }
        opens.push(outcome(api.send("GET", &reopen, Value::Null, &owner).await));
        snapshots.push(outcome(
            api.send(
                "POST",
                &snap,
                json!({"label":"Interrupted","expected_rev":3,"expected_view":view}),
                &owner,
            )
            .await,
        ));
        let preview = api.send("GET", &current_uri, Value::Null, "iframe").await;
        previews.push(preview.status);
    }
    fs::write(&page, &second_bytes).unwrap();
    let restored = api
        .call("GET", &reopen, Value::Null, &owner, 200)
        .await
        .json();
    let saved_version = root.join("versions/1.json");
    let mut damaged = old.clone();
    damaged["data"] = json!({});
    write(saved_version.to_str().unwrap(), &damaged);
    let broken_version = outcome(api.send("GET", &old_path, Value::Null, &owner).await);
    write(saved_version.to_str().unwrap(), &old);
    report["api:GET /platform/studio/projects/:cid"]["negative"] =
        json!({"other":absent.failure(),"damaged":opens,"restored":restored["project"]["data"]});
    report["api:POST /platform/studio/projects/:cid/snapshot"]["negative"]["damaged"] = json!({"responses":snapshots, "versions":fs::read_dir(root.join("versions")).unwrap().count()});
    report["api:GET /platform/studio/projects/:cid/versions/:n"]["negative"]["damaged"] =
        broken_version;

    // An interrupted record must never look like a brand-new workspace.
    let intact = fs::read(&project).unwrap();
    fs::write(&project, b"{").unwrap();
    let broken_open = outcome(api.send("GET", &reopen, Value::Null, &owner).await);
    let attempted = outcome(
        api.send(
            "PUT",
            &path,
            json!({"meta":{"name":"Retry"},"expected_rev":3,"expected_view":view}),
            &owner,
        )
        .await,
    );
    report["api:PUT /platform/studio/projects/:cid"]["negative"]["torn"] =
        json!({"read":broken_open,"write":attempted,"preserved":fs::read(&project).unwrap()==b"{"});
    fs::write(&project, &intact).unwrap();

    let deleted = api
        .call(
            "DELETE",
            &path,
            json!({"expected_rev":3,"expected_view":view}),
            &owner,
            200,
        )
        .await
        .json();
    let removed = api.call("GET", &path, Value::Null, &owner, 404).await;
    let retired_view = api.call("GET", &uri, Value::Null, "iframe", 404).await;
    record(
        report,
        "GET /platform/studio/view/:view/:rev/*path",
        frame,
        json!({"direct":direct,"retired":retired_view.status,"stale":stale.status,"damaged":previews}),
    );
    let bin = one_child("data/studio/trash");
    let protected = json!({"ok":deleted["ok"],"reopen":removed.failure(),
                           "workspace":root.exists(),
                           "retained":fs::read_to_string(bin.join("files/index.html")).unwrap(),
                           "recoverable":old==read(&bin.join("versions/1.json"))});
    let repeated = api.call("DELETE", &path, Value::Null, &owner, 404).await;
    record(
        report,
        "DELETE /platform/studio/projects/:cid",
        protected,
        json!({"repeat":repeated.failure(), "unchanged":bin==one_child("data/studio/trash")
                       && old==read(&bin.join("versions/1.json"))}),
    );
    // Reusing the covenant ID creates a different workspace. The earlier
    // preview URL must stay inactive even with a warm directory cache.
    let created = api
        .call(
            "PUT",
            &path,
            json!({"meta":{"name":"Replacement"},"expected_rev":0}),
            &owner,
            200,
        )
        .await
        .json();
    let saved = api
        .call(
            "POST",
            &upload,
            json!({"data":"PHA+U2Vjb25kPC9wPg==","sha256":studio_digest(b"<p>Second</p>"),"expected_rev":1,"expected_view":created["view"]}),
            &owner,
            200,
        )
        .await
        .json();
    let new_view = created["view"].as_str().unwrap();
    let new_uri = format!("/platform/studio/view/{new_view}/2/index.html");
    let active = api.call("GET", &new_uri, Value::Null, "iframe", 200).await;
    let previous = api.send("GET", &uri, Value::Null, "iframe").await;
    report["api:GET /platform/studio/view/:view/:rev/*path"]["negative"]["recreated"] = json!({"new":view!=new_view, "old":previous.status, "rev":saved["rev"],
               "active":String::from_utf8(active.bytes).unwrap()});
    workspace_conflicts(api, &owner, report).await;
    workspace_revision_edges(api, &owner).await;
    workspace_rename(api, &owner, &different, report).await;
}

async fn references(api: &Service, report: &mut Report) {
    let query = "d1".repeat(32);
    let known_shape = api.get(&format!("/resolve/{query}")).await;
    let unknown = api.get("/resolve/field%20notes").await;
    let shape = [
        "query",
        "type",
        "resolved",
        "network",
        "address",
        "covenant_id",
        "kns",
        "dotk",
    ];
    record(
        report,
        "GET /resolve/:query",
        fields(&known_shape, &shape),
        fields(&unknown, &shape),
    );

    let root =
        json!({"contract":"A","txid":"a1".repeat(32),"index":0,"covenant_id":"a2".repeat(32)});
    let candidate = json!({"record":{"name":" Field notes ", "listed":false, "slot":1, "featured":true,
                                      "contracts":[{"name":"A","source":"contract A() {}"}],
                                      "roots":[root], "ui":{"entry":"index.html",
                                      "files":{"index.html":{"size":12,
                                      "sha256":"011f18eee91fa011978f74afe232ee3c7bf4bd2298d18081e7bce69767fb1c30"}}}}});
    let digest = "/platform/digest";
    let good = api.call("POST", digest, candidate, "", 200).await.json();
    let bad = api
        .call(
            "POST",
            digest,
            json!({"record":{"name":"Missing fields"}}),
            "",
            400,
        )
        .await;
    use sha2::{Digest, Sha256};
    let hash = hex::encode(Sha256::digest(serde_json::to_vec(&good["record"]).unwrap()));
    record(
        report,
        "POST /platform/digest",
        json!({"ok":good["ok"], "name":good["record"]["name"], "listed":good["record"]["listed"],
                  "featured":good["record"].get("featured").is_some(), "slot":good["record"].get("slot").is_some(),
                  "root":fields(&good["record"]["roots"][0],&["txid","index","covenant_id","contract"]),
                  "digest":good["digest"]==hash}),
        bad.failure(),
    );

    let challenge = "/platform/challenge?purpose=project&target=new&digest=";
    let reply = api.get(&format!("{challenge}{hash}")).await;
    let nonce = reply["nonce"].as_str().unwrap();
    let bound = format!(
        "Covex creator platform\npurpose: project\ntarget: new\ndigest: {hash}\nnonce: {nonce}"
    );
    let missing = api
        .call("GET", &format!("{challenge}short"), Value::Null, "", 400)
        .await;
    record(
        report,
        "GET /platform/challenge",
        json!({"ok":reply["ok"],"message":reply["message"]==bound,
                  "nonce":uuid::Uuid::parse_str(nonce).is_ok(),"ttl":reply["ttl_secs"]}),
        missing.failure(),
    );

    let claim_site = "/claim/site-digest";
    let site = api
        .call(
            "POST",
            claim_site,
            json!({"name":" Library ", "accent":"#123456",
                         "entry_labels":{"open":" Join "},"unknown":1}),
            "",
            200,
        )
        .await
        .json();
    let bad = api
        .call(
            "POST",
            claim_site,
            json!({"name":"Bad\u{2014}name"}),
            "",
            400,
        )
        .await;
    record(
        report,
        "POST /claim/site-digest",
        site,
        json!({"status":bad.status,
           "body":fields(&bad.json(), &["ok","code"])}),
    );

    fs::create_dir("claims").unwrap();
    let mut claims = Map::new();
    for (id, name, listed, timestamp) in [
        ("cc", "Field notes", true, 1),
        ("de", "Off list", false, 2),
        ("ea", "Library", true, 3),
    ] {
        let hash = id.repeat(32);
        claims.insert(hash.clone(),json!({"script_hash":hash,"claimer_address":name,"claimed_at":timestamp,
          "site":{"listed":listed,"name":name}, "source":"unlisted-code", "constructor_args":["unlisted-arg"],
          "proof_message":"unlisted-message","redeem_hex":"51"}));
    }
    write("claims/claims.json", &Value::Object(claims));
    let visible = api.get("/claims").await;
    let excluded = api.get("/claims?listed=0&claimer=Off%20list").await;
    record(report, "GET /claims", visible, excluded);
}

async fn records(api: &Service, report: &mut Report, id: &str) {
    // This unsigned record is readable by ID, but must never acquire a verified listing.
    let mut records = Map::new();
    records.insert(
        id.to_string(),
        json!({"id":id,"record":{"name":"Field notes"},
        "ui":{"review":"passed","version":1}}),
    );
    write("data/projects.json", &Value::Object(records));
    let a = json!({"id":id,"at":10,"event":"publish","rev":1,"private":"omit"});
    let b = json!({"id":"cd".repeat(32),"at":12,"event":"other","rev":2});
    let c =
        json!({"id":id,"at":13,"event":"upload","version":1,"review":"passed","operator":"omit"});
    fs::write("data/events.jsonl", format!("{a}\n{b}\n{c}\n")).unwrap();
    let projects = fs::read("data/projects.json").unwrap();
    let events = fs::read("data/events.jsonl").unwrap();
    let path = format!("/platform/projects/{id}");
    let missing = format!("/platform/projects/{}", "ff".repeat(32));
    for (suffix, route) in [
        ("", "GET /platform/projects/:key"),
        ("/history", "GET /platform/projects/:key/history"),
    ] {
        let found = api.get(&format!("{path}{suffix}")).await;
        let none = api
            .call("GET", &format!("{missing}{suffix}"), Value::Null, "", 404)
            .await;
        record(report, route, found, none.failure());
    }
    for (request, route) in [
        ("/platform/site-digest".into(), "POST /platform/site-digest"),
        (format!("{path}/site"), "POST /platform/projects/:key/site"),
        (
            format!("{path}/site/live"),
            "POST /platform/projects/:key/site/live",
        ),
        (
            format!("{path}/unlist"),
            "POST /platform/projects/:key/unlist",
        ),
    ] {
        let legacy = json!({"signer_address":"","signature":"","nonce":""});
        let retired = api.call("POST", &request, legacy, "", 410).await;
        let wrong_method = api.unsupported("GET", &request).await;
        record(
            report,
            route,
            retired.failure(),
            json!({"get":wrong_method,
               "projects":projects==fs::read("data/projects.json").unwrap(),
               "history":events==fs::read("data/events.jsonl").unwrap()}),
        );
    }
}

async fn chat(api: &Service, report: &mut Report, id: &str) {
    fs::create_dir("data/chat").unwrap();
    let file = format!("data/chat/{id}.json");
    let store = json!({"seq":4,"items":[{"seq":1,"room":"north"},{"seq":2,"room":"south"},
                        {"seq":3,"room":"north"},{"seq":4,"room":"north"}],
                        "binds":[{"room":"north"},{"room":"south"},{"room":"south"}]});
    write(&file, &store);
    let prefix = format!("/platform/chat/{id}");
    let room = format!("{prefix}?room=north&after=1&limit=1");
    let summary = format!("{prefix}/summary");
    let selected = api.get(&room).await;
    let totals = api.get(&summary).await;
    fs::write(&file, b"{").unwrap();
    let bad_room = api.call("GET", &room, Value::Null, "", 503).await;
    let bad_summary = api.call("GET", &summary, Value::Null, "", 503).await;
    assert_eq!(fs::read(&file).unwrap(), b"{");
    write(&file, &store);
    record(
        report,
        "GET /platform/chat/:id",
        selected,
        json!({"failed":bad_room.failure(),"retry":api.get(&room).await}),
    );
    record(
        report,
        "GET /platform/chat/:id/summary",
        totals,
        json!({"failed":bad_summary.failure(),"retry":api.get(&summary).await}),
    );
}

async fn history(api: &Service, report: &mut Report, id: &str) {
    // Never queue a chain lookup. Only the private journal contains entries.
    fs::create_dir("data/history").unwrap();
    write("data/coins.json", &json!({}));
    let file = format!("data/history/{id}.jsonl");
    let start = json!({"txid":"b1".repeat(32),"time":1735689600000u64,"kind":"start","daa":"90001",
                       "inputs":[{"address":"North","sompi":240009506}],
                       "outputs":[{"address":"Event","event":true,"index":0,"sompi":200000003},
                                  {"address":"North","index":1,"sompi":"40000003"}],
                       "fee":"9500"});
    let end = json!({"txid":"b2".repeat(32),"time":1735689601000u64,"kind":"end","daa":"90002",
                     "inputs":[{"address":"Event","event":true,"sompi":"200000003"}],
                     "outputs":[{"address":"East","index":0,"sompi":"199989502"}],
                     "fee":"10501"});
    let inconsistent = json!({"txid":"b3".repeat(32),"time":1735689602000u64,"kind":"move","daa":"90003",
                              "inputs":[{"address":"Other","sompi":"9007199254740993"}],
                              "outputs":[{"address":"Event","event":true,"index":0,"sompi":"9007199254730992"}],
                              "fee":"10000"});
    let bytes = format!("{end}\n{start}\n{inconsistent}\n{start}\n");
    fs::write(&file, &bytes).unwrap();
    let url = format!("/site-history/{id}");
    let first = api.get(&format!("{url}?limit=2")).await;
    let next = first["next"].as_str().unwrap();
    let second = api.get(&format!("{url}?limit=2&before={next}")).await;
    let rows = |v: &Value| {
        v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| fields(r, &["txid", "fee", "amounts_complete"]))
            .collect::<Vec<_>>()
    };
    let none = api.get(&format!("{url}?address=NotHere")).await;
    record(
        report,
        "GET /site-history/:id",
        json!({"total":first["total"], "excluded":first["state"]["excluded_amounts"],
                   "first":rows(&first),"next":next,"second":rows(&second),"cursor":second["next"]}),
        fields(&none, &["total", "items", "next"]),
    );
    let board = format!("{url}/leaderboard");
    let deposited = api.get(&format!("{board}?by=deposited")).await;
    let received = api.get(&format!("{board}?by=received")).await;
    let invalid = api
        .call("GET", &format!("{board}?by=invalid"), Value::Null, "", 400)
        .await;
    record(
        report,
        "GET /site-history/:id/leaderboard",
        json!({"deposited":deposited["rows"],"received":received["rows"]}),
        json!({"status":invalid.status,"body":invalid.json()}),
    );
    let stats = api.get(&format!("{url}/stats")).await;
    let missing = api
        .call(
            "GET",
            &format!("/site-history/{}/stats", "ff".repeat(32)),
            Value::Null,
            "",
            404,
        )
        .await;
    record(
        report,
        "GET /site-history/:id/stats",
        stats["stats"].clone(),
        json!({"status":missing.status,"body":missing.json()}),
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), bytes);
}

// Never set process-global variables in the shared test harness. One fresh
// test subprocess owns the scratch directory and synthetic service state.
#[tokio::test]
async fn in_memory_outcomes() {
    let marker = "COVEX_API_TEST_DIRECTORY";
    if let Ok(name) = env::var(marker) {
        let cwd = env::current_dir().unwrap();
        assert_eq!(cwd.file_name().unwrap().to_str(), Some(name.as_str()));
        assert!(name.starts_with("covex-api-") && cwd.read_dir().unwrap().next().is_none());
        assert_eq!(env::var("COVEX_PLATFORM_DIR").unwrap(), "./data");
        assert_eq!(env::var("COVEX_CLAIMS_DIR").unwrap(), "./claims");
        assert_eq!(
            env::var("COVEX_TIER_PRICING_FILE").unwrap(),
            "./prices.json"
        );
        fs::create_dir("data").unwrap();
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy_with(sqlx::postgres::PgConnectOptions::new());
        pool.close().await;
        let api = Service(crate::app_router(
            pool,
            crate::wrpc::direct_client("ws://127.0.0.1:1").unwrap(),
        ));
        let mut report = Map::new();
        capabilities(&api, &mut report).await;
        scripts(&api, &mut report).await;
        studio(&api, &mut report).await;
        references(&api, &mut report).await;
        let project_id = "f1".repeat(32);
        records(&api, &mut report, &project_id).await;
        chat(&api, &mut report, &project_id).await;
        history(&api, &mut report, &project_id).await;
        println!("COVEX_API {}", Value::Object(report));
        return;
    }
    let name = format!("covex-api-{}", uuid::Uuid::new_v4());
    let temp = env::temp_dir().join(&name);
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&temp).unwrap();
    let out = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "api_probe::in_memory_outcomes",
            "--nocapture",
            "--test-threads=1",
        ])
        .env_clear()
        .env(marker, name)
        .env("COVEX_PLATFORM_DIR", "./data")
        .env("COVEX_CLAIMS_DIR", "./claims")
        .env("COVEX_TIER_PRICING_FILE", "./prices.json")
        .env("COVEX_EXTERNAL_CROSSCHECK", "1")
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
        .split_once("COVEX_API ")
        .expect("missing in-memory report");
    let result: Value = serde_json::from_str(raw.lines().next().unwrap()).unwrap();
    println!("COVEX_API {result}");
}
