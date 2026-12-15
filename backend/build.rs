// Bakes the source commit into the binary at BUILD time as COVEX_BUILD_GIT_COMMIT.
//
// Why this exists (infra-02): the running backend reports /status.git_commit_full for deploy
// verification and covex-watch. The old runtime fallback shelled `git rev-parse` in the
// shared runtime dir, which fe_deploy/hard_deploy hard-reset on every deploy, so /status
// could report a commit the running binary was NOT built from (observed: /status showed
// aa157dc3 while the binary was built at ff6e5833). Capturing the commit here, at compile
// time, ties the reported value to the actual binary and is immune to later dir resets.
//
// Resolution order, all at build time:
//   1. GIT_COMMIT env passed by the build/deploy script (authoritative when set)
//   2. `git rev-parse HEAD` in the crate dir being compiled
//   3. "unknown" (never fail the build over provenance)
// The value is emitted as a rustc env so `env!("COVEX_BUILD_GIT_COMMIT")` reads it.

use std::{path::PathBuf, process::Command};

fn is_full_object_id(value: &str) -> bool {
    matches!(value.len(), 40 | 64)
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn git_stdout(args: &[&str]) -> Option<String> {
    Command::new("git")
        .args(args)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|output| output.trim().to_string())
        .filter(|output| !output.is_empty())
}

fn watch_git_path(spec: &str) {
    let Some(raw_path) = git_stdout(&["rev-parse", "--git-path", spec]) else {
        return;
    };
    let path = PathBuf::from(raw_path);
    let resolved = if path.is_absolute() {
        path
    } else {
        match std::env::current_dir() {
            Ok(current_dir) => current_dir.join(&path),
            Err(_) => path,
        }
    };
    println!("cargo:rerun-if-changed={}", resolved.display());
}

fn main() {
    println!("cargo:rerun-if-env-changed=GIT_COMMIT");

    let commit = std::env::var("GIT_COMMIT")
        .ok()
        .filter(|c| is_full_object_id(c))
        .or_else(|| git_stdout(&["rev-parse", "HEAD"]).filter(|s| is_full_object_id(s)))
        .unwrap_or_else(|| "unknown".to_string());

    println!("cargo:rustc-env=COVEX_BUILD_GIT_COMMIT={commit}");

    // Cargo runs build scripts from the package root. This repository's package is in backend/,
    // and linked worktrees use a .git pointer file, so literal .git paths do not identify the
    // repository metadata. Ask Git for the real per-worktree paths instead.
    watch_git_path("HEAD");
    if let Some(reference) = git_stdout(&["symbolic-ref", "-q", "HEAD"]) {
        watch_git_path(&reference);
    }
    watch_git_path("packed-refs");
}
