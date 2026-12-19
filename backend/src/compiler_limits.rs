// One common child budget across editor, event templates, local execution,
// claims and internal calls. HTTP queueing is separate and asynchronous.
use anyhow::{bail, Context, Result};
use std::io::Read;
use std::path::Path;
use std::process::Command;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::Semaphore;

pub(crate) const ARTIFACT_LIMIT: u64 = 8 * 1024 * 1024;
const ADDRESS_SPACE: u64 = 256 * 1024 * 1024;
pub(crate) const BUSY: &str = "The compiler is busy. Try again shortly.";
pub(crate) const RESOURCE_LIMIT: &str = "COMPILE_FAILED_DIAG:Compilation reached the resource limit. Reduce generated code or split the contract, then compile again.";

// The HTTP future owns the sole strong reference. A dropped future signals
// its worker only. Non-editor calls use an untracked lease (Default).
#[derive(Clone, Default)]
pub(crate) struct RequestLease(Option<std::sync::Weak<()>>);

impl RequestLease {
    pub(crate) fn tracked() -> (std::sync::Arc<()>, Self) {
        let owner = std::sync::Arc::new(());
        let lease = Self(Some(std::sync::Arc::downgrade(&owner)));
        (owner, lease)
    }

    pub(crate) fn check(&self) -> Result<()> {
        if self
            .0
            .as_ref()
            .is_some_and(|owner| owner.strong_count() == 0)
        {
            bail!("COMPILER_UNAVAILABLE: request cancelled");
        }
        Ok(())
    }

    // Both tools write diagnostics to files. Never hold a live worker
    // permit after returning, even on cancellation or a failed try_wait.
    pub(crate) fn wait(
        &self,
        child: &mut std::process::Child,
        limit: Duration,
        deadline_message: &str,
    ) -> Result<std::process::ExitStatus> {
        let started = std::time::Instant::now();
        let failure = loop {
            if let Err(e) = self.check() {
                break e;
            }
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Ok(None) if started.elapsed() < limit => {
                    let delay = if started.elapsed().as_millis() < 5 {
                        1
                    } else {
                        5
                    };
                    std::thread::sleep(Duration::from_millis(delay));
                }
                Ok(None) => break anyhow::anyhow!("COMPILE_FAILED_DIAG:{deadline_message}"),
                Err(_) => break anyhow::anyhow!("COMPILER_UNAVAILABLE"),
            }
        };
        let _ = child.kill();
        let _ = child.wait();
        Err(failure)
    }
}

pub(crate) fn parallelism() -> usize {
    static CAP: OnceLock<usize> = OnceLock::new();
    *CAP.get_or_init(|| {
        std::env::var("COVEX_COMPILE_CONCURRENCY")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(4usize)
            .clamp(1, 16)
    })
}

// Direct event and lookup jobs can overlap the HTTP workers. Give these
// synchronous calls one short bounded grace period for a child to exit.
// Waiting never creates another task and holds no files or child processes.
struct ChildPool {
    available: Mutex<usize>,
    ready: Condvar,
    waiters: Semaphore,
}

impl ChildPool {
    fn new(cap: usize) -> Self {
        Self {
            available: Mutex::new(cap),
            ready: Condvar::new(),
            waiters: Semaphore::new(cap * 4),
        }
    }

    fn reserve(&self, limit: Duration) -> Result<ChildPermit<'_>> {
        let mut available = self.available.lock().map_err(|_| anyhow::anyhow!(BUSY))?;
        if *available == 0 {
            let _waiting = self
                .waiters
                .try_acquire()
                .map_err(|_| anyhow::anyhow!(BUSY))?;
            (available, _) = self
                .ready
                .wait_timeout_while(available, limit, |n| *n == 0)
                .map_err(|_| anyhow::anyhow!(BUSY))?;
            if *available == 0 {
                bail!(BUSY);
            }
        }
        *available -= 1;
        Ok(ChildPermit(self))
    }
}

pub(super) struct ChildPermit<'a>(&'a ChildPool);

impl Drop for ChildPermit<'_> {
    fn drop(&mut self) {
        *self.0.available.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        self.0.ready.notify_one();
    }
}

pub(super) fn child_permit() -> Result<ChildPermit<'static>> {
    static CHILDREN: OnceLock<ChildPool> = OnceLock::new();
    CHILDREN
        .get_or_init(|| ChildPool::new(parallelism()))
        .reserve(Duration::from_millis(200))
}

pub(super) fn command(binary: &str, workspace: &Path) -> Result<Command> {
    let path = super::compiler_file(binary).context("COMPILER_UNAVAILABLE")?;
    #[cfg(target_os = "linux")]
    let mut cmd = {
        // util-linux execs the compiler in the same process, so the existing
        // deadline still kills and reaps exactly the child holding the permit.
        let mut cmd = Command::new("/usr/bin/prlimit");
        cmd.arg(format!("--as={ADDRESS_SPACE}"))
            .arg(format!("--fsize={ARTIFACT_LIMIT}"))
            .args(["--core=0", "--"])
            .arg(path);
        cmd
    };
    #[cfg(not(target_os = "linux"))]
    let mut cmd = Command::new(path);
    cmd.current_dir(workspace)
        .env_clear()
        .env("TMPDIR", workspace);
    Ok(cmd)
}

pub(crate) fn read_artifact(path: &Path) -> Result<Vec<u8>> {
    let file = std::fs::File::open(path).context("compiler did not write an artifact")?;
    let mut bytes = Vec::new();
    file.take(ARTIFACT_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > ARTIFACT_LIMIT {
        bail!(RESOURCE_LIMIT);
    }
    Ok(bytes)
}

// Cache only a digest of the installed executable. Never retain a user's
// source, constructor values, artifact or diagnostic across compilations.
#[cfg(unix)]
pub(super) fn binary_digest(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    use std::os::unix::fs::MetadataExt;

    type Stamp = (u64, u64, u64, i64, i64, i64, i64);
    static LAST: Mutex<Option<(Stamp, String)>> = Mutex::new(None);
    let mut file = std::fs::File::open(path).ok()?;
    let stamp = |f: &std::fs::File| {
        let m = f.metadata().ok()?;
        Some((
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec(),
        ))
    };
    let before = stamp(&file)?;
    let mut last = LAST.lock().ok()?;
    if let Some((id, hash)) = &*last {
        if *id == before {
            return Some(hash.clone());
        }
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).ok()?;
    if stamp(&file)? != before {
        return None;
    }
    let value = hex::encode(hash.finalize());
    *last = Some((before, value.clone()));
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn child_capacity_is_bounded_and_reusable_on_failure() {
        let slots = ChildPool::new(1);
        let task = || -> Result<()> {
            let _slot = slots.reserve(Duration::ZERO)?;
            assert_eq!(
                slots
                    .reserve(Duration::from_millis(1))
                    .err()
                    .unwrap()
                    .to_string(),
                BUSY
            );
            bail!("compile failed")
        };
        assert!(task().is_err());
        assert!(slots.reserve(Duration::ZERO).is_ok());
        assert_eq!(slots.waiters.available_permits(), 4);
    }

    #[test]
    fn oversized_artifact_refused() {
        let dir = super::super::CompileFiles::new().unwrap();
        let file = dir.0.join("artifact.json");
        std::fs::File::create(&file)
            .unwrap()
            .set_len(ARTIFACT_LIMIT + 1)
            .unwrap();
        assert_eq!(
            read_artifact(&file).unwrap_err().to_string(),
            RESOURCE_LIMIT
        );
    }

    #[cfg(unix)]
    #[test]
    fn compiler_file_identity_changes_on_replacement_or_edit() {
        let dir = super::super::CompileFiles::new().unwrap();
        let file = dir.0.join("artifact.json");
        let replacement = dir.0.join("args.json");
        std::fs::write(&file, "first").unwrap();
        let initial = binary_digest(&file).unwrap();
        assert_eq!(binary_digest(&file).unwrap(), initial);
        std::fs::write(&replacement, "other").unwrap();
        std::fs::rename(replacement, &file).unwrap();
        assert_ne!(binary_digest(&file).unwrap(), initial);
        std::fs::write(&file, "in-place change").unwrap();
        assert_eq!(
            binary_digest(&file),
            super::super::sha256_hex_of_file(&file)
        );
        std::fs::remove_file(&file).unwrap();
        assert!(binary_digest(&file).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn compiler_process_has_private_directory_no_inherited_environment_and_hard_limits() {
        let dir = super::super::CompileFiles::new().unwrap();
        let mut cmd = command("/bin/sh", &dir.0).unwrap();
        let probe = r#"test "$PWD" = "$TMPDIR" && test -z "$HOME" &&
            test "$(ulimit -v)" -eq 262144 && test "$(ulimit -c)" -eq 0 &&
            grep -q '^Max file size *8388608 ' /proc/self/limits"#;
        assert!(cmd.args(["-c", probe]).status().unwrap().success());
    }
}
