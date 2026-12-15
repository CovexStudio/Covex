//! The console's loopback promise, proven against the REAL binary.
//!
//! `covex-backend --console` must (a) refuse to boot on any non-loopback bind, before it looks
//! at a database, with a FATAL line that names the variable; (b) refuse the backend's writer
//! `DATABASE_URL` in its environment without ever echoing it; (c) refuse to boot without its own
//! `COVEX_CONSOLE_DATABASE_URL`; and (d) once up, answer on loopback and be UNREACHABLE on every
//! other interface this machine has. The phase 2 oracle asks for exactly (d) as a dedicated
//! spec that attempts the non-loopback fetch and asserts refusal, watched red by binding wide
//! in a scratch build (evidence archived with the phase report).
//!
//! Same discipline as boot_refusal.rs: the working directory is the temp directory so no `.env`
//! leaks in, every variable reasoned about is removed first, and every value is an obvious dummy.

use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

const SCRUB: [&str; 9] = [
    "DATABASE_URL",
    "COVEX_CONSOLE_BIND",
    "COVEX_CONSOLE_DATABASE_URL",
    "COVEX_CONSOLE_BACKEND_STATUS_URL",
    "KASPA_NETWORK",
    "KASPA_WRPC_URL",
    "COVEX_ORACLE_KEY",
    "REFEREE_KEY",
    "COVEX_REQUIRE_ORACLE_SIGNING",
];

fn console_command(vars: &[(&str, &str)]) -> Command {
    let exe = PathBuf::from(env!("CARGO_BIN_EXE_covex-backend"));
    let mut cmd = Command::new(exe);
    cmd.arg("--console");
    cmd.current_dir(std::env::temp_dir());
    for var in SCRUB {
        cmd.env_remove(var);
    }
    for (k, v) in vars {
        cmd.env(k, v);
    }
    cmd
}

fn run_console(vars: &[(&str, &str)]) -> Output {
    console_command(vars)
        .output()
        .expect("spawn covex-backend --console")
}

/// A wide bind exits 1 with FATAL, names COVEX_CONSOLE_BIND, and stops AT that rung: the console
/// database variable is not mentioned, because the database was never reached.
#[test]
fn a_wide_bind_refuses_the_boot_before_the_database() {
    for wide in ["0.0.0.0:3007", "[::]:3007", "10.0.0.1:3007"] {
        let out = run_console(&[
            ("COVEX_CONSOLE_BIND", wide),
            (
                "COVEX_CONSOLE_DATABASE_URL",
                "postgresql://dummy@127.0.0.1:5/none",
            ),
        ]);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(
            out.status.code(),
            Some(1),
            "bind {wide} must exit 1. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("FATAL: COVEX_CONSOLE_BIND="),
            "the refusal names the variable. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("loopback"),
            "the refusal says why. stderr:\n{stderr}"
        );
        assert!(
            !stderr.contains("COVEX_CONSOLE_DATABASE_URL"),
            "stopped at the bind rung, before the database. stderr:\n{stderr}"
        );
    }
}

/// A LOOPBACK bind on the BACKEND's port is refused too, and at the same rung, before the
/// database. It is the one loopback address that is reachable from the internet, because nginx
/// proxies that port, and the console unit is `PartOf=covex-backend.service`, so on the next
/// restart of the pair the console could win it (hostile critic, 2026-09-07, A1).
#[test]
fn the_backends_own_port_refuses_the_boot_even_though_it_is_loopback() {
    for bind in ["127.0.0.1:3006", "[::1]:3006"] {
        let out = run_console(&[
            ("COVEX_CONSOLE_BIND", bind),
            (
                "COVEX_CONSOLE_DATABASE_URL",
                "postgresql://dummy@127.0.0.1:5/none",
            ),
        ]);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(
            out.status.code(),
            Some(1),
            "bind {bind} must exit 1. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("FATAL: COVEX_CONSOLE_BIND="),
            "the refusal names the variable. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("3006") && stderr.contains("BACKEND"),
            "the refusal says the port belongs to the backend. stderr:\n{stderr}"
        );
        assert!(
            !stderr.contains("COVEX_CONSOLE_DATABASE_URL"),
            "stopped at the bind rung, before the database. stderr:\n{stderr}"
        );
    }
}

/// The backend's DATABASE_URL in the console's environment is refused by name and never echoed.
#[test]
fn the_writer_url_is_refused_and_never_echoed() {
    const CANARY: &str = "dummy-canary-not-a-real-password";
    let out = run_console(&[
        (
            "DATABASE_URL",
            &format!("postgresql://dummy:{CANARY}@127.0.0.1:5/none"),
        ),
        (
            "COVEX_CONSOLE_DATABASE_URL",
            "postgresql://dummy@127.0.0.1:5/none",
        ),
    ]);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1), "stderr:\n{stderr}");
    assert!(
        stderr.contains("FATAL: DATABASE_URL is set"),
        "stderr:\n{stderr}"
    );
    assert!(
        !stderr.contains(CANARY),
        "the refusal leaked the value. stderr:\n{stderr}"
    );
}

/// No console URL: refused by name. A blank one is the same as none.
#[test]
fn a_missing_console_url_refuses_the_boot() {
    for vars in [&[][..], &[("COVEX_CONSOLE_DATABASE_URL", "   ")][..]] {
        let out = run_console(vars);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(1), "stderr:\n{stderr}");
        assert!(
            stderr.contains("FATAL: COVEX_CONSOLE_DATABASE_URL is not set"),
            "stderr:\n{stderr}"
        );
    }
}

/// The signing-key guard applies in console mode too, ahead of everything.
#[test]
fn the_signing_guard_still_applies_in_console_mode() {
    let out = run_console(&[
        ("COVEX_ORACLE_KEY", "dummy-not-a-key"),
        (
            "COVEX_CONSOLE_DATABASE_URL",
            "postgresql://dummy@127.0.0.1:5/none",
        ),
    ]);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr.contains("FATAL: COVEX_ORACLE_KEY is set"),
        "stderr:\n{stderr}"
    );
    assert!(!stderr.contains("dummy-not-a-key"));
}

struct Guard(Child);
impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn free_loopback_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .expect("bind an ephemeral loopback port")
        .local_addr()
        .expect("local addr")
        .port()
}

/// One plain HTTP/1.0 GET over a raw socket; returns the whole response text.
fn http_get(addr: SocketAddr, path: &str) -> std::io::Result<String> {
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2))?;
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    s.set_write_timeout(Some(Duration::from_secs(5)))?;
    write!(
        s,
        "GET {path} HTTP/1.0\r\nHost: console\r\nConnection: close\r\n\r\n"
    )?;
    let mut buf = String::new();
    s.read_to_string(&mut buf)?;
    Ok(buf)
}

/// Every address this machine can be reached on that is NOT loopback: the primary outbound
/// interface (learned from a UDP socket that sends nothing) plus whatever the hostname resolves
/// to. The test refuses to pass on a machine where it finds none, because a spec that fetched
/// from nowhere proved nothing.
fn non_loopback_addresses() -> Vec<IpAddr> {
    let mut out: Vec<IpAddr> = Vec::new();
    for (bind, probe) in [("0.0.0.0:0", "192.0.2.1:9"), ("[::]:0", "[2001:db8::1]:9")] {
        if let Ok(sock) = UdpSocket::bind(bind) {
            if sock.connect(probe).is_ok() {
                if let Ok(local) = sock.local_addr() {
                    if !local.ip().is_loopback() && !local.ip().is_unspecified() {
                        out.push(local.ip());
                    }
                }
            }
        }
    }
    if let Ok(name) = Command::new("hostname").output() {
        let host = String::from_utf8_lossy(&name.stdout).trim().to_string();
        if !host.is_empty() {
            if let Ok(addrs) = (host.as_str(), 0u16).to_socket_addrs() {
                for a in addrs {
                    if !a.ip().is_loopback() && !a.ip().is_unspecified() {
                        out.push(a.ip());
                    }
                }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

/// A migrated database and a POWERLESS role in it, for the live spec below.
///
/// The console proves at boot that the role it connected as cannot write the money tables and
/// cannot read the bearer credential (console.rs `role_powers`, hostile critic 2026-09-07 A2),
/// so it can no longer be booted straight over the gate's owning connection: that role really
/// can write, and refusing it is the point. This applies the migrations to the gate's database
/// (idempotent; sqlx records them) and creates a uniquely named NOLOGIN role with `USAGE` on
/// schema `app` and nothing else. The console reaches it through the `role` startup option in
/// the URL, so every connection in its pool runs as that role, exactly as the box's console
/// pool runs as `covex_console`.
///
/// Returns the console URL and the role name; the caller drops the role afterwards.
fn powerless_role(database_url: &str) -> (String, String, tokio::runtime::Runtime) {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build a runtime for the fixture");
    let role = format!(
        "console_live_t{:x}_{:x}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(0)
    );
    rt.block_on(async {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(database_url)
            .await
            .expect("connect to the gate's database");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("create schema app");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("apply migrations to the gate's database");
        sqlx::query(&format!("CREATE ROLE {role} NOLOGIN"))
            .execute(&pool)
            .await
            .expect("create the powerless role");
        sqlx::query(&format!("GRANT USAGE ON SCHEMA app TO {role}"))
            .execute(&pool)
            .await
            .expect("grant schema usage, which the privilege probe needs to resolve a table");
        pool.close().await;
    });
    let sep = if database_url.contains('?') { '&' } else { '?' };
    (
        format!("{database_url}{sep}options=-c%20role%3D{role}"),
        role,
        rt,
    )
}

fn drop_role(database_url: &str, role: &str, rt: &tokio::runtime::Runtime) {
    rt.block_on(async {
        let Ok(pool) = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(database_url)
            .await
        else {
            return;
        };
        let _ = sqlx::query(&format!("DROP OWNED BY {role}"))
            .execute(&pool)
            .await;
        let _ = sqlx::query(&format!("DROP ROLE IF EXISTS {role}"))
            .execute(&pool)
            .await;
        pool.close().await;
    });
}

/// THE UNREACHABILITY SPEC. The console is spawned on a free loopback port over the gate's
/// database AS A POWERLESS ROLE, answers /healthz on loopback with the console headers, and
/// refuses a TCP connection on that port from every non-loopback address of this machine.
#[test]
fn the_console_answers_on_loopback_and_refuses_every_other_interface() {
    let database_url = match std::env::var("DATABASE_URL") {
        Ok(u) if !u.trim().is_empty() => u,
        _ => panic!("CANNOT VERIFY: DATABASE_URL is not set, so the console cannot be booted for real; export the gate's database (AGENTS.md rule 5) and re-run"),
    };
    let (console_url, role, rt) = powerless_role(&database_url);
    let others = non_loopback_addresses();
    assert!(
        !others.is_empty(),
        "CANNOT VERIFY: this machine reports no non-loopback address, so there is no interface to be refused from"
    );
    let port = free_loopback_port();
    let bind = format!("127.0.0.1:{port}");
    let child = console_command(&[
        ("COVEX_CONSOLE_BIND", &bind),
        ("COVEX_CONSOLE_DATABASE_URL", &console_url),
        (
            "COVEX_CONSOLE_BACKEND_STATUS_URL",
            "http://127.0.0.1:1/status",
        ),
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .expect("spawn the console");
    let mut guard = Guard(child);

    // Up on loopback: poll /healthz until it answers, or until the process dies with a reason.
    let loopback: SocketAddr = bind.parse().expect("bind parses");
    let started = Instant::now();
    let health = loop {
        if let Some(status) = guard.0.try_wait().expect("try_wait") {
            let mut err = String::new();
            if let Some(mut e) = guard.0.stderr.take() {
                let _ = e.read_to_string(&mut err);
            }
            panic!("the console exited early ({status}) instead of serving: stderr:\n{err}");
        }
        if let Ok(resp) = http_get(loopback, "/healthz") {
            break resp;
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "the console did not answer on {bind} within 60s"
        );
        std::thread::sleep(Duration::from_millis(250));
    };
    assert!(
        health.starts_with("HTTP/1.1 200") || health.starts_with("HTTP/1.0 200"),
        "healthz over loopback: {health}"
    );
    assert!(
        health.contains("ok role="),
        "healthz names the role: {health}"
    );
    // The live console proved its own role powerless before it served anything (A2). This is
    // the green side against the REAL binary; the red side is
    // console_role_tests::the_console_refuses_to_serve_through_a_role_that_can_write.
    assert!(
        health.contains(&role) && health.contains("write=none"),
        "healthz names the role it connected as and says it cannot write: {health}"
    );
    let lower = health.to_ascii_lowercase();
    assert!(
        lower.contains("content-security-policy: default-src 'none'; style-src 'self'"),
        "the console headers are on: {health}"
    );
    assert!(lower.contains("x-content-type-options: nosniff"));
    assert!(lower.contains("cache-control: no-store"));
    let index = http_get(loopback, "/").expect("index over loopback");
    assert!(index.contains("<!doctype html>") && !index.to_ascii_lowercase().contains("<script"));

    // And refused everywhere else. A connection that succeeds is the failure this spec exists
    // to catch; a timeout is also a refusal (a firewall dropping the packet).
    let mut refused = 0;
    for ip in &others {
        let addr = SocketAddr::new(*ip, port);
        match TcpStream::connect_timeout(&addr, Duration::from_secs(2)) {
            Ok(_) => panic!(
                "the console ACCEPTED a connection on non-loopback address {addr}; it must be reachable on loopback only"
            ),
            Err(_) => refused += 1,
        }
    }
    assert_eq!(refused, others.len());
    assert!(
        refused >= 1,
        "at least one non-loopback interface must have been tried"
    );
    drop(guard);
    drop_role(&database_url, &role, &rt);
}
