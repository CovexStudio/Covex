// resolutionStep.js (owner t296u). One plain sentence for a spend of a covenant that carries Build's
// result settings, read from the plan itself (the entry it calls, its signed values, the coin's
// state). The Covex page shows it before Covex Wallet opens and Covex Wallet shows it again, so a
// post, a challenge with a bond, a backup decision or a refund is never a mystery to sign.
import { readResolution } from './resolutionRule.js';
import { signedForm } from './resolutionWords.js';
import { contractOf, readCall, stateOfRedeem } from './platform/covenantKit.js';

function hexText(h) {
  try {
    const b = String(h || '').match(/../g) || [];
    const t = String.fromCharCode(...b.map((x) => parseInt(x, 16)));
    return /^[0-9.]{1,24}$/.test(t) ? t : '';
  } catch { return ''; }
}
function kas(sompi) {
  const v = BigInt(sompi);
  const f = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `${v / 100000000n}${f ? `.${f}` : ''} KAS`;
}
const short = (k) => (k && k.length > 16 ? `${k.slice(0, 8)}...${k.slice(-6)}` : k);

function sentence(entry, args, state, s) {
  const posted = signedForm(state.res_value ?? 0, s.decimals);
  const signed = () => {
    if (args.t) return hexText(args.t);
    const list = Object.keys(args).filter((k) => /^t\d+$/.test(k)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((k) => hexText(args[k])).filter(Boolean);
    return list.join(', ');
  };
  switch (entry) {
    case 'res_post': return `This step posts a signed result (${signed()}) to the covenant. ${BigInt(s.window) > 0n ? 'It becomes final after the challenge window unless it is challenged.' : 'It is final at once.'}`;
    case 'res_finalize': return `This step makes the posted result ${posted} final, now that the challenge window has passed.`;
    case 'res_conflict': return `This step stops the posted result ${posted} with a signed value of ${signed()}. The covenant then ${s.onConflict === 'backup' ? 'hands the result to its backup signers' : 'moves to refunds'}.`;
    case 'res_challenge': return `This step challenges the posted result ${posted} and adds a ${kas(s.bond)} bond to the covenant. The backup signers then decide. The bond goes back to key ${short(String(args.challenger || ''))} if they decide otherwise or never decide, and to the event's bond key if they keep ${posted}.`;
    case 'res_backup': return `This step posts the backup signers' result (${signed()}). It is final at once.${Number(state.res_bond || 0) > 0 ? ' It also pays out the challenger bond the covenant holds.' : ''}`;
    case 'res_refund': return `This step moves the covenant to refunds because no final result came in time.${Number(state.res_bond || 0) > 0 ? ' The challenger bond goes back to its challenger.' : ''}`;
    default: return '';
  }
}

/** Plain sentences for every result step in `plan` (a cleaned or raw plan) of `project`. */
export function resultStepText(plan, project) {
  const out = [];
  const contracts = (project?.record?.contracts || []).map((c) => {
    const r = (() => { try { return readResolution(String(c?.source || '')); } catch { return null; } })();
    if (!r) return null;
    let k = null;
    try { k = contractOf(project.compiled?.[c.name] || {}, c.name); } catch { k = null; }
    return k ? { name: c.name, k, s: r.settings } : null;
  }).filter(Boolean);
  if (!contracts.length) return '';
  for (const inp of plan?.inputs || []) {
    for (const c of contracts) {
      let call = null;
      try { call = readCall(c.k, inp.signature_script_hex); } catch { call = null; }
      if (!call || !/^res_/.test(call.entry)) continue;
      let state = {};
      try { state = stateOfRedeem(c.k, inp.redeem_hex || call.redeemHex); } catch { state = {}; }
      const t = sentence(call.entry, call.args, state, c.s);
      if (t) out.push(t);
      break;
    }
  }
  return out.join(' ');
}
