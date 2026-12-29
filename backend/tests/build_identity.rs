#[test]
fn build_id_is_the_embedded_revision_and_never_uses_runtime_settings() {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_covex-backend"))
        .env_clear()
        .env("GIT_COMMIT", "e".repeat(40))
        .env("KASPA_NETWORK", "invalid")
        .arg("--build-id")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        format!("covex-backend-source[{}]\n", env!("COVEX_BUILD_GIT_COMMIT"))
    );
}
