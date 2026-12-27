// Explicit, offline-only handler benchmark. Run just this ignored test in a
// disposable process and database. See docs/event-capacity.md.
use super::*;
use crate::{chess_tables as ct, event_listings as listing};
use std::time::Instant;

fn lab_id(n: usize) -> String {
    sha256_hex(format!("isolated-event-fixture-{n}").as_bytes())
}

async fn value(reply: Response) -> Value {
    let bytes = axum::body::to_bytes(reply.into_body(), 1024 * 1024)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

// One synthetic address view, not a node, no broadcast method.
#[derive(Clone)]
struct View {
    tx: String,
    idx: u32,
    cid: String,
    address: String,
}

impl ct::ChessChain for View {
    fn utxos<'a>(&'a self, a: &'a str) -> ct::BoxFut<'a, Result<Vec<ct::Utxo>, String>> {
        Box::pin(async move {
            Ok(if a == self.address {
                vec![ct::Utxo {
                    tx_id: self.tx.clone(),
                    index: self.idx,
                    amount: listing::LISTING_VALUE,
                }]
            } else {
                vec![]
            })
        })
    }

    fn covenant_ids<'a>(
        &'a self,
        a: &'a str,
    ) -> ct::BoxFut<'a, Option<HashMap<(String, u32), String>>> {
        Box::pin(async move {
            (a == self.address)
                .then(|| HashMap::from([((self.tx.clone(), self.idx), self.cid.clone())]))
        })
    }
}

impl PlatformChain for View {
    fn utxos<'a>(&'a self, a: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>> {
        Box::pin(async move {
            Ok(ct::ChessChain::utxos(self, a)
                .await?
                .into_iter()
                .map(|u| Coin {
                    tx_id: u.tx_id,
                    index: u.index,
                    amount: u.amount,
                })
                .collect())
        })
    }

    fn covenant_ids<'a>(
        &'a self,
        a: &'a str,
    ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
        ct::ChessChain::covenant_ids(self, a)
    }
}

fn contract(n: usize, edit: bool) -> Value {
    let mut r = deployable();
    r["name"] = json!(format!(
        "Offline event {n} revision {}",
        1 + usize::from(edit)
    ));
    r["contracts"][0]["source"] = json!("pragma silverscript ^0.1.0;\ncontract Event(int initial) {\n int value = initial;\n entry claim(int answer) { require(answer == value); }\n}");
    r["contracts"][0]["ctor_args"] = json!([{"kind":"int","value":7,"data":7}]);
    r["roots"][0]["txid"] = json!(lab_id(10000 + n));
    r["roots"][0]["covenant_id"] = json!(lab_id(20000 + n));
    r
}

async fn signed(n: usize, who: usize, edit: bool, target: Option<String>) -> Value {
    let record = contract(n, edit);
    let response = digest_handler(Json(DigestBody {
        record: record.clone(),
    }))
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let body = value(response).await;
    let digest = body["digest"].as_str().unwrap().to_owned();
    let q = ChallengeQuery {
        purpose: "project".into(),
        target: target.clone().unwrap_or_else(|| "new".into()),
        digest,
    };
    let challenge = value(challenge_handler(Query(q)).await).await;
    let (address, signature) = cc54_sign(
        hex::decode(lab_id(who)).unwrap().try_into().unwrap(),
        challenge["message"].as_str().unwrap(),
    );
    json!({"record":record,"project_id":target,"signer_address":address,"signature":signature,"nonce":challenge["nonce"]})
}

async fn run<F, Fut>(name: &str, width: usize, count: usize, db: &crate::db::Db, op: F)
where
    F: Fn(usize) -> Fut,
    Fut: std::future::Future<Output = StatusCode> + Send + 'static,
{
    let mut elapsed = vec![];
    let mut queues = vec![];
    let mut codes = BTreeMap::<u16, usize>::new();
    let mut peak_pool = 0;
    println!("BEGIN {name} {width}");
    let start = Instant::now();
    for lo in (0..count).step_by(width) {
        let mut jobs = tokio::task::JoinSet::new();
        for i in lo..count.min(lo + width) {
            let job = op(i);
            let queued = Instant::now();
            let pool = db.clone();
            jobs.spawn(async move {
                let queue = queued.elapsed().as_micros() as u64;
                let status = job.await;
                let used = (pool.size() as usize).saturating_sub(pool.num_idle());
                (status, queued.elapsed().as_micros() as u64, queue, used)
            });
        }
        while let Some(joined) = jobs.join_next().await {
            let (status, us, queue, used) = joined.unwrap();
            *codes.entry(status.as_u16()).or_default() += 1;
            elapsed.push(us);
            queues.push(queue);
            peak_pool = peak_pool.max(used);
        }
    }
    let duration = start.elapsed().as_secs_f64();
    let stats = |mut v: Vec<u64>| {
        v.sort_unstable();
        [50, 95, 99, 100].map(|p| v[(v.len() * p).div_ceil(100) - 1])
    };
    println!(
        "METRIC {}",
        json!({"stage":name,"width":width,"n":count,"codes":codes,"s":duration,"latency_us":stats(elapsed),"dispatch_us":stats(queues),"pool_sampled":peak_pool})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "isolated temporary socket-only PostgreSQL and synthetic local compiler fixtures required"]
async fn handler_capacity() {
    let dir = std::path::PathBuf::from(
        std::env::var("COVEX_EVENT_BENCH_SOCKET").expect("Use the disposable capacity harness"),
    );
    assert!(dir.is_absolute() && dir.parent() == Some(std::env::temp_dir().as_path()));
    assert!(dir
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("event-lab-"));
    assert_eq!(
        std::fs::read_to_string(dir.join("fixture-only")).unwrap(),
        "test"
    );
    assert!(dir.join(".s.PGSQL.58519").exists());
    let path = dir.join("events");
    std::fs::create_dir(&path).unwrap();
    std::env::set_var("COVEX_PLATFORM_DIR", &path);
    std::env::set_var("COVEX_CLAIMS_DIR", dir.join("claims"));
    let db = crate::db::open_db(&format!(
        "postgresql://covex_lab@localhost:58519/fixture?host={}",
        dir.display()
    ))
    .await
    .unwrap();
    let socket:bool=sqlx::query_scalar("SELECT inet_server_addr() IS NULL AND current_database()='fixture' AND current_user='covex_lab'").fetch_one(&db).await.unwrap();
    assert!(socket);
    assert_eq!(listing::load(&db).await.unwrap(), 0);
    let compiler = crate::compiler::silverc_binary_sha256().unwrap();
    assert_eq!(compiler, crate::event_templates::PIN);
    let first = normalize_record(&contract(0, false)).unwrap();
    let compiled = compile_contracts(&first).unwrap();
    let address = compiled["A"]["address"].as_str().unwrap().to_owned();
    let state = compiled_state_hex(&compiled["A"]);
    assert!(!state.is_empty());
    let make_view = |n: usize| View {
        tx: lab_id(10000 + n),
        idx: 0,
        cid: lab_id(20000 + n),
        address: address.clone(),
    };
    let signed_first = signed(0, 0, false, None).await;
    let v = make_view(0);
    let send = |body: Value| publish(&v, serde_json::from_value(body).unwrap());
    let reply = send(signed_first.clone()).await;
    assert_eq!(reply.status(), StatusCode::OK);
    let pid = value(reply).await["project"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(send(signed_first).await.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        send(signed(0, 1, true, Some(pid.clone())).await)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let mut tampered = signed(0, 0, true, Some(pid.clone())).await;
    tampered["record"]["name"] = json!("changed after review");
    assert_eq!(send(tampered).await.status(), StatusCode::FORBIDDEN);
    for width in [1, 4, 16] {
        let start = width * 100;
        run("publish", width, 32, &db, |i| {
            let n = start + i;
            let v = make_view(n);
            async move {
                publish(
                    &v,
                    serde_json::from_value(signed(n, n, false, None).await).unwrap(),
                )
                .await
                .status()
            }
        })
        .await;
    }
    for width in [1, 4, 16] {
        let old = load_arc("projects");
        let pids: Vec<_> = old
            .iter()
            .filter(|(k, _)| **k != pid)
            .map(|(k, p)| {
                let n = p["record"]["name"]
                    .as_str()
                    .unwrap()
                    .split_whitespace()
                    .nth(2)
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                (n, k.clone())
            })
            .collect();
        assert!(pids.len() >= 32);
        run("edit", width, 32, &db, |i| {
            let (n, key) = pids[i].clone();
            let v = make_view(n);
            async move {
                publish(
                    &v,
                    serde_json::from_value(signed(n, n, true, Some(key)).await).unwrap(),
                )
                .await
                .status()
            }
        })
        .await;
    }
    for concurrent in [false, true] {
        run(
            if concurrent {
                "repeat_hint"
            } else {
                "participant_hint"
            },
            16,
            96,
            &db,
            |i| {
                let n = if concurrent { 0 } else { i };
                let view = View {
                    tx: lab_id(30000 + n),
                    idx: 0,
                    cid: lab_id(40000 + n),
                    address: address.clone(),
                };
                let b = HintBody {
                    project_id: pid.clone(),
                    txid: view.tx.clone(),
                    outputs: vec![HintOut {
                        index: 0,
                        contract: "A".into(),
                        state_hex: state.clone(),
                    }],
                    payload_hex: None,
                    parent_covenant_id: None,
                };
                async move { hint(&view, b).await.status() }
            },
        )
        .await;
    }
    let projects = load_arc("projects");
    assert!(projects.values().all(studio_publish_record));
    let coins = load_arc("coins");
    println!(
        "CHECK {}",
        json!({"events":projects.len(),"revisions":projects.values().map(|p|p["revision"].as_u64().unwrap()).sum::<u64>(),
        "coins":coins.len(),"history_for_one_repeated_hint":coins[&lab_id(40000)]["history"].as_array().unwrap().len()})
    );
    let owner = projects[&pid]["owner_xonly"].as_str().unwrap().to_owned();
    let kind = format!("chess:{}", lab_id(50000));
    let source = std::fs::read_to_string(
        std::path::Path::new(&std::env::var("COVEX_EVENT_TEMPLATE_REGISTRY").unwrap())
            .parent()
            .unwrap()
            .join("sources/event_listing.sil"),
    )
    .unwrap();
    let prepared = |n: usize| {
        let tx = lab_id(51000 + n);
        let b = listing::PublishIn {
            kind: kind.clone(),
            owner_pk_hex: owner.clone(),
            fee_bps: 150,
            title: None,
            funding: Some(listing::FundIn {
                outpoint_hex: tx.clone(),
                outpoint_index: 0,
                input_amount: 100000000,
            }),
        };
        let spec = listing::build_publish(&b).unwrap();
        let chain = View {
            tx: lab_id(52000 + n),
            idx: 0,
            cid: spec["listing_cid_hex"].as_str().unwrap().to_owned(),
            address: ct::p2sh_address(
                &hex::decode(spec["listing_open_redeem_hex"].as_str().unwrap()).unwrap(),
            ),
        };
        let reg = listing::RegisterIn {
            kind: kind.clone(),
            owner_pk_hex: owner.clone(),
            fee_bps: 150,
            listing_id_hex: spec["listing_id_hex"].as_str().unwrap().to_owned(),
            genesis_tx_id: chain.tx.clone(),
            funding_outpoint_hex: tx,
            funding_outpoint_index: 0,
            title: Some(format!("Synthetic listing {n}")),
            source: Some(source.clone()),
        };
        (chain, reg)
    };
    let inputs: Vec<_> = (0..17).map(prepared).collect();
    let (view, reg) = inputs[0].clone();
    assert_eq!(
        listing::register_listing(db.clone(), &view, reg.clone())
            .await
            .0,
        StatusCode::OK
    );
    let mut wrong = view.clone();
    wrong.cid = lab_id(99997);
    assert!(!listing::register_listing(db.clone(), &wrong, reg.clone())
        .await
        .0
        .is_success());
    let (a, b) = tokio::join!(
        listing::register_listing(db.clone(), &view, reg.clone()),
        listing::register_listing(db.clone(), &view, reg.clone())
    );
    assert_eq!((a.0, b.0), (StatusCode::OK, StatusCode::OK));
    let mut conflict = reg.clone();
    conflict.title = Some("Conflicting title".into());
    let conflict_status = listing::register_listing(db.clone(), &view, conflict)
        .await
        .0;
    println!(
        "CHECK {}",
        json!({"conflicting_registration":conflict_status.as_u16()})
    );
    sqlx::query("INSERT INTO app.event_listings (listing_id, kind, owner_pk, fee_bps, listing_cid, genesis_tx_id, listing_json)
      SELECT md5('row'||i) || md5('key'||i),'synthetic-history',owner_pk,fee_bps,md5('cid'||i)||md5('line'||i),genesis_tx_id,
      (listing_json::jsonb || jsonb_build_object('listing_id_hex',md5('row'||i)||md5('key'||i),'listing_cid_hex',md5('cid'||i)||md5('line'||i),'kind','synthetic-history'))::text
      FROM app.event_listings CROSS JOIN generate_series(1,1000) AS s(i) WHERE listing_id=$1")
        .bind(&reg.listing_id_hex).execute(&db).await.unwrap();
    assert_eq!(listing::load(&db).await.unwrap(), 1001);
    let prepare = Instant::now();
    for width in [1, 4] {
        let start = if width == 1 { 1 } else { 9 };
        run("registry", width, 8, &db, |i| {
            let (view, req) = inputs[start + i].clone();
            let pool = db.clone();
            async move { listing::register_listing(pool, &view, req).await.0 }
        })
        .await;
    }
    let visible = listing::third_party().len();
    let rows = listing::load(&db).await.unwrap();
    println!(
        "CHECK {}",
        json!({"visible_before_reload":visible,"indexed":rows,"register_s":prepare.elapsed().as_secs_f64()})
    );
    sqlx::query("INSERT INTO app.event_listing_seen (tx_id, idx, listing_cid) SELECT md5(i::text)||md5('a'||i),1,md5('s'||i)||md5('b'||i) FROM generate_series(1,100000) AS s(i)").execute(&db).await.unwrap();
    sqlx::query("ANALYZE app.event_listing_seen")
        .execute(&db)
        .await
        .unwrap();
    let lid = reg.listing_id_hex.clone();
    let l = listing::listing_for(&kind, Some(&lid)).unwrap();
    run("lookup_and_spawn", 4, 32, &db, |i| {
        let view = View {
            tx: lab_id(61000 + i),
            idx: 1,
            ..view.clone()
        };
        let pool = db.clone();
        let kind = kind.clone();
        let lid = lid.clone();
        async move {
            let l = listing::listing_for(&kind, Some(&lid)).unwrap();
            let step = listing::spawn_for(&pool, &view, &l).await.unwrap();
            assert_eq!(step["successor"]["covenant"]["covenant_id"], view.cid);
            StatusCode::OK
        }
    })
    .await;
    run("proof_read", 16, 192, &db, |i| {
        let other = view.clone();
        let pool = db.clone();
        let l = l.clone();
        async move {
            assert!(listing::spawn_proven(&pool, &other, &l, &lab_id(61000 + i % 32)).await);
            StatusCode::OK
        }
    })
    .await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM app.event_listing_seen")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(count, 100032);
    assert!(!listing::spawn_proven(&db, &view, &l, &lab_id(78999)).await);
    run("mixed", 8, 64, &db, |i| {
        let v = make_view(0);
        let pid = pid.clone();
        let db = db.clone();
        let state = state.clone();
        let address = address.clone();
        let kind = kind.clone();
        let lid = lid.clone();
        let view = view.clone();
        async move {
            match i % 4 {
                0 => publish(
                    &v,
                    serde_json::from_value(signed(0, 0, true, Some(pid)).await).unwrap(),
                )
                .await
                .status(),
                1 => {
                    let view = View {
                        tx: lab_id(75000 + i),
                        idx: 0,
                        cid: lab_id(76000 + i),
                        address,
                    };
                    let b = HintBody {
                        project_id: pid,
                        txid: view.tx.clone(),
                        outputs: vec![HintOut {
                            index: 0,
                            contract: "A".into(),
                            state_hex: state,
                        }],
                        payload_hex: None,
                        parent_covenant_id: None,
                    };
                    hint(&view, b).await.status()
                }
                _ => {
                    let l = listing::listing_for(&kind, Some(&lid)).unwrap();
                    assert!(listing::spawn_proven(&db, &view, &l, &lab_id(61000 + i % 32)).await);
                    StatusCode::OK
                }
            }
        }
    })
    .await;
    println!(
        "CHECK {}",
        json!({"edited_project_revision":project_json(&pid).unwrap()["revision"],"participant_coins":event_coin_rows(&pid).len()})
    );
    db.close().await;
}
