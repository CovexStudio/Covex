//! Bounded retention for short-lived credentials and operational telemetry.
//!
//! Request-time cleanup remains in each writer, but it cannot clean a quiet table.
//! This task runs once at boot and every five minutes so the published windows have
//! a real maximum rather than depending on a future visitor.

use crate::{csp_report, db};
use std::time::Duration;
use tracing::{error, info};

const INTERVAL: Duration = Duration::from_secs(5 * 60);

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

pub fn spawn(pool: db::Db) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        info!(
            "Retention sweeper started: expired auth tokens and CSP reports are checked every {}s",
            INTERVAL.as_secs()
        );
        let mut ticker = tokio::time::interval(INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            let now = now_secs();
            match db::purge_expired_auth_tokens(&pool, now).await {
                Ok(removed) if removed > 0 => {
                    info!("Retention sweeper removed {removed} expired auth tokens")
                }
                Ok(_) => {}
                Err(err) => error!("Retention sweeper could not purge auth tokens: {err}"),
            }
            match csp_report::purge_expired_reports(&pool, now).await {
                Ok(removed) if removed > 0 => {
                    info!("Retention sweeper removed {removed} expired CSP reports")
                }
                Ok(_) => {}
                Err(err) => error!("Retention sweeper could not purge CSP reports: {err}"),
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_table_cleanup_is_bounded_to_five_minutes() {
        assert_eq!(INTERVAL, Duration::from_secs(300));
        assert!(INTERVAL < Duration::from_secs(3600));
    }
}
