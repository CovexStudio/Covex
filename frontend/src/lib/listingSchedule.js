import { stateOf } from './platform/kindView.js';

// Presentation only. Each source revision has its own constructor, state
// layout and transition rules. Never infer a deadline from a title, an
// oracle observation date, a placement expiry or a similarly named contract.
const schedules = new Map([
  ['95417563d93413f88903bd0720282be4161e4d3735e89847513d301fde346225', {
    name:'PriceEvent', bytes:105, args:20, closeArg:2,
    phases:[null,'Awaiting result','Result proposed','Payout phase','Refund phase'],
  }],
  ['87a88bc237698e9c32f296bfe2f8a6d66f996096d517aac1873ff3a416cbc1ff', {
    name:'Raffle', bytes:144, args:21, closeArg:2,
    phases:[null,'Awaiting result','Result proposed','Awaiting reveal','Payout phase','Prize paid','Refund phase'],
  }],
  ['a6500455b4449aae1d841269efb084b685edba4fc247a6c8c2d5c79dea084ce7', {
    name:'SnakePot', bytes:69, args:11, closeArg:3,
    phases:[null,'Awaiting result',null,null,null,'Prize paid','Refund phase'],
  }],
  ['24aaf87debf14d24958a345858ee588fb6d7abb6c2646f5c8272b6d39c9b7b19', {
    name:'KDPool', bytes:81, args:10, closeConstant:631678465,
    phases:[null,null,null,'Payout phase','Refund phase'],
  }],
]);

const unknown = Object.freeze({ended:false,label:'Status unavailable'});
const active = Object.freeze({ended:false,label:''});

// Decode just once per fresh directory snapshot, before placement or search.
// A settlement phase is evidence about the event, never a personal claim.
export function eventSchedule(row) {
  const p = row?.project;
  const roots = p?.record?.roots;
  if (!Array.isArray(roots) || roots.length !== 1) return null;
  const root = roots[0];
  const compiled = p.compiled?.[root?.contract];
  const rule = schedules.get(compiled?.source_sha256);
  if (!rule || rule.name !== root?.contract) return null;
  const received = row.snapshot?.received;
  if (row.coinsUnread || row.snapshot?.problem || row.snapshot?.project !== p.id ||
      !Number.isSafeInteger(received) || received <= 0 || !Array.isArray(row.instances) ||
      !/^[0-9a-f]{64}$/.test(root.covenant_id)) return unknown;
  const live = row.instances.filter(i=>i?.unspent === true && i.covenant_id === root.covenant_id);
  const coin = live[0];
  if (live.length !== 1 || coin.project_id !== p.id || coin.contract !== rule.name ||
      compiled.state_len !== rule.bytes || typeof coin.state_hex !== 'string' ||
      coin.state_hex.length !== rule.bytes*2 || !/^[0-9a-f]+$/i.test(coin.state_hex) ||
      !Array.isArray(compiled.state_fields) ||
      compiled.state_fields.filter(f=>f?.name === 'phase').length !== 1 ||
      compiled.state_fields.find(f=>f?.name === 'phase').type?.kind !== 'int') return unknown;
  const phase = stateOf(p,coin)?.phase;
  if (phase !== '0') {
    const label = /^[1-6]$/.test(phase) && rule.phases[phase];
    return label ? {received,label} : unknown;
  }
  const contracts = p.record.contracts;
  if (!Array.isArray(contracts)) return unknown;
  const matches = contracts.filter(c=>c?.name === rule.name);
  const args = matches.length === 1 && matches[0].ctor_args;
  if (!Array.isArray(args) || args.length !== rule.args) return unknown;
  if (rule.closeConstant) return {received,close:rule.closeConstant};
  const arg = args[rule.closeArg];
  const close = arg?.value;
  if (arg?.kind !== 'int' || !Number.isSafeInteger(close) || close <= 0 ||
      close >= 500_000_000_000 || (arg.data !== undefined && arg.data !== close)) return unknown;
  return {received,close};
}

// The directory and tip refresh independently. A new snapshot can
// arrive between two consecutive status checks.
export function freshListing(received, now) {
  return Number.isSafeInteger(received) && received > 0 && Number.isSafeInteger(now) &&
    received - now <= 40_000 && now - received < 120_000;
}

export function lifecycle(schedule, tip, now) {
  if (!freshListing(schedule?.received, now)) return unknown;
  if (schedule.label) return {ended:true,label:schedule.label};
  if (!Number.isSafeInteger(tip) || tip <= 0) return unknown;
  // Reaching close_daa enables a close transaction. It doesn't execute one.
  return tip >= schedule.close ? {ended:true,label:'Awaiting closure'} : active;
}
