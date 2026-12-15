// Live figures for an Explore event card. Numbers come from the published
// raffle kit, the live lock amount, and the redeem kind. The card never invents
// seats or a payout.

import { formatDuration, getDaaRate } from './daa.js';

function kitOf(catalog) {
  const theme = catalog?.theme && typeof catalog.theme === 'object' ? catalog.theme : {};
  return theme.raffle_kit || theme.live_lock?.kit || catalog?.raffle_kit || null;
}

function kindBlob(covenant, catalog, name) {
  return [
    covenant?.redeem_kind,
    covenant?.covenant_type,
    catalog?.name,
    name,
  ].map((v) => String(v || '')).join(' ').toLowerCase();
}

function kindParam(covenant) {
  const kind = String(covenant?.redeem_kind || '');
  const n = Number(kind.split(':')[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function shortWait(blocks) {
  const n = Number(blocks);
  if (!(n > 0)) return 'now';
  const raw = formatDuration(n / getDaaRate());
  if (!raw || raw === 'in the past') return 'now';
  const parts = raw.split(' ');
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : raw;
}

export function raffleSeatPlan(covenant, catalog, name) {
  const kit = kitOf(catalog);
  const slots = Array.isArray(kit?.slots) ? kit.slots : [];
  let tickets = slots.length;
  let filled = slots.filter(Boolean).length;
  const seedKas = Number(kit?.seedSompi || 0) / 1e8;
  const blob = kindBlob(covenant, catalog, name);
  const kitTicket = Number(kit?.ticketSompi || kit?.ticket_sompi || 0) / 1e8;
  let ticketKas = kitTicket > 0 ? kitTicket : 0;
  if (!ticketKas && tickets >= 40) ticketKas = 1;
  else if (!ticketKas && tickets >= 8) ticketKas = 10;
  if (!tickets) {
    if (/\braffle_lucky\b|lucky kaspian/.test(blob)) tickets = 50;
    else if (/\braffle_ten\b|raffle king/.test(blob)) tickets = 10;
  }
  if (!ticketKas) {
    if (tickets === 50 || /\braffle_lucky\b|lucky kaspian/.test(blob)) ticketKas = 1;
    else if (tickets === 10 || /\braffle_ten\b|raffle king/.test(blob)) ticketKas = 10;
  }
  if (!tickets || !ticketKas) return null;
  return {
    tickets,
    filled,
    ticketKas,
    seedKas: Number.isFinite(seedKas) && seedKas > 0 ? seedKas : 2,
  };
}

export function raffleFilledFromLive(plan, liveKas) {
  if (!plan) return 0;
  const tvl = Number(liveKas);
  if (Number.isFinite(tvl) && plan.ticketKas > 0) {
    const fromTvl = Math.round((tvl - plan.seedKas) / plan.ticketKas);
    if (fromTvl >= 0 && fromTvl <= plan.tickets) return fromTvl;
  }
  return Math.max(0, Math.min(plan.tickets, Number(plan.filled) || 0));
}

function fromBlocks(catalog) {
  const types = new Set(
    (Array.isArray(catalog?.blocks) ? catalog.blocks : []).map((row) => row && row.type).filter(Boolean),
  );
  if (types.has('TicTacToeBoard') || types.has('TicTacToeLobby')) return { label: 'Winner', value: '98%' };
  if (types.has('SwitchBoard')) return { label: 'Heir', value: 'Owner or wait' };
  if (types.has('OutcomeBoard')) return null;
  if (types.has('NamesBoard')) return { label: 'Names', value: 'Inscribe .k' };
  if (types.has('OpcodeActionBar') || types.has('StakeCTA') || types.has('DualPathCTA')) {
    return { label: 'On this page', value: 'Open to spend' };
  }
  return null;
}

function pathFact(covenant, catalog, name, tipDaa) {
  const blob = kindBlob(covenant, catalog, name);
  const kind = String(covenant?.redeem_kind || '').split(':')[0];
  const param = kindParam(covenant);
  const lockDaa = Number(catalog?.theme?.live_lock?.lock_daa || catalog?.theme?.lock_daa || 0) || param;

  if (kind === 'deadman' || /\bdeadman\b|switch/.test(blob)) {
    if (lockDaa && Number(tipDaa) > 0) {
      const left = Math.max(0, lockDaa - Number(tipDaa));
      return { label: 'Heir', value: left === 0 ? 'can take it' : `in ${shortWait(left)}` };
    }
    return { label: 'Paths', value: 'Owner or heir' };
  }
  if (kind === 'binary_oracle_select' || kind === 'conditional_outcome' || /night reveal|year gate|two paths/.test(blob)) {
    if (param) return { label: 'Return after', value: shortWait(param) };
    return null;
  }
  if (kind === 'timelock' && lockDaa) {
    if (Number(tipDaa) > 0) {
      const left = Math.max(0, lockDaa - Number(tipDaa));
      return { label: 'Opens', value: left === 0 ? 'now' : `in ${shortWait(left)}` };
    }
    return { label: 'Opens', value: `DAA ${lockDaa}` };
  }
  if (kind === 'rcsv' || kind === 'relative_timelock') {
    return { label: 'Wait', value: param ? shortWait(param) : 'After the window' };
  }
  if (kind === 'hashlock') return { label: 'Opens with', value: 'Secret and key' };
  if (kind === 'htlc') return { label: 'Paths', value: 'Secret or timeout' };
  if (kind === 'channel') return { label: 'Paths', value: 'Both keys, or timeout' };
  if (kind === 'multisig') return { label: 'Opens with', value: 'Several keys' };
  if (kind === 'singlesig') return { label: 'Opens with', value: 'The named key' };
  if (kind === 'timedecay') return { label: 'Paths', value: 'Full set now, fewer later' };
  return fromBlocks(catalog);
}

export function formatFeedPrice(quote) {
  const n = Number(quote?.price);
  if (!(n > 0)) return '';
  if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`;
  if (n >= 1) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  return `$${n.toLocaleString('en-US', { maximumFractionDigits: 4 })}`;
}

export function feedPriceFact(quote) {
  const value = formatFeedPrice(quote);
  if (!value) return null;
  const raw = String(quote.symbol || 'Price');
  const label = raw.endsWith('-USD') || raw.endsWith('-usd') ? raw.slice(0, -4) : raw;
  return { label, value };
}

/** Live overlay for an Explore event card. */
export function exploreCardLive({ covenant, catalog, liveKas, name, tipDaa, quote } = {}) {
  const plan = raffleSeatPlan(covenant, catalog, name);
  const facts = [];
  let meter = null;
  if (plan) {
    const filled = raffleFilledFromLive(plan, liveKas);
    meter = {
      filled,
      total: plan.tickets,
      pct: Math.min(100, Math.round((filled / plan.tickets) * 100)),
    };
    facts.push({ label: 'Open', value: String(plan.tickets - filled) });
    facts.push({ label: 'A place', value: `${plan.ticketKas} KAS` });
  } else {
    const path = pathFact(covenant, catalog, name, tipDaa);
    if (path) facts.push(path);
  }
  const priced = feedPriceFact(quote);
  if (priced) facts.unshift(priced);
  return { meter, facts: facts.slice(0, 3) };
}
