//! Read a single raw v0 replay record and write the native execution counters.
//! No caller data is accepted on the command line or included in diagnostics.

use covex_toccata_engine::{measured_replay, METER_INPUT_LIMIT};
use std::io::{self, Read, Write};
use std::process::ExitCode;

fn run() -> Option<()> {
    if std::env::args_os().nth(1).is_some() {
        return None;
    }
    let mut blob = Vec::new();
    io::stdin()
        .lock()
        .take(METER_INPUT_LIMIT as u64 + 1)
        .read_to_end(&mut blob)
        .ok()?;
    let usage = measured_replay(&blob).ok()?;
    let mut record = [0; 17];
    record[..8].copy_from_slice(&usage.used_script_units.to_le_bytes());
    record[8..16].copy_from_slice(&usage.allowed_script_units.to_le_bytes());
    record[16] = u8::try_from(usage.used_sig_ops).ok()?;
    let mut out = io::stdout().lock();
    out.write_all(&record).ok()?;
    out.flush().ok()
}

fn main() -> ExitCode {
    // Even an unexpected VM panic must not print private transaction data.
    std::panic::set_hook(Box::new(|_| {}));
    match run() {
        Some(()) => ExitCode::SUCCESS,
        None => ExitCode::FAILURE,
    }
}
