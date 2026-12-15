#!/usr/bin/env bash
# Covenant testing TUI - the one screen for running MAINNET on-chain covenant tests by hand.
# Manual only, by policy: nothing here schedules anything; a test runs when you press run.
#
# Adding a future covenant test = one line in each of NAMES / FILTERS below (the filter is
# the cargo test name; the Rust test lives in covenant/*.rs hooked into covenant_builder.rs).
# Pure bash + curl + jq; no TUI framework, works over any ssh session.
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER="$SCRIPT_DIR/run-mainnet-test.sh"
ENV_FILE="${COVEX_ONCHAIN_ENV_FILE:-/etc/covex/onchain-test.env}"
LOCAL_ENV="$SCRIPT_DIR/.env"
STATUS_URL="${COVEX_STATUS_URL:-http://127.0.0.1:3006/status}"
RECEIPTS="$SCRIPT_DIR/receipts"

# ---- Test registry (grow this as more covenants get on-chain tests) ----
# [2W] = uses both dev wallets as separate actors; SKIPs if wallet 2 is unconfigured.
NAMES=(
    "hashlock   - forged-preimage REJECT, real-preimage CLAIM"
    "singlesig  - wrong-key REJECT, right-key CLAIM"
    "timelock   - CLTV: too-early REJECT, post-maturity CLAIM (~1 min)"
    "rel-time   - CSV: fresh-UTXO REJECT, aged CLAIM (~1 min)"
    "multisig   - 2-of-2: single-sig REJECT, both-wallets CLAIM [2W]"
    "htlc       - forged-preimage REJECT, receiver CLAIM"
    "deadman    - heir-too-early REJECT, owner CLAIM"
    "BINARY SELECT - external oracle: loser-with-public-secret REJECT, winner CLAIM [2W]"
    "TABLE SETTLEMENT  - table model: both pools staked, oracle resolves, one settlement tx + 2% fee [2W]"
    "KIP-10     - output binding: redirect REJECT, skim REJECT, bound CLAIM (gate evidence) [2W]"
    "DEPLOY-ONLY hashlock - lock a stake + save its recovery kit; YOU claim it on /recover"
    "TIMEDECAY LADDER - 3-of-3 now, 2-of-3 at H1, 1-of-3 at H2: pre-H1 REJECT, post-H1 CLAIM"
    "INHERITANCE - owner now, heirs 2-of-3 at T1, executor at T2: heirs-early REJECT, post-T1 CLAIM [2W]"
    "COSIGNER ESCAPE - 2-of-2 now or user alone after CSV: fresh-solo REJECT, coop CLAIM [2W]"
    "VESTING - 2 tranches: early-claim REJECT, clawback CLAIM, post-unlock CLAIM"
    "CANCELABLE - sender revoke vs receiver-after-T: early-receiver REJECT, revoke CLAIM"
    "HTLC REFUND DEBT - premature-refund REJECT, post-CLTV sender REFUND"
    "SELECT REFUND DEBT - fresh-refund REJECT, aged CSV REFUND"
    "ORACLE SELECTOR k=3 - revealed-secret-wrong-key REJECT, winner CLAIM"
    "EQUIVOCATION SLASH - single-preimage REJECT, both-preimages SLASH (keyless, snipeable by design)"
    "ROUTED HTLC - SHA256 hop: forged-preimage REJECT, receiver CLAIM"
    "PUZZLE BOUNTY - wrong-preimage REJECT, preimage CLAIM (keyless, snipeable by design)"
    "ORACLE CONSENSUS 2of3 - 1-of-3 REJECT, 2-of-3 winner CLAIM"
)
FILTERS=(
    "covenant_onchain_mainnet"
    "mainnet_covenant_singlesig"
    "mainnet_covenant_timelock"
    "mainnet_covenant_relative_timelock"
    "mainnet_covenant_multisig"
    "mainnet_covenant_htlc"
    "mainnet_covenant_deadman"
    "mainnet_covenant_binary_select"
    "mainnet_covenant_table_settlement"
    "mainnet_covenant_kip10"
    "mainnet_covenant_hashlock_deploy_only"
    "mainnet_covenant_timedecay"
    "mainnet_covenant_inheritance"
    "mainnet_covenant_cosigner_escape"
    "mainnet_covenant_vesting"
    "mainnet_covenant_cancelable"
    "mainnet_covenant_refund_debt_htlc"
    "mainnet_covenant_refund_debt_select"
    "mainnet_covenant_oracle_selector"
    "mainnet_covenant_equivocation"
    "mainnet_covenant_routed_htlc"
    "mainnet_covenant_puzzle_bounty"
    "mainnet_covenant_oracle_consensus"
)

SEL=0
WALLET=1
LAST_RESULT="none yet (this session)"

node_status() {
    local j
    j="$(curl -fsS --max-time 5 "$STATUS_URL" 2>/dev/null | jq -r \
        '.node_sync.mainnet | "connected=\(.connected) stalled=\(.stalled) behind=\(.behind_daa) tip_age=\(.tip_unchanged_secs)s"' 2>/dev/null)" \
        || { echo "UNREACHABLE ($STATUS_URL)"; return; }
    case "$j" in
        "connected=true stalled=false behind=0"*) echo "SYNCED  ($j)" ;;
        *) echo "NOT READY ($j)" ;;
    esac
}

wallet_state() { # $1 = 1|2 -> configured/placeholder/missing, values never printed
    ( # subshell so sourcing leaks nothing into the TUI process
        set -a
        [ -r "$LOCAL_ENV" ] && . "$LOCAL_ENV" 2>/dev/null
        [ -r "$ENV_FILE" ] && . "$ENV_FILE" 2>/dev/null
        set +a
        kv="COVEX_DEV_WALLET_$1_KEY"; fv="COVEX_DEV_WALLET_$1_KEY_FILE"
        k="${!kv:-}"; f="${!fv:-}"
        if [ -n "$f" ] && [ -r "$f" ]; then echo "file";
        elif [ -n "$k" ]; then case "$k" in REPLACE-*|*your_key*) echo "PLACEHOLDER";; *) echo "inline";; esac
        else echo "MISSING"; fi
    )
}

latest_receipt() { ls -t "$RECEIPTS"/*.json 2>/dev/null | head -n1; }

pause() { echo; read -rp "-- press enter to return to the menu --" _; }

while :; do
    clear
    echo "==============================================================="
    echo " COVEX COVENANT TESTS - MAINNET ONLY - MANUAL ONLY"
    echo "==============================================================="
    echo " node   : $(node_status)"
    echo " wallet : dev-$WALLET   [1:$(wallet_state 1)  2:$(wallet_state 2)]"
    echo " last   : $LAST_RESULT"
    r="$(latest_receipt)"
    [ -n "$r" ] && echo " receipt: $(basename "$r")"
    echo "---------------------------------------------------------------"
    LETTERS="ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    for i in "${!NAMES[@]}"; do
        if [ "$i" -eq "$SEL" ]; then m="->"; else m="  "; fi
        # The label IS the key that selects the entry: 1-9, then 0 for the tenth,
        # then A, B, ... - a numeric label past ten would name a key that cannot exist.
        if [ "$i" -lt 9 ]; then lab=$((i + 1))
        elif [ "$i" -eq 9 ]; then lab=0
        else lab="${LETTERS:$((i - 10)):1}"; fi
        echo " $m [$lab] ${NAMES[$i]}"
    done
    echo "---------------------------------------------------------------"
    echo "  [enter] RUN selected (spends real KAS)   [d] dry-run (0 KAS)"
    echo "  [w] switch wallet   [v] view latest receipt   [n] node health"
    echo "  [s] recover stranded UTXOs   [1-9, 0=10, A-Z=11+] select test   [q] quit"
    echo "==============================================================="
    IFS= read -rsn1 key || break
    case "$key" in
        "") # enter = run selected, live
            clear
            echo ">>> RUNNING: ${NAMES[$SEL]}  (wallet dev-$WALLET)"
            echo ">>> Every accepted txid prints below with its explorer link."
            echo
            if bash "$RUNNER" --wallet "$WALLET" "${FILTERS[$SEL]}"; then
                LAST_RESULT="PASS  ${FILTERS[$SEL]} (wallet $WALLET) $(date -u +%H:%M:%SZ)"
            else
                LAST_RESULT="FAIL  ${FILTERS[$SEL]} (wallet $WALLET) $(date -u +%H:%M:%SZ) - see output/receipts"
            fi
            pause ;;
        d)
            clear
            bash "$RUNNER" --dry-run --wallet "$WALLET" "${FILTERS[$SEL]}" \
                && LAST_RESULT="DRY-RUN OK (wallet $WALLET) $(date -u +%H:%M:%SZ)" \
                || LAST_RESULT="DRY-RUN REFUSED $(date -u +%H:%M:%SZ)"
            pause ;;
        w) if [ "$WALLET" -eq 1 ]; then WALLET=2; else WALLET=1; fi ;;
        v)
            clear
            r="$(latest_receipt)"
            if [ -n "$r" ]; then echo "== $r =="; jq . "$r" 2>/dev/null || cat "$r"; else echo "no receipts yet"; fi
            pause ;;
        s)
            clear
            echo "RECOVERY SWEEP - reclaim stranded covenant UTXOs (signer + destination: wallet dev-$WALLET)"
            echo "Paste the RECOVERY lines the failed run printed."
            read -rp "redeem hex: " RECR
            read -rp "secret hex (empty if the covenant has no preimage): " RECS
            read -rp "branch selectors, comma true/false ('true' = select branch A / HTLC receiver / deadman-vesting-cancelable first branch / cosigner coop; 'false' = HTLC refund / cosigner solo (set sequence); 'true,false' = ladder mid rung; 'false,false' = escrow/select refund / ladder deepest rung; empty = hashlock/singlesig/CLTV/CSV): " RECSEL
            read -rp "input sequence (0 unless a CSV refund branch; then its min_sequence, e.g. 400): " RECSEQ
            if [ -n "$RECR" ]; then
                COVEX_RECOVER_REDEEM="$RECR" COVEX_RECOVER_SECRET="$RECS" COVEX_RECOVER_SELECTORS="$RECSEL" \
                COVEX_RECOVER_SEQUENCE="${RECSEQ:-0}" \
                    bash "$RUNNER" --wallet "$WALLET" mainnet_covenant_recover \
                    && LAST_RESULT="RECOVERY OK $(date -u +%H:%M:%SZ)" \
                    || LAST_RESULT="RECOVERY FAILED $(date -u +%H:%M:%SZ)"
            else
                echo "no redeem hex given - nothing to do"
            fi
            pause ;;
        n) clear; bash "$SCRIPT_DIR/node-health.sh" || true; pause ;;
        q) clear; exit 0 ;;
        [1-9])
            idx=$((key - 1))
            [ "$idx" -lt "${#NAMES[@]}" ] && SEL=$idx ;;
        0) [ "${#NAMES[@]}" -ge 10 ] && SEL=9 ;;
        [[:upper:]]) # A=11, B=12, ... - the menu outgrew ten entries; lowercase stays for commands
            idx=$(($(printf '%d' "'$key") - 65 + 10))
            [ "$idx" -ge 10 ] && [ "$idx" -lt "${#NAMES[@]}" ] && SEL=$idx ;;
        *) : ;;
    esac
done
