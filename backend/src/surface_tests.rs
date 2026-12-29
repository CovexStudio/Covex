//! Exercise the real routers in memory. A mounted route returning 404 internally must
//! not be mistaken for an absent route. Intercept matches before any handler runs.
use axum::{
    body::{to_bytes, Body},
    extract::MatchedPath,
    http::{Request, StatusCode},
    middleware::{from_fn, Next},
    response::{IntoResponse, Response},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn intercept(route: MatchedPath, _: Request<Body>, _: Next) -> Response {
    (StatusCode::IM_A_TEAPOT, route.as_str().to_owned()).into_response()
}

async fn read(router: &Router, method: &str, path: &str) -> (u16, String) {
    let request = Request::builder()
        .method(method)
        .uri(path.replace(":id", "317"))
        .body(Body::empty())
        .unwrap();
    let result = router.clone().oneshot(request).await.unwrap();
    let code = result.status().as_u16();
    let bytes = to_bytes(result.into_body(), 1 << 20).await.unwrap();
    (code, String::from_utf8(bytes.to_vec()).unwrap())
}

#[tokio::test]
async fn nonpublic_routes_stay_separate() {
    // No listener, open database, resolver, signer or background RPC connection.
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy_with(sqlx::postgres::PgConnectOptions::new());
    pool.close().await;
    let service = crate::app_router(
        pool.clone(),
        crate::wrpc::direct_client("ws://127.0.0.1:1").unwrap(),
    );
    let public = service.clone().route_layer(from_fn(intercept));
    let operator = crate::console::console_router(crate::console::ConsoleState::new(
        pool,
        "fixture".into(),
        "http://127.0.0.1:1/status".into(),
    ))
    .route_layer(from_fn(intercept));
    let dormant = crate::zkmarket::zkmarket_routes().route_layer(from_fn(intercept));
    let mut report = serde_json::Map::new();
    for (surface, router, paths) in [
        (
            "operator",
            operator,
            &[
                "GET /",
                "GET /subscriptions",
                "GET /expiry",
                "GET /payments",
                "GET /pipeline",
                "GET /style.css",
                "GET /healthz",
                "GET /openapi.json",
            ],
        ),
        (
            "unmounted",
            dormant,
            &[
                "GET /zkmarket/circuit",
                "GET /zkmarket/jobs",
                "POST /zkmarket/jobs",
                "GET /zkmarket/jobs/:id",
                "POST /zkmarket/jobs/:id/proof",
                "GET /zkmarket/jobs/:id/spend-plan",
                "POST /zkmarket/prove",
                "GET /zkmarket/provers",
            ],
        ),
    ] {
        for &case in paths {
            let (method, path) = case.split_once(' ').unwrap();
            let (code, pattern) = read(&router, method, path).await;
            assert_eq!(code, 418, "missing isolated control {case}");
            assert_eq!(pattern, path);
            let negative = if matches!(path, "/" | "/openapi.json") {
                // Both services use these names. Check the actual public document.
                let (status, body) = read(&service, method, path).await;
                assert_eq!(status, 200);
                let value: Value = serde_json::from_str(&body).unwrap();
                let document = if path == "/" {
                    assert_eq!(value["status"], "ok");
                    assert_eq!(value["app"], concat!("Covex v", env!("CARGO_PKG_VERSION")));
                    assert!(value["git_commit_full"].is_string());
                    "public status"
                } else {
                    assert_eq!(value["info"]["title"], "Covex Covenant API");
                    let endpoints = value["paths"].as_object().unwrap();
                    assert!(endpoints.contains_key("/covenants"));
                    assert!(endpoints
                        .keys()
                        .all(|route| !route.starts_with("/zkmarket/")
                            && !paths.iter().any(|k| k.ends_with(&format!(" {route}")))));
                    "public API"
                };
                let (write_status, _) = read(&service, "POST", path).await;
                assert_eq!(write_status, 405);
                assert!(report
                    .insert(
                        format!("api:{case}"),
                        json!({
                            "positive":{"status":status,"document":document},
                            "negative":{"post":write_status}
                        })
                    )
                    .is_none());
                json!({"status":status,"document":document,"post":write_status})
            } else {
                let (status, body) = read(&public, method, path).await;
                assert_eq!(status, 404, "public match for {case}");
                assert!(body.is_empty());
                json!({"status":status,"bytes":body.len()})
            };
            assert!(report
                .insert(
                    format!("{surface}:{case}"),
                    json!({
                        "positive":{"matched":pattern,"status":code},"negative":negative
                    })
                )
                .is_none());
        }
    }
    assert_eq!(report.len(), 18);
    println!("COVEX_SURFACE {}", Value::Object(report));
}

#[tokio::test]
async fn a_masked_match_is_not_an_absent_route() {
    // A handler can report a missing record, even on a registered route.
    // The test must detect the registration without invoking the handler.
    let fixture_path = "/example/:id";
    let masked = Router::new().route(
        fixture_path,
        axum::routing::get(|| async { StatusCode::NOT_FOUND }),
    );
    assert_eq!(read(&masked, "GET", "/example/317").await.0, 404);
    let observed = masked.route_layer(from_fn(intercept));
    assert_eq!(
        read(&observed, "GET", "/example/317").await,
        (418, "/example/:id".into())
    );
    assert_eq!(
        read(&observed, "GET", "/example").await,
        (404, String::new())
    );
}
