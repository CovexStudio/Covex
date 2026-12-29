//! Request bytes are private. Only the installed binary and a constant
//! operation name may reach the process list. Callers verify the reply.
use super::ToccataExecOutcome as Outcome;
use std::{
    path::Path,
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

pub(super) const MAX_FRAME: usize = 2 * 1024 * 1024;
const STDOUT: u64 = 65536;
const STDERR: u64 = 4096;

pub(super) fn unavailable() -> Outcome {
    Outcome::FailedToStart("The local engine could not verify this request.".to_owned())
}

async fn process(binary: &Path, mode: &str, wire: &[u8]) -> Option<Output> {
    if !binary.is_absolute() || wire.is_empty() || wire.len() > MAX_FRAME {
        return None;
    }
    let mut child = Command::new("/usr/bin/prlimit")
        .args([
            "--as=268435456",
            "--cpu=3",
            "--core=0",
            "--fsize=0",
            "--nofile=32",
            "--",
        ])
        .arg(binary)
        .arg(mode)
        .env_clear()
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut input = child.stdin.take()?;
    let mut out = child.stdout.take()?.take(STDOUT + 1);
    let mut err = child.stderr.take()?.take(STDERR + 1);
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let write = async move {
        input.write_all(wire).await?;
        input.shutdown().await
    };
    let (_, n, m, status) = tokio::try_join!(
        write,
        out.read_to_end(&mut stdout),
        err.read_to_end(&mut stderr),
        child.wait()
    )
    .ok()?;
    if n > STDOUT as usize || m > STDERR as usize || !matches!(status.code(), Some(0 | 1)) {
        return None;
    }
    Some(Output {
        stdout,
        stderr,
        status,
    })
}

pub(super) async fn invoke(binary: &Path, mode: &'static str, wire: &[u8]) -> Outcome {
    match tokio::time::timeout(Duration::from_secs(5), process(binary, mode, wire)).await {
        Ok(Some(output)) => Outcome::Finished(output),
        Ok(None) => unavailable(),
        Err(_) => Outcome::TimedOut,
    }
}

// Synchronous plan builders also run in async request handlers. Keep the
// bounded pipe driver independent of the caller's Tokio runtime.
pub(crate) fn run(binary: &Path, mode: &'static str, wire: &[u8]) -> Outcome {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .spawn_scoped(scope, || {
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return unavailable();
                };
                rt.block_on(invoke(binary, mode, wire))
            })
            .ok()
            .and_then(|job| job.join().ok())
            .unwrap_or_else(unavailable)
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_ambient_or_unbounded_requests() {
        for (path, wire) in [
            ("relative", vec![1]),
            ("/bin/true", vec![]),
            ("/bin/true", vec![0; MAX_FRAME + 1]),
            ("/missing-helper", vec![1]),
        ] {
            assert!(matches!(
                run(Path::new(path), "replay2-stdin", &wire),
                Outcome::FailedToStart(_)
            ));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn private_data_only_enters_stdin_and_output_is_bounded() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("oracle-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let executable = dir.join("fixture");
        let probe = |program: &str| {
            std::fs::write(&executable, format!("#!/bin/sh\nset -eu\n{program}\n")).unwrap();
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
            run(&executable, "replay2-stdin", b"fixture-only\n")
        };
        let response = probe(
            r#"test "$#" = 1 && test "$1" = replay2-stdin || exit 2
test "$PWD" = / && test -z "${HOME:-}" || exit 2
read -r word
test "$word" = fixture-only
echo received"#,
        );
        assert!(
            matches!(response,Outcome::Finished(out) if out.status.success() && out.stdout==b"received\n" && out.stderr.is_empty())
        );
        for program in [
            "read -r word; exit 2",
            "read -r word; /usr/bin/head -c 65537 /dev/zero",
            "read -r word; /usr/bin/head -c 4097 /dev/zero >&2",
        ] {
            assert!(matches!(probe(program), Outcome::FailedToStart(_)));
        }
        std::fs::remove_file(executable).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
