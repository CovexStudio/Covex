//! Strictly opt-in, in-process capacity probes. No server, wallet or node.
use axum::Json;
use serde_json::json;
use std::time::{Duration, Instant};

#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "Isolated slow dependency. Run scripts/capacity-compiler-mixed.py"]
async fn obsolete_worker() {
    let path = std::env::var("COVEX_BENCH_SLOW").unwrap();
    for var in ["SILVERC_PATH", "ARGENTC_PATH", "COVEX_TOCCATA_EXEC"] {
        assert_eq!(std::env::var(var).unwrap(), path);
    }
    let marker = format!("{path}.pid");
    assert_eq!(crate::compile_parallelism(), 1);
    let mut samples = Vec::new();
    for mode in ["silverscript", "argent", "simulation", "multi"] {
        let handle = tokio::spawn(async move {
            if mode == "simulation" {
                let sim = serde_json::from_value(json!({"redeem":"51","items":[],"lock":"0",
                    "sequence":"0","output":"51","value":"90000000","sigops":1}))
                .unwrap();
                let _ = crate::scenario::simulate(Json(sim)).await;
            } else if mode == "multi" {
                let sim = serde_json::from_value(json!({"context":"p2sh-v0-transaction",
                    "transaction":{"lock":"0","inputs":[{"amount":"100000000","redeem":"51",
                    "sequence":"0","daa":"5","items":[],"sigops":1}],
                    "outputs":[{"value":"90000000","output":"51"}]}}))
                .unwrap();
                let _ = crate::scenario::simulate(Json(sim)).await;
            } else {
                let draft = serde_json::from_value(json!({
                    "compiler":mode,"source":"pragma silverscript ^0.1.0; contract Preview() { entry test() { require(true); } }"
                })).unwrap();
                let _ = crate::compile_handler(Json(draft)).await;
            }
        });
        let started = Instant::now();
        let process = loop {
            let pid = std::fs::read_to_string(&marker).unwrap_or_default();
            if let Ok(pid) = pid.trim().parse::<u32>() {
                break format!("/proc/{pid}");
            }
            assert!(started.elapsed() < Duration::from_secs(2) && !handle.is_finished());
            tokio::time::sleep(Duration::from_millis(2)).await;
        };
        assert_eq!(crate::compile_permits().available_permits(), 0);
        let dropped = Instant::now();
        handle.abort();
        assert!(handle.await.unwrap_err().is_cancelled());
        while std::path::Path::new(&process).exists()
            || crate::compile_permits().available_permits() != 1
        {
            assert!(dropped.elapsed() < Duration::from_secs(2));
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        let elapsed = dropped.elapsed().as_millis();
        println!("cancel {mode} elapsed_ms={elapsed}");
        samples.push(elapsed);
        std::fs::remove_file(&marker).unwrap();
    }
    assert!(samples.iter().all(|n| *n < 500));
}

#[test]
fn cancellation_belongs_to_one_request_and_reaps_the_child() {
    let (own, cancelled) = super::limits::RequestLease::tracked();
    let (_other, active) = super::limits::RequestLease::tracked();
    drop(own);
    assert!(active.check().is_ok());
    assert!(cancelled.check().is_err());
    assert!(super::compile_preview("", None, false, &cancelled).is_err());
    #[cfg(unix)]
    {
        let mut child = std::process::Command::new("sleep")
            .arg("3")
            .spawn()
            .unwrap();
        cancelled
            .wait(&mut child, Duration::from_secs(2), "expired")
            .unwrap_err();
        assert!(child.try_wait().unwrap().is_some());
        assert!(active.check().is_ok());
    }
}

#[tokio::test]
async fn no_compiler_substitution_or_overbudget_source() {
    let draft = |source: &str| {
        serde_json::from_value(json!({"source":source,"compiler":"silverscript-latest"})).unwrap()
    };
    let (status, Json(error)) = crate::compile_handler(Json(draft("Covenant Example { }")))
        .await
        .unwrap_err();
    assert_eq!(status, 400);
    assert!(error["compiler_message"]
        .as_str()
        .unwrap()
        .contains("requires SilverScript"));
    let (status, _) = crate::compile_handler(Json(draft(&"a".repeat(65537))))
        .await
        .unwrap_err();
    assert_eq!(status, 413);
}

async fn simulation_pair(multi: bool, pass: bool) {
    let request = if multi {
        json!({"context":"p2sh-v0-transaction","transaction":{"lock":"0","inputs":[
            {"amount":"110000000","redeem":if pass {"b3529db4529c"}else{"b3519db4529c"},"sequence":"0","daa":"5","items":[],"sigops":1},
            {"amount":"70000000","redeem":"b9519c","sequence":"1","daa":"6","items":[],"sigops":1}
        ],"outputs":[{"value":"100000000","output":"51"},{"value":"79000000","output":"51"}]}})
    } else {
        json!({"redeem":if pass {"b3519c"}else{"b3529c"},"items":[],"lock":"0",
            "sequence":"0","output":"51","value":"90000000","sigops":1})
    };
    let (status, Json(reply)) =
        crate::scenario::simulate(Json(serde_json::from_value(request).unwrap())).await;
    assert_eq!(status, 200);
    assert_eq!(reply["result"], if pass { "accepted" } else { "rejected" });
    assert_eq!(reply["broadcast"], false);
    if multi {
        assert_eq!(reply["inputs"][1]["result"], "accepted");
        assert_eq!(reply["fee_sompi"], "1000000");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Isolated pinned compiler and simulator. Run scripts/capacity-compiler-mixed.py"]
async fn mixed_drafts() {
    let duration: u64 = std::env::var("COVEX_BENCH_DURATION")
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=120).contains(&duration));
    assert_eq!(crate::compile_parallelism(), 4);
    let mut fixtures = Vec::new();
    for i in 0..8 {
        let name = format!("Draft{i}");
        let source=format!("pragma silverscript ^0.1.0;\ncontract {name}(int limit) {{ entry spend(int a) {{ require(a > limit); }} }}\n// {}", "x".repeat(60*1024));
        let args = json!([{"kind":"int","value":17+i,"data":17+i}]);
        let reference = super::compile_silverscript(&source, Some(&args)).unwrap();
        assert_eq!(reference.contract_name, name);
        assert!(fixtures
            .iter()
            .all(|(_, _, _, prior)| prior != &reference.script_hex));
        fixtures.push((name, source, args, reference.script_hex));
    }
    let fixtures = std::sync::Arc::new(fixtures);
    let start = Instant::now();
    let mut jobs = tokio::task::JoinSet::new();
    for worker in 0..8 {
        let set = fixtures.clone();
        let visitor = if worker < 5 {
            "shared".to_owned()
        } else {
            format!("distinct-{worker}")
        };
        jobs.spawn(crate::COMPILE_VISITOR.scope(visitor, async move {
            let mut rows = Vec::new();
            while start.elapsed() < Duration::from_secs(duration) && rows.len() < 10_000 {
                let i = rows.len() + worker;
                let kind = [0, 1, 0, 2][i % 4];
                let tick = Instant::now();
                if kind == 0 {
                    let (name, source, args, want) = &set[(i / 2 + worker) % set.len()];
                    let request = serde_json::from_value(
                        json!({"source":format!("{source}/{worker}/{i}"),"constructor_args":args}),
                    )
                    .unwrap();
                    let Json(reply) = crate::compile_handler(Json(request))
                        .await
                        .expect("admitted compile");
                    assert_eq!(reply["script_hex"], want.as_str());
                    assert_eq!(reply["contract_name"], name.as_str());
                    assert_eq!(reply["exec_verified"], false);
                    assert_eq!(reply["verification"], "unchecked");
                } else {
                    simulation_pair(kind == 2, (i / 4) % 2 == 0).await;
                }
                rows.push((kind, tick.elapsed().as_micros()));
            }
            rows
        }));
    }
    let mut samples = [Vec::new(), Vec::new(), Vec::new()];
    let mut minimum = usize::MAX;
    while let Some(done) = jobs.join_next().await {
        let done = done.unwrap();
        minimum = minimum.min(done.len());
        for (k, t) in done {
            samples[k].push(t);
        }
    }
    assert!(minimum > 0);
    assert_eq!(crate::compile_permits().available_permits(), 4);
    println!(
        "mixed elapsed_ms={} least_worker={minimum}",
        start.elapsed().as_millis()
    );
    for (name, rows) in ["compile", "single", "multi"].into_iter().zip(&mut samples) {
        rows.sort_unstable();
        let n = rows.len();
        println!(
            "mixed {name} n={n} p50_us={} p95_us={} max_us={}",
            rows[n / 2],
            rows[(n * 95).div_ceil(100) - 1],
            rows[n - 1]
        );
    }
}
