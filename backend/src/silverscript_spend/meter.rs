//! Run the pinned transaction engine on the exact prepared v0 input. No
//! arguments, logs or diagnostic traces may carry a signed transaction.
use super::{BudgetEstimate, SignableTransaction, SilverscriptSpendPlan, COMPUTE_BUDGET_MAX};
use crate::toccata_oracle::{
    meter_binary, replay_blob, sigops_upper_bound, FREE_SCRIPT_UNITS_PER_INPUT,
    SCRIPT_UNITS_PER_BUDGET_UNIT, SCRIPT_UNITS_PER_SIGOP,
};
use std::process::Stdio;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

const MAX_REQUEST: usize = 512 * 1024;
const REPLY: usize = 17;

fn decode(bytes: &[u8], committed: u8, scanned: u64) -> Option<BudgetEstimate> {
    let frame: &[u8; REPLY] = bytes.try_into().ok()?;
    let used = u64::from_le_bytes(frame[0..8].try_into().ok()?);
    let allowed = u64::from_le_bytes(frame[8..16].try_into().ok()?);
    let sigops = u64::from(frame[16]);
    if used == 0
        || used > allowed
        || allowed != u64::from(committed) * SCRIPT_UNITS_PER_SIGOP + FREE_SCRIPT_UNITS_PER_INPUT
        || used < sigops * SCRIPT_UNITS_PER_SIGOP
        || sigops > scanned
    {
        return None;
    }
    let paid = used.saturating_sub(FREE_SCRIPT_UNITS_PER_INPUT);
    Some(BudgetEstimate {
        script_units: used,
        compute_budget: u16::try_from(paid.div_ceil(SCRIPT_UNITS_PER_BUDGET_UNIT)).ok()?,
        compute_budget_max: COMPUTE_BUDGET_MAX,
        sig_ops_warning: scanned > u64::from(committed),
    })
}

async fn process(executable: &std::path::Path, wire: &[u8]) -> Option<Vec<u8>> {
    if !executable.is_absolute() || wire.is_empty() || wire.len() > MAX_REQUEST {
        return None;
    }
    let mut child = Command::new("/usr/bin/prlimit")
        .args([
            "--as=268435456",
            "--cpu=2",
            "--core=0",
            "--fsize=0",
            "--nofile=32",
            "--",
        ])
        .arg(executable)
        .env_clear()
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut input = child.stdin.take()?;
    let mut output = child.stdout.take()?.take(REPLY as u64 + 1);
    let mut bytes = vec![];
    let write = async move {
        input.write_all(wire).await?;
        input.shutdown().await
    };
    let (sent, received, status) =
        tokio::join!(write, output.read_to_end(&mut bytes), child.wait());
    sent.ok()?;
    (received.ok()? == REPLY && status.ok()?.success()).then_some(bytes)
}

pub(super) async fn measure(plan: &SilverscriptSpendPlan, script: &[u8]) -> Option<BudgetEstimate> {
    let executable = meter_binary()?;
    let mut tx = plan.unsigned_tx.clone();
    if tx.version != 0
        || tx.inputs.len() != 1
        || tx.outputs.len() != 1
        || tx.inputs[0].sig_op_count != plan.sig_op_count
    {
        return None;
    }
    tx.inputs[0].signature_script = script.to_vec();
    let populated = SignableTransaction::with_entries(tx, vec![plan.entry_utxo.clone()]);
    let wire = replay_blob(&populated, 0).ok()?;
    let reply = timeout(Duration::from_secs(3), process(&executable, &wire))
        .await
        .ok()??;
    decode(
        &reply,
        plan.sig_op_count,
        sigops_upper_bound(&plan.redeem_bytes())?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(used: u64, limit: u64, ops: u8) -> Vec<u8> {
        [used.to_le_bytes().as_slice(), &limit.to_le_bytes(), &[ops]].concat()
    }
    #[test]
    fn only_a_complete_consistent_replay_frame_can_price_the_committed_input() {
        for (used, cost) in [(9999, 0), (10000, 1), (19999, 1), (20000, 2), (109999, 10)] {
            let quote = decode(&frame(used, 109999, 0), 1, 0).unwrap();
            assert_eq!(quote.compute_budget, cost);
            assert_eq!(quote.script_units, used);
        }
        let valid = frame(100035, 109999, 1);
        assert!(decode(&valid, 1, 2).unwrap().sig_ops_warning);
        assert!(!decode(&valid, 1, 1).unwrap().sig_ops_warning);
        assert!(decode(&valid, 1, 0).is_none());
        for len in 0..REPLY {
            assert!(decode(&valid[..len], 1, 1).is_none());
        }
        for bad in [
            [valid, vec![0]].concat(),
            frame(0, 109999, 0),
            frame(99999, 109999, 1),
            frame(100035, 109998, 1),
            frame(100035, 110000, 1),
            frame(110000, 109999, 1),
            frame(100035, 109999, 2),
            frame(u64::MAX, u64::MAX, 0),
        ] {
            assert!(decode(&bad, 1, 1).is_none());
        }
    }

    #[tokio::test]
    async fn meter_rejects_bad_paths_bad_output_and_bad_exits() {
        use std::path::Path;
        for path in ["relative", "/bin/false", "/bin/true", "/bin/cat", "/absent"] {
            assert!(process(Path::new(path), &[0; REPLY + 1]).await.is_none());
        }
        assert!(process(Path::new("/bin/cat"), &[]).await.is_none());
        assert!(process(Path::new("/bin/cat"), &vec![0; MAX_REQUEST + 1])
            .await
            .is_none());
    }
}
