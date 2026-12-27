import { FILE_LIMIT, reviewPartial } from '../../src/lib/partialRecovery.js';

const el = id => document.getElementById(id);
let spend, generation = 0, busy = false, expiryTimer;

function message(target, text, failed = false) {
  el(target).textContent = text;
  el(target).classList.toggle('error', failed);
}

function controls() {
  let expired = false;
  if (spend) {
    try { spend.assertCurrent(); }
    catch (error) { expired = true; message('freshness',error.message,true); }
  }
  const locked = !spend || !el('confirm').checked || busy;
  el('check').disabled = busy || !el('spend').files.length || !el('evidence').files.length;
  el('merge').disabled = expired || busy || !el('reply').files.length || !spend?.needed;
  el('request').disabled = expired || locked || !spend?.needed;
  el('final').disabled = expired || locked || !!spend?.needed;
  el('partial').disabled = locked;
}

function clear(all = false) {
  generation++;
  spend = null;
  clearTimeout(expiryTimer);
  message('freshness','');
  busy = false;
  el('review').hidden = true;
  el('confirm').checked = false;
  for (const id of ['inputs','outputs','summary','participant','progress']) el(id).replaceChildren();
  for (const id of all ? ['spend','evidence','reply'] : ['reply']) el(id).value = '';
  message('status', '');
  message('feedback', '');
  controls();
}

async function readFile(id) {
  const file = el(id).files[0];
  if (!file?.size || file.size > FILE_LIMIT) throw Error('Choose a non-empty JSON export up to 512 KiB.');
  try { return await file.text(); }
  catch { throw Error('Could not read the file. Select it again.'); }
}

function line(parent, label, value, tag = 'code') {
  const node = document.createElement(tag);
  node.textContent = label + value;
  parent.append(node);
}

function render() {
  const { fee, mass, storage, lockTime, inputs, outputs, slots, counts, signers, needed } = spend;
  const summary = el('summary');
  summary.replaceChildren();
  const {tipHash,tipDaaScore,observedAtMs,expiresAt} = spend.observation;
  message('freshness','Snapshot from '+new Date(observedAtMs).toISOString()+
    '. Check again by '+new Date(expiresAt).toISOString()+'.');
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(controls, Math.max(0,expiresAt - Date.now() + 1));
  line(summary, 'Recorded tip · ', tipHash);
  line(summary, 'Tip DAA score · ', tipDaaScore);
  line(summary, 'Spend ID · ', spend.id);
  line(summary, 'Total in · ', spend.inputValue + ' sompi');
  line(summary, 'Total out · ', spend.outputValue + ' sompi');
  line(summary, 'Network fee · ', fee + ' sompi', 'strong');
  line(summary, 'Lock time · ', lockTime);
  if (spend.payloadHex) line(summary, 'Public payload (hex) · ', spend.payloadHex);
  line(summary, 'Estimated mass · ', mass + ' compute or transient / ' + storage + ' storage');
  for (const [id, coins] of [['inputs', inputs], ['outputs', outputs]]) {
    const list = el(id);
    list.replaceChildren();
    coins.forEach((coin, i) => {
      const row = document.createElement('article');
      const kind = id === 'outputs' ? 'Output' : coin.contract ? 'Contract input' : 'Fee input';
      line(row, kind + ' ' + i + ' · ', coin.value + ' sompi', 'strong');
      line(row, '', coin.address);
      if (coin.covenant) {
        line(row, 'Covenant · ', coin.covenant);
        if (coin.from != null) line(row, 'Authorized by input ', coin.from);
      }
      if (id === 'inputs') {
        line(row, 'Outpoint · ', coin.point);
        line(row, 'Unspent at snapshot · Output block DAA score · ', coin.blockDaaScore);
        line(row, 'Sequence · ', coin.sequence + ' / Budget · ' + coin.budget);
        const count = counts.find(c => c.input === i);
        const keys = slots.filter(s => s.input === i);
        line(row, 'File requires ', (count?.min ?? keys.length) + ' of ' + keys.length + ' signatures', 'p');
        for (const slot of keys) {
          line(row, (slot.signed ? 'Valid' : 'Absent') + (slot.optional ? ' · threshold · ' : ' · required · '), slot.signer);
        }
      }
      const details = document.createElement('details');
      line(details, '', coin.unsignedWitness ? 'Lock and unsigned witness' : 'Locking script', 'summary');
      line(details, '', coin.scriptHex);
      if (coin.unsignedWitness) line(details, 'Unsigned witness with redeem script · ', coin.unsignedWitness);
      row.append(details);
      list.append(row);
    });
  }
  el('progress').textContent = needed ? needed + ' more signature' + (needed === 1 ? '' : 's') + ' needed' : 'Signature requirements met';
  el('participant').replaceChildren(...signers.map(s => new Option(s, s)));
  el('pending').hidden = !needed;
  el('reply').value = '';
  el('confirm').checked = false;
  el('review').hidden = false;
}

async function inspect(merge) {
  if (busy) return;
  if (!merge) clear();
  const ticket = ++generation;
  const target = merge ? 'feedback' : 'status';
  busy = true;
  controls();
  message(target, 'Checking files…');
  try {
    const data = await Promise.all((merge ? ['reply'] : ['spend','evidence']).map(readFile));
    if (ticket !== generation) return;
    spend = merge ? spend.merge(data[0]) : reviewPartial(...data);
    render();
    message(target, merge ? 'Signatures added. Review the updated file before exporting.' : 'The spend matches the supplied coin records.');
    el('heading').focus();
  } catch (error) {
    if (ticket === generation) message(target, error.message, true);
  } finally {
    if (ticket === generation) { busy = false; controls(); }
  }
}

function save(button, name, data) {
  controls();
  if (!spend || !el('confirm').checked || busy || el(button).disabled) return;
  try {
    const blob = new Blob([JSON.stringify(data(), null, 2)], { type:'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'covex-' + name + '-' + spend.id.slice(0,12) + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    message('feedback', 'Download requested. Check the saved file before clearing this page.');
  } catch (error) { message('feedback', error.message, true); }
}

if (location.protocol !== 'file:' || window.top !== window) {
  message('status', 'Open the verified HTML file directly on your offline device.', true);
} else {
  el('load').hidden = false;
  for (const id of ['spend','evidence']) el(id).onchange = () => clear();
  el('confirm').onchange = controls;
  el('reply').onchange = () => {
    generation++;
    busy = false;
    message('feedback', '');
    controls();
  };
  el('check').onclick = () => inspect(false);
  el('merge').onclick = () => inspect(true);
  el('reset').onclick = () => clear(true);
  el('request').onclick = () => save('request', 'request', () => spend.request(el('participant').value));
  el('partial').onclick = () => save('partial', 'partial', () => spend.partial());
  el('final').onclick = () => save('final', 'check-only', () => spend.checkBody());
  window.addEventListener('focus', controls);
  document.addEventListener('visibilitychange', controls);
  window.addEventListener('pagehide', () => clear(true));
  window.addEventListener('pageshow', () => clear(true));
  clear(true);
}
