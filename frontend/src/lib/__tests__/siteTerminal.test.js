import { describe, expect, it } from 'vitest';
import {
  acceptedCommands,
  buildSiteTerminalContext,
  commandIdForTool,
  covenantBriefing,
  motdLines,
  normalizeCommand,
  offeredActCommands,
  runSiteCommand,
  spendReceiptModel,
  suggestCommands,
} from '../siteTerminal.js';
import { opcodeKit } from '../studioOpcodeKit.js';
import { redeemBinaryOracleSelect } from '../composer/redeem.js';

const KEY = '11'.repeat(32);
const HASH = '22'.repeat(32);
const singlesig = `20${KEY}ac`;
const hashlock = `aa20${HASH}8820${KEY}ac`;

function ctx(cov, extra = {}) {
  return buildSiteTerminalContext({ covenant: cov, ...extra });
}

describe('normalizeCommand', () => {
  it('collapses punctuation and case', () => {
    expect(normalizeCommand('  Open-YES  ')).toBe('open yes');
    expect(normalizeCommand('sign_and_spend')).toBe('sign and spend');
  });
});

describe('singlesig commands', () => {
  const c = ctx({
    name: 'Vault',
    redeem_kind: 'singlesig',
    redeem_script_hex: singlesig,
    address: 'kaspa:qqtestaddressforterminal000000000000000000000000000000000',
    tx_id: 'ab'.repeat(32),
    current_balance_kas: 12.5,
    network: 'mainnet',
  }, { lockedKas: 12.5, lockedVerified: true });

  it('help lists spend and omits join', () => {
    const result = runSiteCommand('help', c);
    expect(result.type).toBe('help');
    const usages = result.act.map((row) => row.usage);
    expect(usages).toContain('spend');
    expect(usages.join(' ')).not.toMatch(/\bjoin\b/);
    expect(result.read.some((row) => row.id === 'status')).toBe(true);
  });

  it('motd is identity plus type help, with no stray zero', () => {
    const lines = motdLines(c);
    expect(lines[0]).toMatch(/Vault/);
    expect(lines[0]).toMatch(/12\.5/);
    expect(lines.some((row) => String(row).trim() === '0')).toBe(false);
    expect(lines[lines.length - 1]).toMatch(/type (help|dump|flags)/);
  });

  it('idle suggest is empty until the visitor types', () => {
    expect(suggestCommands('', c)).toEqual([]);
    expect(suggestCommands('st', c).some((row) => row.usage === 'status')).toBe(true);
  });

  it('briefing names the lock, the release, and the spend command', () => {
    const brief = covenantBriefing(c);
    expect(brief.kindTitle).toMatch(/single-key/i);
    expect(brief.release.length).toBeGreaterThan(12);
    expect(brief.balance).toContain('12.5');
    expect(brief.network).toBe('Kaspa');
    expect(brief.actHint).toContain('spend');
    expect(brief.opcodes).toContain('OpCheckSig');
    expect(brief.fee[0].value).toMatch(/does not bake a protocol fee/);
    expect(brief.parts.some((row) => row.label === 'Owner key')).toBe(true);
  });

  it('fee and parts commands reprint the lock pieces', () => {
    const fee = runSiteCommand('fee', c);
    expect(fee.lines.some((row) => /network fee/i.test(row.value) || /network fee/i.test(row.label))).toBe(true);
    const parts = runSiteCommand('parts', c);
    expect(parts.lines.some((row) => row.label === 'Owner key')).toBe(true);
    expect(parts.lines.some((row) => row.label === 'spend')).toBe(true);
  });

  it('status names the verified balance without a network label', () => {
    const result = runSiteCommand('status', c);
    const map = Object.fromEntries(result.lines.map((row) => [row.label, row.value]));
    expect(map.Network).toBeUndefined();
    expect(map.Balance).toContain('12.5');
    expect(map.State).toBe('open');
  });

  it('spend opens a receipt and does not broadcast', () => {
    const result = runSiteCommand('sign', c);
    expect(result.type).toBe('receipt');
    expect(result.receipt.actionLabel).toBe('Review in your wallet');
    expect(result.receipt.opcodes).toContain('OpCheckSig');
    expect(result.receipt.closed).toBe('');
    expect(result.receipt.network).toBe('Kaspa');
  });

  it('join is refused', () => {
    const result = runSiteCommand('join', c);
    expect(result.type).toBe('refuse');
    expect(result.text).toMatch(/Join stays closed/);
  });

  it('draw stays closed on ordinary pages and inspects on Raffle King', () => {
    const closed = runSiteCommand('draw', c);
    expect(closed.type).toBe('refuse');
    expect(closed.text).toMatch(/stay closed/);
    const king = ctx({ name: 'Raffle King', network: 'mainnet' });
    const inspect = runSiteCommand('draw', king);
    expect(inspect.type).toBe('refuse');
    expect(inspect.text).toMatch(/buttons on this page/);
  });

  it('buy is an act on a live raffle lock', () => {
    const raffle = ctx({
      name: 'Lucky Kaspian',
      redeem_kind: 'raffle_lucky',
      redeem_script_hex: '4d880c' + '00'.repeat(100),
      current_balance_kas: 4,
      network: 'mainnet',
    }, { lockedKas: 4, lockedVerified: true, raffle: { filled: 2, tickets: 50, ticketKas: 1, lockedKas: 4 } });
    const buy = runSiteCommand('buy', raffle);
    expect(buy.type).toBe('receipt');
    expect(buy.receipt.pageAction).toBe('raffle_buy');
    expect(runSiteCommand('ticket', raffle).type).toBe('receipt');
    const brief = covenantBriefing(raffle);
    expect(brief.kindTitle).toMatch(/fifty-seat/i);
    expect(brief.summary).not.toMatch(/has not been disclosed/);
    expect(brief.seatsLabel).toBe('2/50');
  });

  it('prefers the live hop redeem over an origin seed that does not parse', () => {
    const luckyHex = `4d880c${'00'.repeat(3208)}b0aac3ac`;
    const c = ctx({
      name: 'Lucky Kaspian',
      redeem_kind: 'silverscript',
      covenant_type: 'p2sh-silverscript',
      redeem_script_hex: `aa20${'11'.repeat(32)}87`,
      address: 'kaspa:poriginlock00000000000000000000000000000000000000',
      current_balance_kas: 0,
      network: 'mainnet',
    }, {
      emptyCoin: true,
      followAddress: 'kaspa:plivelock000000000000000000000000000000000000000',
      raffle: {
        filled: 2,
        tickets: 50,
        ticketKas: 1,
        lockedKas: 4,
        hop: 1,
        redeemHex: luckyHex,
        address: 'kaspa:plivelock000000000000000000000000000000000000000',
        yours: [2],
      },
    });
    const brief = covenantBriefing(c);
    expect(brief.kindTitle).toMatch(/fifty-seat/i);
    expect(brief.summary).not.toMatch(/has not been disclosed/);
    expect(brief.state).toBe('open');
    expect(brief.seatsLabel).toBe('2/50');
    expect(brief.followAddress).toMatch(/plivelock/);
    expect(runSiteCommand('buy', c).type).toBe('receipt');
    expect(brief.parts.find((row) => row.label === 'Redeem hex')?.value).toMatch(/\.\.\. \(\d+ B\)/);
    expect(runSiteCommand('script', c).copy).toMatch(/^4d880c/);
    expect(runSiteCommand('seats', c).lines.some((row) => row.label === 'Your seats' && row.value === '2')).toBe(true);
    expect(runSiteCommand('live', c).lines.some((row) => /plivelock/.test(row.value))).toBe(true);
    expect(runSiteCommand('boot', c).lines.some((row) => row.label === 'Hop' && row.value === '1')).toBe(true);
  });

  it('unknown text is refused with help', () => {
    const result = runSiteCommand('explode', c);
    expect(result.type).toBe('unknown');
    expect(result.text).toMatch(/help/);
  });

  it('dump reprints the automatic audit first', () => {
    const dump = runSiteCommand('dump', c);
    expect(dump.type).toBe('lines');
    expect(dump.lines[0].label).toMatch(/Audit|WARN|BLOCK|NOTE/);
    expect(dump.lines.some((row) => row.label === 'Balance' || /12\.5/.test(row.value))).toBe(true);
    const flags = runSiteCommand('flags', c);
    expect(flags.type).toBe('lines');
    expect(flags.lines.length).toBeGreaterThan(0);
  });

  it('flags a spent lock whose copy still says open', () => {
    const spent = ctx({
      name: 'Active vault',
      description: 'This lock is open. Join now.',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      spent_tx_id: 'cc'.repeat(32),
      current_balance_kas: 0,
      network: 'mainnet',
    });
    const flags = runSiteCommand('flags', spent);
    expect(flags.lines.some((row) => row.label === 'WARN' && /spent/i.test(row.value))).toBe(true);
    expect(runSiteCommand('dump', spent).lines[0].label).toBe('WARN');
    expect(motdLines(spent).some((row) => /automatic warning/i.test(row))).toBe(true);
  });
});

describe('conditional outcome commands', () => {
  const hex = Array.from(redeemBinaryOracleSelect({
    hA: HASH,
    winnerA: KEY,
    hB: HASH,
    winnerB: KEY,
    minSequence: 120,
    refund: KEY,
  }), (b) => b.toString(16).padStart(2, '0')).join('');
  const c = ctx({
    redeem_kind: 'binary_oracle_select:120',
    redeem_script_hex: hex,
    current_balance_kas: 2,
    network: 'mainnet',
  }, { lockedKas: 2, lockedVerified: true });

  it('offers open yes, open no, and refund', () => {
    const usages = offeredActCommands(c).map((row) => row.usage);
    expect(usages).toEqual(expect.arrayContaining(['open yes', 'open no', 'refund']));
    expect(runSiteCommand('open yes', c).type).toBe('receipt');
    expect(runSiteCommand('yes', c).receipt.action).toBe('outcome_a');
    expect(runSiteCommand('refund', c).receipt.action).toBe('refund');
    const brief = covenantBriefing(c);
    expect(brief.parts.some((row) => row.label === 'YES hash')).toBe(true);
    expect(brief.parts.some((row) => row.label === 'Relative age')).toBe(true);
    expect(brief.actHint).toMatch(/open yes/);
  });
});

describe('closed and indexed pages', () => {
  it('keep refresh is refused', () => {
    const c = ctx({ redeem_kind: 'keep', redeem_script_hex: singlesig });
    const refresh = runSiteCommand('refresh', c);
    expect(refresh.type === 'refuse' || refresh.type === 'unknown').toBe(true);
    if (refresh.type === 'refuse') expect(refresh.text).toMatch(/closed/);
  });

  it('indexed-only spend is refused', () => {
    const c = ctx({ name: 'Imported' }, { indexedOnly: true });
    const result = runSiteCommand('spend', c);
    expect(result.type === 'refuse' || result.type === 'unknown').toBe(true);
  });

  it('zk is refused', () => {
    const c = ctx({ redeem_kind: 'singlesig', redeem_script_hex: singlesig });
    expect(runSiteCommand('zk', c).type).toBe('refuse');
  });

  it('new lock is refused', () => {
    const c = ctx({ redeem_kind: 'singlesig', redeem_script_hex: singlesig });
    expect(runSiteCommand('deploy', c).text).toMatch(/New lock stays closed/);
  });
});

describe('hashlock receipt', () => {
  it('asks for the secret on reveal', () => {
    const kit = opcodeKit({ redeem_script_hex: hashlock, redeem_kind: 'hashlock' });
    const c = ctx({
      redeem_kind: 'hashlock',
      redeem_script_hex: hashlock,
      current_balance_kas: 1,
    }, { kit, lockedKas: 1, lockedVerified: true });
    const result = runSiteCommand('reveal', c);
    expect(result.type).toBe('receipt');
    expect(result.receipt.needsSecret).toBe(true);
    expect(commandIdForTool(result.tool)).toBe('reveal');
    const model = spendReceiptModel(c, result.tool);
    expect(model.opcodes).toContain('OpBlake2b');
    const brief = covenantBriefing(c);
    expect(brief.parts.some((row) => row.label === 'Secret hash')).toBe(true);
    expect(brief.parts.some((row) => row.label === 'Owner key')).toBe(true);
  });
});

describe('publisher disclosure', () => {
  it('lists short visitor labels instead of dumping unanswered questions', () => {
    const c = ctx({
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
    });
    const brief = covenantBriefing(c);
    expect(brief.unanswered).toContain('Purpose');
    expect(brief.unanswered.join(' ')).not.toMatch(/Unanswered:/);
    const result = runSiteCommand('disclosure', c);
    const map = Object.fromEntries(result.lines.map((row) => [row.label, row.value]));
    expect(map['Not written']).toMatch(/Purpose/);
    expect(map.Where).toMatch(/Studio, Disclosure/);
  });
});

describe('preview mode', () => {
  it('receipts say the preview does not sign', () => {
    const c = ctx({
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
    }, { mode: 'preview', lockedKas: 1, lockedVerified: true });
    const result = runSiteCommand('spend', c);
    expect(result.receipt.closed).toMatch(/preview does not sign/);
  });
});

describe('accepted command list is closed', () => {
  it('never advertises join, raffle, or zk', () => {
    const c = ctx({ redeem_kind: 'singlesig', redeem_script_hex: singlesig });
    const blob = acceptedCommands(c).map((row) => row.id).join(' ');
    expect(blob).not.toMatch(/join|raffle|zk/);
  });
});


describe('listed event fees', () => {
  it('shows a zero fee and the 3 cent line from the page block', () => {
    const listed = ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'price_line', feeBps: '0', keepBps: '2500', thresholdE8: '3000000' } }],
        },
      },
    });
    const brief = covenantBriefing(listed);
    const fee = brief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(fee).toMatch(/Published fee: 0%/);
    expect(fee).toMatch(/Owner claim/);
    expect(fee).toMatch(/\$0\.03/);
    expect(fee).toMatch(/Safety net/);
    expect(fee).toMatch(/redeem actually checks/);
    expect(brief.parts.some((row) => row.label === 'Price line' && row.value.includes('$0.03'))).toBe(true);
  });

  it('shows 2 percent for chess and does not invent a fee when none is written', () => {
    const chess = ctx({
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: { content: [{ type: 'MatchList', props: { shape: 'chess', feeBps: '200' } }] },
      },
    });
    const text = covenantBriefing(chess).fee.map((row) => row.value).join('\n');
    expect(text).toMatch(/2%/);
    expect(text).toMatch(/Another coin of the same script/);
    const plain = covenantBriefing(ctx({ redeem_kind: 'singlesig', redeem_script_hex: singlesig }));
    expect(plain.fee[0].value).toMatch(/does not bake a protocol fee/);
  });

  it('shows a supplied price line coin and does not copy the coin id', () => {
    const coinId = 'ee'.repeat(32);
    const listed = ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'price_line', feeBps: '200', keepBps: '2500', thresholdE8: '3000000' } }],
          metadata: {
            live: {
              daa: 1000000,
              state: {
                phase: 0,
                totalH: 0,
                totalB: 0,
                coinSompi: 200000000,
                closeDaa: 1000000,
              },
              stateOutpoint: { txid: coinId, index: 1, valueSompi: 200000000 },
            },
          },
        },
      },
    });
    const brief = covenantBriefing(listed);
    const fee = brief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const parts = brief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(fee).toMatch(/Clock coins: Input 0 is the state coin of 2 KAS\. It is the one input of this covenant\. A plain input beside it is allowed\. The next coin stays from 1\.95 KAS to 2 KAS\. This page does not send KAS\./);
    expect(fee).toMatch(/Owner claim/);
    expect(fee).toMatch(/99\.9% while the event is open/);
    expect(fee).not.toMatch(/A deposit needs wallet coins/);
    expect(fee).not.toContain(coinId);
    expect(parts).toMatch(/Clock coins:/);
    expect(parts).not.toContain(coinId);
    expect(`${fee}\n${parts}`).not.toMatch(/\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|stake|gate)\b|[\u2013\u2014]/i);
  });

  it('lists supplied waiting and live coins and does not copy the full coin id', () => {
    const waitingId = 'ab'.repeat(32);
    const liveId = 'cd'.repeat(32);
    const dropped = '12'.repeat(32);
    const ended = '34'.repeat(32);
    const foreign = '56'.repeat(32);
    const page = (shape, matches) => ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{
            type: 'MatchList',
            props: {
              shape,
              feeBps: '200',
              keepBps: '2500',
              thresholdE8: '3000000',
              templateHash: 'aa'.repeat(32),
            },
          }],
          metadata: {
            live: {
              matches,
            },
          },
        },
      },
    });
    const brief = covenantBriefing(page('price_line', [
      { covenantId: waitingId, templateHash: 'aa'.repeat(32), status: 'waiting', deposit: 200000000 },
      { covenantId: waitingId, templateHash: 'aa'.repeat(32), status: 'live', deposit: 200000000 },
      { covenantId: liveId, templateHash: 'aa'.repeat(32), status: 'active', deposit: 100000000 },
      { covenantId: dropped, templateHash: 'aa'.repeat(32), status: 'open', deposit: 100000000 },
      { covenantId: ended, templateHash: 'aa'.repeat(32), status: 'ended', deposit: 100000000 },
      { covenantId: foreign, templateHash: 'ff'.repeat(32), status: 'waiting', deposit: 100000000 },
    ]));
    const fee = brief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const parts = brief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(fee).toContain('Waiting: abababab...abab, 2 KAS');
    expect(fee).toContain('Live: cdcdcdcd...cdcd, 1 KAS');
    expect(fee).toContain('Coins: Each row is one coin of this script. This page does not send KAS.');
    expect(parts).toContain('Waiting: abababab...abab, 2 KAS');
    expect(parts).toContain('Live: cdcdcdcd...cdcd, 1 KAS');
    expect(fee.match(/abababab\.\.\.abab/g)).toHaveLength(1);
    for (const id of [waitingId, liveId, dropped, ended, foreign]) {
      expect(fee).not.toContain(id);
      expect(parts).not.toContain(id);
    }
    expect(fee).not.toContain('12121212');
    expect(fee).not.toContain('34343434');
    expect(fee).not.toContain('56565656');
    expect(`${fee}\n${parts}`).not.toMatch(/\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|stake|gate)\b|[\u2013\u2014]/i);
    const emptyFee = covenantBriefing(page('price_guess', [])).fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(emptyFee).toContain('Waiting: None indexed on this page yet.');
    expect(emptyFee).toContain('Live: None indexed on this page yet.');
    expect(emptyFee).toContain('Each row is one coin of this script.');
    const absentFee = covenantBriefing(ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'price_line', feeBps: '200', keepBps: '2500', thresholdE8: '3000000' } }],
          metadata: {
            live: {
              daa: 1000000,
              state: { phase: 0, totalH: 0, totalB: 0, coinSompi: 200000000, closeDaa: 1000000 },
            },
          },
        },
      },
    })).fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(absentFee).not.toContain('None indexed');
    expect(absentFee).not.toContain('Each row is one coin of this script');
    expect(absentFee).toContain('Entries stop at block score 1000000.');
    const chessFee = covenantBriefing(ctx({
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'chess', feeBps: '200' } }],
          metadata: { live: { matches: [{ covenantId: waitingId, status: 'waiting', deposit: 100000000 }] } },
        },
      },
    })).fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(chessFee).toContain('Waiting: abababab...abab, 1 KAS');
    expect(chessFee).toContain('Coins: Each row is one coin. A join must match the amount on that coin.');
    expect(chessFee).not.toContain(waitingId);
  });

  it('reads one supplied coin and does not copy the coin id', () => {
    const pageId = 'ab'.repeat(32);
    const otherId = 'cd'.repeat(32);
    const listed = ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'price_line', feeBps: '200', keepBps: '2500', thresholdE8: '3000000' } }],
          metadata: {
            live: {
              covenantId: pageId,
              state: {
                covenantId: otherId,
                phase: 3,
                totalH: 100,
                totalB: 0,
                nH: 1,
                nB: 0,
                coinSompi: 100000000,
              },
              receipts: [
                { side: 0, amount: 100, owner: KEY, coinSompi: 50000000, covenantId: pageId },
                { side: 1, amount: 100, owner: KEY, coinSompi: 50000000 },
                { side: 0, amount: 100, owner: KEY, coinSompi: 50000000, covenantId: otherId },
              ],
            },
          },
        },
      },
    });
    const brief = covenantBriefing(listed);
    const fee = brief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const parts = brief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(fee).toContain('Coin read: This read is for one coin.');
    expect(fee).toContain('The supplied state is a different coin.');
    expect(fee).toContain('Listed receipts hold 2 KAS on 2 coins.');
    expect(fee).toContain('1 coin was left off.');
    expect(fee).not.toContain('This coin is final.');
    expect(fee).not.toContain(pageId);
    expect(fee).not.toContain(otherId);
    expect(parts).not.toContain(otherId);
    expect(`${fee}\n${parts}`).not.toMatch(/\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|stake|gate)\b|[\u2013\u2014]/i);
  });

  it('does not pay from a receipt for a different coin and does not copy the coin id', () => {
    const pageId = 'ab'.repeat(32);
    const otherId = 'cd'.repeat(32);
    const listed = ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'price_line', feeBps: '200', keepBps: '2500', thresholdE8: '3000000' } }],
          metadata: {
            live: {
              covenantId: pageId,
              state: {
                phase: 3,
                propSide: 0,
                totalH: 60000,
                totalB: 40000,
                keepBps: 2500,
                feeBps: 200,
                coinSompi: 100000000000,
                nH: 1,
                nB: 0,
                claimed: 0,
              },
              receipt: { side: 0, amount: 6000, coinSompi: 50000000, covenantId: otherId },
            },
          },
        },
      },
    });
    const brief = covenantBriefing(listed);
    const fee = brief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const parts = brief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(fee).toContain('The supplied receipt is a different coin.');
    expect(fee).not.toContain('910.8 KAS');
    expect(fee).not.toContain(pageId);
    expect(fee).not.toContain(otherId);
    expect(parts).not.toContain('910.8 KAS');
    expect(parts).not.toContain(pageId);
    expect(parts).not.toContain(otherId);
  });

  it('does not clock from a state coin for a different coin and does not copy the coin id', () => {
    const pageId = 'ab'.repeat(32);
    const otherId = 'cd'.repeat(32);
    const txid = 'aa'.repeat(32);
    const state = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      coinSompi: 200000000,
      closeDaa: 1000000,
    };
    const listed = (outpoint) => ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props: { shape: 'price_line', feeBps: '200', keepBps: '2500', thresholdE8: '3000000' } }],
          metadata: {
            live: {
              covenantId: pageId,
              daa: 1000000,
              state,
              stateOutpoint: outpoint,
            },
          },
        },
      },
    });
    const foreignBrief = covenantBriefing(listed({ txid, index: 1, valueSompi: 200000000, covenantId: otherId }));
    const foreignFee = foreignBrief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const foreignParts = foreignBrief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(foreignFee).toContain('The supplied state coin is a different coin.');
    expect(foreignFee).not.toContain('Clock coins:');
    expect(foreignFee).not.toContain(pageId);
    expect(foreignFee).not.toContain(otherId);
    expect(foreignFee).not.toContain(txid);
    expect(foreignParts).not.toContain('Clock coins:');
    expect(foreignParts).not.toContain(pageId);
    expect(foreignParts).not.toContain(txid);
    const sameBrief = covenantBriefing(listed({ txid, index: 1, valueSompi: 200000000, covenantId: pageId }));
    const sameFee = sameBrief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const sameParts = sameBrief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(sameFee).toContain('Clock coins: Input 0 is the state coin of 2 KAS.');
    expect(sameFee).toContain('The state coin is for this coin.');
    expect(sameFee).not.toContain(pageId);
    expect(sameFee).not.toContain(txid);
    expect(sameParts).toContain('Clock coins:');
    expect(sameParts).not.toContain(pageId);
    expect(sameParts).not.toContain(txid);
  });

  it('leaves a supplied coin line in place when the page field is blank', () => {
    const pageId = 'ab'.repeat(32);
    const line = (props, state) => ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props }],
          metadata: { live: { covenantId: pageId, state } },
        },
      },
    });
    const coin = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 100000000,
      keepBps: 0,
      thresholdE8: 4000000,
      feeBps: 200,
    };
    const blankBrief = covenantBriefing(line({ shape: 'price_line', feeBps: '200' }, coin));
    const blankFee = blankBrief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const blankParts = blankBrief.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(blankFee).toContain('Price line: KAS at $0.04 or higher, or KAS below $0.04.');
    expect(blankFee).toContain('Safety net: The side that is wrong keeps 0% of its amount.');
    expect(blankFee).not.toContain('$0.03');
    expect(blankFee).not.toContain(pageId);
    expect(blankParts).toContain('$0.04');
    expect(blankParts).toContain('keeps 0%');
    expect(blankParts).not.toContain(pageId);

    const noFeeBrief = covenantBriefing(line({ shape: 'price_line' }, coin));
    const noFee = noFeeBrief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(noFee).not.toContain('is written on this page');
    expect(noFee).toContain('$0.04');
    expect(noFee).toContain('keeps 0%');
    expect(noFee).not.toContain(pageId);

    const writtenBrief = covenantBriefing(line(
      { shape: 'price_line', feeBps: '0', keepBps: '2500', thresholdE8: '3000000' },
      coin,
    ));
    const writtenFee = writtenBrief.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(writtenFee).toContain('KAS at $0.03 or higher, or KAS below $0.03.');
    expect(writtenFee).toContain('The side that is wrong keeps 25% of its amount.');
    expect(writtenFee).toContain('0% is written on this page.');
    expect(writtenFee).not.toContain('$0.04');
    expect(writtenFee).not.toContain(pageId);

    const guessState = { attestDaa: 1864000, phase: 0, pool: 400, feeBps: 200, coinSompi: 400000000 };
    const guessFee = covenantBriefing(line({ shape: 'price_guess', feeBps: '200' }, guessState))
      .fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(guessFee).toContain('block score 1000000');
    expect(guessFee).toContain('attestation 1864000');
    expect(guessFee).not.toContain(pageId);

    const guessWrittenFee = covenantBriefing(line(
      { shape: 'price_guess', feeBps: '200', attestDaa: '2864000' },
      guessState,
    )).fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(guessWrittenFee).toContain('block score 2000000');
    expect(guessWrittenFee).toContain('attestation 2864000');
    expect(guessWrittenFee).not.toContain('1864000');
    expect(guessWrittenFee).not.toContain(pageId);
  });

  it('shows a percent fee on the parts list', () => {
    const pageId = 'ab'.repeat(32);
    const coin = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 100000000,
      keepBps: 0,
      thresholdE8: 4000000,
      feeBps: 200,
    };
    const listed = (props, state) => ctx({
      name: 'Line',
      redeem_kind: 'singlesig',
      redeem_script_hex: singlesig,
      custom_ui_config: {
        puck_data: {
          content: [{ type: 'MatchList', props }],
          metadata: state ? { live: { covenantId: pageId, state } } : undefined,
        },
      },
    });
    const zero = covenantBriefing(listed({
      shape: 'price_line',
      fee_percent: 0,
      keepBps: '2500',
      thresholdE8: '3000000',
    }));
    const zeroFee = zero.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const zeroParts = zero.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(zeroFee).toContain('Published fee: 0%');
    expect(zeroFee).not.toContain('Creator fee:');
    expect(zeroParts).toContain('Creator fee: 0% is written on this page.');
    expect(zeroParts).toContain('$0.03');
    expect(zeroFee.match(/0% is written on this page/g)).toHaveLength(1);

    const two = covenantBriefing(listed({ shape: 'price_line', fee_percent: '2' }));
    const twoFee = two.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const twoParts = two.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(twoFee).toContain('Published fee: 2%');
    expect(twoParts).toContain('Creator fee: 2% is written on this page.');

    const spaces = covenantBriefing(listed({ shape: 'price_line', fee_percent: '  ' }));
    const spacesText = [
      ...spaces.fee.map((row) => `${row.label}: ${row.value}`),
      ...spaces.parts.map((row) => `${row.label}: ${row.value}`),
    ].join('\n');
    expect(spacesText).not.toContain('is written on this page');
    expect(spacesText).not.toContain('Published fee: 0%');

    const bps = covenantBriefing(listed({ shape: 'price_line', feeBps: '200', fee_percent: 0 }));
    const bpsFee = bps.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const bpsParts = bps.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(bpsFee).toContain('Published fee: 2%');
    expect(bpsParts).toContain('Creator fee: 2% is written on this page.');
    expect(bpsParts).not.toContain('0% is written on this page.');

    const writtenZero = covenantBriefing(listed({ shape: 'price_line', fee_percent: 0 }, coin));
    const writtenZeroFee = writtenZero.fee.map((row) => `${row.label}: ${row.value}`).join('\n');
    const writtenZeroParts = writtenZero.parts.map((row) => `${row.label}: ${row.value}`).join('\n');
    expect(writtenZeroFee).toContain('Published fee: 0%');
    expect(writtenZeroFee).toContain('$0.04');
    expect(writtenZeroFee).toContain('keeps 0%');
    expect(writtenZeroParts).toContain('Creator fee: 0% is written on this page.');
    expect(writtenZeroFee).not.toContain('2% is written on this page.');
    expect(writtenZeroParts).not.toContain(pageId);
  });
});

it('keeps unavailable and limited activity distinct from a genuinely empty terminal history',()=>{
  const read=(activityNotice,actions=[])=>runSiteCommand('activity',buildSiteTerminalContext({covenant:{},activityNotice,actions})).lines;
  expect(read('Activity unavailable.')[0].value).toBe('Activity unavailable.');
  expect(read('')[0].value).toMatch(/No indexed activity/);
  const result=read('History limited.',[{action:'deployed'}]);
  expect(result[0].value).toBe('History limited.');
  expect(result[1].value).toContain('deployed');
});
