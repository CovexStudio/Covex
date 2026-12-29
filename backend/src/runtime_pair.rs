//! Independently reviewed node and executable pair for mainnet handoff.
//! No default profile. A missing or stale review does not stop read-only indexing.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SCHEMA: &str = "covex.runtime-pair.v1";
const MAX_AGE: i64 = 90;
const REVIEW_LIMIT: u64 = 4096;
static LAST: Mutex<Option<Sample>> = Mutex::new(None);

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Builds {
    node_version: String,
    rpc_api_version: u16,
    rpc_api_revision: u16,
    backend_commit: String,
    engine_sha256: String,
    replay_sha256: String,
    joined_sha256: String,
    meter_sha256: String,
    compiler_sha256: String,
    relay_sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    schema: String,
    network: String,
    reviewed_at: i64,
    expires_at: i64,
    builds: Builds,
}

fn version_ok(value: &str) -> bool {
    let v = value.strip_prefix('v').unwrap_or(value);
    let release = v.split(['-', '+']).next().unwrap_or_default();
    value.len() <= 64
        && release.split('.').count() == 3
        && release
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        && v.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-+_".contains(&c))
}

fn hash_ok(hash: &str) -> bool {
    hash.len() == 64
        && hash.bytes().any(|c| c != b'0')
        && hash
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn read_review(path: &Path, digest: &str) -> Result<Review, &'static str> {
    if !path.is_absolute() || !hash_ok(digest) {
        return Err("review_unconfigured");
    }
    let metadata = path.metadata().map_err(|_| "review_unavailable")?;
    if !metadata.is_file() || metadata.len() > REVIEW_LIMIT {
        return Err("review_invalid");
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| "review_unavailable")?
        .take(REVIEW_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "review_unavailable")?;
    if bytes.len() as u64 != metadata.len() || hex::encode(Sha256::digest(&bytes)) != digest {
        return Err("review_changed");
    }
    let review: Review = serde_json::from_slice(&bytes).map_err(|_| "review_invalid")?;
    if review.schema != SCHEMA
        || review.network != "mainnet"
        || review.reviewed_at <= 0
        || review.reviewed_at >= review.expires_at
    {
        return Err("review_invalid");
    }
    Ok(review)
}

// File timestamps can coincide across equal-length edits. Always measure
// the bytes at handoff, even when the path, inode and timestamps still match.
#[cfg(unix)]
fn measure(path: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let stamp = |m: std::fs::Metadata| {
        (m.is_file() && m.len() > 0 && m.mode() & 0o111 != 0).then_some((
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec(),
        ))
    };
    if !path.is_absolute() {
        return None;
    }
    let before = stamp(path.metadata().ok()?)?;
    let mut file = std::fs::File::open(path).ok()?;
    if stamp(file.metadata().ok()?)? != before {
        return None;
    }
    let mut hash = Sha256::new();
    if std::io::copy(&mut file, &mut hash).ok()? != before.2
        || stamp(file.metadata().ok()?)? != before
        || stamp(path.metadata().ok()?)? != before
    {
        return None;
    }
    Some(hex::encode(hash.finalize()))
}

fn binary(path: &Path) -> String {
    #[cfg(unix)]
    return measure(path).unwrap_or_default();
    #[cfg(not(unix))]
    String::new()
}

struct Sample {
    observed_at: i64,
    builds: Builds,
    review: Result<Review, &'static str>,
}

impl Sample {
    fn reason(&self, now: i64) -> &'static str {
        if !(0..MAX_AGE).contains(&now.saturating_sub(self.observed_at)) {
            return "observation_stale";
        }
        let review = match &self.review {
            Ok(review) => review,
            Err(reason) => return reason,
        };
        if !(review.reviewed_at..review.expires_at).contains(&now) {
            return "outside_review_window";
        }
        let observed = &self.builds;
        let expected = &review.builds;
        if !version_ok(&observed.node_version)
            || observed.node_version != expected.node_version
            || observed.rpc_api_version != expected.rpc_api_version
            || observed.rpc_api_revision != expected.rpc_api_revision
        {
            return "node_mismatch";
        }
        if !crate::is_full_git_commit(&observed.backend_commit)
            || observed.backend_commit.bytes().all(|c| c == b'0')
            || observed.backend_commit != expected.backend_commit
        {
            return "backend_mismatch";
        }
        for (observed, expected, reason) in [
            (
                &observed.engine_sha256,
                &expected.engine_sha256,
                "engine_mismatch",
            ),
            (
                &observed.replay_sha256,
                &expected.replay_sha256,
                "replay_mismatch",
            ),
            (
                &observed.joined_sha256,
                &expected.joined_sha256,
                "joined_mismatch",
            ),
            (
                &observed.meter_sha256,
                &expected.meter_sha256,
                "meter_mismatch",
            ),
            (
                &observed.compiler_sha256,
                &expected.compiler_sha256,
                "compiler_mismatch",
            ),
            (
                &observed.relay_sha256,
                &expected.relay_sha256,
                "relay_mismatch",
            ),
        ] {
            if !hash_ok(observed) || observed != expected {
                return reason;
            }
        }
        "matched"
    }

    fn status(&self, now: i64) -> Value {
        let reason = self.reason(now);
        json!({
            "schema": SCHEMA, "matched": reason == "matched", "reason": reason,
            "observed_at": self.observed_at, "observed": self.builds,
            "expires_at": self.review.as_ref().ok().map(|r| r.expires_at)
        })
    }
}

fn configured_path(key: &str) -> PathBuf {
    PathBuf::from(std::env::var(key).unwrap_or_default().trim())
}

fn sample(version: String, api: u16, revision: u16) -> Sample {
    let observed_at = chrono::Utc::now().timestamp();
    // Only the baked commit may authorize dispatch. The status route's
    // runtime Git fallback is useful for diagnostics but cannot rename a build.
    let stamp = crate::BUILD_GIT_COMMIT;
    let builds = Builds {
        node_version: if version_ok(&version) {
            version
        } else {
            String::new()
        },
        rpc_api_version: api,
        rpc_api_revision: revision,
        backend_commit: if crate::is_full_git_commit(stamp) {
            stamp.to_owned()
        } else {
            String::new()
        },
        engine_sha256: binary(&configured_path("COVEX_TOCCATA_EXEC")),
        replay_sha256: binary(&crate::toccata_oracle::replay2_binary().unwrap_or_default()),
        joined_sha256: binary(&crate::toccata_oracle::joined_binary().unwrap_or_default()),
        meter_sha256: binary(&crate::toccata_oracle::meter_binary().unwrap_or_default()),
        compiler_sha256: binary(&configured_path("SILVERC_PATH")),
        relay_sha256: binary(&crate::bound_submit::helper_path()),
    };
    let review = read_review(
        &configured_path("COVEX_RUNTIME_PAIR_FILE"),
        &std::env::var("COVEX_RUNTIME_PAIR_SHA256").unwrap_or_default(),
    );
    Sample {
        observed_at,
        builds,
        review,
    }
}

/// Sample in the crawler and again on the dispatching connection just before
/// handing off. Only a result for this invocation can satisfy this request.
pub(crate) async fn observe(version: String, api: u16, revision: u16) -> bool {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let result = tokio::time::timeout(std::time::Duration::from_secs(5), async move {
        let permit = SLOTS.acquire().await.ok()?;
        tokio::task::spawn_blocking(move || {
            let _slot = permit;
            sample(version, api, revision)
        })
        .await
        .ok()
    })
    .await;
    let Ok(mut last) = LAST.lock() else {
        return false;
    };
    *last = result.ok().flatten();
    last.as_ref()
        .is_some_and(|s| s.reason(chrono::Utc::now().timestamp()) == "matched")
}

pub(crate) fn clear() {
    if let Ok(mut last) = LAST.lock() {
        *last = None;
    }
}

pub(crate) fn ready() -> bool {
    LAST.lock().is_ok_and(|last| {
        last.as_ref()
            .is_some_and(|s| s.reason(chrono::Utc::now().timestamp()) == "matched")
    })
}

pub(crate) fn status() -> Value {
    LAST.lock()
        .ok()
        .and_then(|last| {
            last.as_ref()
                .map(|s| s.status(chrono::Utc::now().timestamp()))
        })
        .unwrap_or_else(|| json!({"schema":SCHEMA, "matched":false, "reason":"not_observed"}))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn digest(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("pair-fixture-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            let fixture = Self(path);
            for name in ["engine", "replay", "joined", "meter", "compiler", "relay"] {
                fixture.put(name, name.as_bytes());
            }
            fixture
        }

        // Synthetic files for measuring identity. No fixture is ever run.
        fn put(&self, name: &str, bytes: &[u8]) {
            let path = self.0.join(name);
            fs::write(&path, bytes).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }

        fn builds(&self) -> Builds {
            Builds {
                node_version: "0.0.1-fixture".into(),
                rpc_api_version: 12,
                rpc_api_revision: 3,
                backend_commit: "a".repeat(40),
                engine_sha256: binary(&self.0.join("engine")),
                replay_sha256: binary(&self.0.join("replay")),
                joined_sha256: binary(&self.0.join("joined")),
                meter_sha256: binary(&self.0.join("meter")),
                compiler_sha256: binary(&self.0.join("compiler")),
                relay_sha256: binary(&self.0.join("relay")),
            }
        }

        fn profile(&self) -> Value {
            json!({"schema":SCHEMA, "network":"mainnet", "reviewed_at":100,
                "expires_at":300, "builds":self.builds()})
        }

        fn write(&self, raw: &str) -> String {
            fs::write(self.0.join("review"), raw).unwrap();
            digest(raw.as_bytes())
        }

        fn check(&self, expected: &str) -> Sample {
            Sample {
                observed_at: 150,
                builds: self.builds(),
                review: read_review(&self.0.join("review"), expected),
            }
        }
    }

    #[test]
    fn b1_review_requires_independent_digest_strict_fields_and_fixed_network() {
        let f = Fixture::new();
        let profile = f.profile();
        let raw = profile.to_string();
        assert_eq!(f.check("").reason(150), "review_unconfigured");
        assert_eq!(
            f.check(&digest(raw.as_bytes())).reason(150),
            "review_unavailable"
        );
        let pin = f.write(&raw);
        assert_eq!(f.check("").reason(150), "review_unconfigured");
        assert_eq!(f.check(&pin).reason(150), "matched");
        f.write(&format!("{raw}\n"));
        assert_eq!(f.check(&pin).reason(150), "review_changed");
        for bad in [
            raw.replace("mainnet", "testnet-12"),
            raw.replace(SCHEMA, "v2"),
            raw.replace("\"network\":", "\"network\":\"mainnet\",\"network\":"),
            raw.replace("\"builds\":", "\"override\":true,\"builds\":"),
            raw.replace("\"node_version\":", "\"approval\":true,\"node_version\":"),
            raw.replace("\"reviewed_at\":100", "\"reviewed_at\":300"),
            raw.replace("\"rpc_api_version\":12", "\"rpc_api_version\":65536"),
            raw.replace("\"expires_at\":300", "\"other\":300"),
            "x".repeat(4097),
            "{private/fixture".into(),
        ] {
            let sample = f.check(&f.write(&bad));
            assert_eq!(sample.reason(150), "review_invalid");
            assert!(!sample.status(150).to_string().contains("private"));
        }
        assert!(read_review(Path::new("relative"), &pin).is_err());
        assert!(read_review(&f.0, &pin).is_err());
    }

    #[test]
    fn b1_node_build_api_backend_and_clock_must_match_at_handoff() {
        let f = Fixture::new();
        let pin = f.write(&f.profile().to_string());
        let mut sample = f.check(&pin);
        assert_eq!(sample.reason(149), "observation_stale");
        assert_eq!(sample.reason(239), "matched");
        assert_eq!(sample.reason(240), "observation_stale");
        sample.observed_at = 99;
        assert_eq!(sample.reason(99), "outside_review_window");
        sample.observed_at = 290;
        assert_eq!(sample.reason(299), "matched");
        assert_eq!(sample.reason(300), "outside_review_window");
        sample.builds.node_version = "0.0.2-fixture".into();
        assert_eq!(sample.reason(299), "node_mismatch");
        let out = sample.status(299);
        assert_eq!(out["matched"], false);
        assert_eq!(out["observed"]["node_version"], "0.0.2-fixture");
        assert_eq!(out["observed"]["engine_sha256"], digest(b"engine"));
        assert_eq!(out["observed"]["joined_sha256"], digest(b"joined"));
        assert_eq!(out["observed"]["meter_sha256"], digest(b"meter"));
        assert!(!out.to_string().contains("pair-fixture-"));
        assert!(!out.to_string().contains(&pin));
        for key in ["rpc_api_version", "rpc_api_revision", "backend_commit"] {
            let mut profile = f.profile();
            profile["builds"][key] = if key == "backend_commit" {
                json!("b".repeat(40))
            } else {
                json!(7)
            };
            assert_eq!(
                f.check(&f.write(&profile.to_string())).reason(150),
                if key == "backend_commit" {
                    "backend_mismatch"
                } else {
                    "node_mismatch"
                }
            );
        }
        for bad in [
            "",
            "0.1",
            "unknown",
            "1.2.3?token=redacted",
            "ws://localhost",
            "1.2.3\n",
        ] {
            assert!(!version_ok(bad));
        }
    }

    #[test]
    fn b1_meter_requires_an_independent_current_pin() {
        assert_current_pin("meter", "meter_sha256", "meter_mismatch");
    }

    #[test]
    fn b1_joined_requires_an_independent_current_pin() {
        assert_current_pin("joined", "joined_sha256", "joined_mismatch");
    }

    fn assert_current_pin(binary_name: &str, field: &str, reason: &str) {
        let f = Fixture::new();
        let mut old = f.profile();
        let fields = old["builds"].as_object_mut().unwrap();
        assert!(fields.remove(field).is_some());
        let pin = f.write(&old.to_string());
        assert_eq!(f.check(&pin).reason(150), "review_invalid");

        let reviewed = f.profile();
        let current = f.write(&reviewed.to_string());
        assert_eq!(f.check(&pin).reason(150), "review_changed");
        assert_eq!(f.check(&current).reason(150), "matched");
        for invalid in ["".to_owned(), "0".repeat(64), digest(b"replay")] {
            let mut profile = f.profile();
            profile["builds"][field] = json!(invalid);
            let sample = f.check(&f.write(&profile.to_string()));
            assert_eq!(sample.reason(150), reason);
            assert_eq!(sample.status(150)["matched"], false);
        }
        // An unavailable binary cannot match even a review generated in its absence.
        fs::remove_file(f.0.join(binary_name)).unwrap();
        let pin = f.write(&f.profile().to_string());
        assert_eq!(f.check(&pin).reason(150), reason);
    }

    #[test]
    fn b1_each_binary_is_measured_after_edit_removal_replacement_and_restore() {
        let f = Fixture::new();
        let pin = f.write(&f.profile().to_string());
        for name in ["engine", "replay", "joined", "meter", "compiler", "relay"] {
            let reason = format!("{name}_mismatch");
            let path = f.0.join(name);
            f.put(name, vec![b'x'; name.len()].as_slice());
            assert_eq!(f.check(&pin).reason(150), reason);
            fs::remove_file(&path).unwrap();
            assert_eq!(f.check(&pin).reason(150), reason);
            f.put(name, name.as_bytes());
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
            assert_eq!(f.check(&pin).reason(150), reason);
            f.put("replacement", name.as_bytes());
            fs::rename(f.0.join("replacement"), &path).unwrap();
            assert_eq!(f.check(&pin).reason(150), "matched");
        }
        f.put("engine", b"");
        let profile = f.profile();
        assert_eq!(
            f.check(&f.write(&profile.to_string())).reason(150),
            "engine_mismatch"
        );
    }
}
