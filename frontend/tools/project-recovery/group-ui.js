import { groupSpend, readGroupProject, MAX_GROUP, MAX_RECORD } from './group.js';
import { explanation, kasAmount } from '../../src/lib/logicProject.js';
import { preimageKey } from '../../src/lib/logicSpend.js';

const by = id => document.getElementById('group-' + id);
const show = (id, value) => { by(id).textContent = value; };
function add(parent, kind, value = '') {
  const node = document.createElement(kind);
  node.textContent = value;
  parent.append(node);
  return node;
}
function field(parent, label, name, size, mode = 'text') {
  const node = add(add(parent, 'label', label), 'input');
  node.dataset.field = name;
  node.autocomplete = 'off';
  node.spellcheck = false;
  node.maxLength = size;
  node.setAttribute('autocapitalize', 'none');
  if (mode === 'password') node.type = mode;
  else node.inputMode = mode;
  return node;
}

// Mounted only after the parent has verified a top-level file: document.
export function setupGroup({ perform, message, download, open, close }) {
  let inputs = [], session, stopWatch, serial = 0;
  const prompts = new Map();
  const answers = () => Object.fromEntries([...prompts].map(([key, field]) => [key, field.value.trim()]));
  const consent = () => by('consent').checked ? session?.id : null;

  function invalidate() {
    serial++;
    stopWatch?.();
    stopWatch = null;
    session = null;
    for (const id of ['request','save','merge','finish']) by(id).disabled = true;
    show('freshness','');
    by('review').hidden = true;
    by('consent').checked = false;
    by('release').checked = false;
    by('reply').value = '';
    by('signer').replaceChildren();
    by('groups').replaceChildren();
    for (const id of ['terms', 'details', 'progress', 'feedback']) show(id, '');
    message('');
  }
  function pathsChanged() {
    invalidate();
    prompts.clear();
    by('answers').replaceChildren();
    inputs.forEach(({ program, project, branch, description, title }, i) => {
      const index = Number(branch.value);
      title.textContent = 'Input ' + i + ' · ' + project.name;
      description.textContent = project.paths[index].rules.map(rule => explanation(rule, project)).join('\n');
      for (const slot of program.paths[index].stack) {
        if (slot.type !== 'preimage') continue;
        const key = preimageKey(slot);
        if (!prompts.has(key)) {
          const algo = slot.algorithm === 'sha256' ? 'SHA-256' : 'BLAKE2b-256';
          prompts.set(key, field(by('answers'), 'Hex preimage for ' + algo + ' ' + slot.hash +
            ' · revealed in the signed transaction', key, 1040, 'password'));
        }
      }
    });
    by('file').disabled = inputs.length >= MAX_GROUP;
    by('funds').hidden = !inputs.length;
    show('count', inputs.length + ' of ' + MAX_GROUP + ' inputs');
  }
  function clear() {
    inputs = [];
    by('rows').replaceChildren();
    for (const id of ['recipient', 'file', 'coins']) by(id).value = '';
    pathsChanged();
  }
  function addInput(source) {
    const { project, program, address } = readGroupProject(source);
    const card = add(by('rows'), 'fieldset');
    const title = add(card, 'legend');
    add(card, 'p', 'Rebuilt address · ' + address);
    const branch = add(add(card, 'label', 'Spending path'), 'select');
    project.paths.forEach((path, i) => branch.add(new Option((i + 1) + ' · ' + path.label, String(i))));
    branch.onchange = pathsChanged;
    const description = add(card, 'p');
    const txid = field(card, 'Funding transaction ID', 'txid', 64);
    const index = field(card, 'Output index', 'index', 10, 'numeric');
    const amount = field(card, 'Amount in sompi', 'amount', 19, 'numeric');
    const remove = add(card, 'button', 'Remove input');
    remove.className = 'secondary';
    remove.onclick = () => {
      inputs = inputs.filter(input => input.branch !== branch);
      card.remove();
      pathsChanged();
      by('file').focus();
    };
    inputs.push({ project, program, branch, description, title, read() {
      if (!/^(0|[1-9]\d{0,9})$/.test(index.value)) throw Error('Enter the previous output index on every input.');
      return { source, branch: Number(branch.value), txid: txid.value.trim().toLowerCase(),
        index: Number(index.value), amountSompi: amount.value };
    } });
    pathsChanged();
    branch.focus();
  }

  function buttons() {
    if (!session) return;
    try {
      session.snapshot.assertCurrent();
    } catch (error) {
      message(error.message);
      return;
    }
    const confirmed = consent() === session.id;
    by('request').disabled = !confirmed || session.complete;
    by('save').disabled = !confirmed || !session.count;
    by('merge').disabled = !confirmed || session.complete || !by('reply').files.length;
    by('finish').disabled = !confirmed || !session.complete || !by('release').checked;
  }
  function approvals() {
    const { groups, count, wanted, complete } = session;
    by('groups').replaceChildren();
    for (const g of groups) {
      const box = add(by('groups'), 'div');
      add(box, 'strong', 'Input ' + g.index + ' · ' + g.minimum + ' of ' + g.keys.length + ' required');
      for (const key of g.keys) add(box, 'p', (g.signed.includes(key) ? 'Verified · ' : 'Key · ') + key);
    }
    by('signer').replaceChildren();
    wanted.forEach(key => by('signer').add(new Option(key, key)));
    by('pending').hidden = complete;
    by('completed').hidden = !complete;
    by('reply').value = '';
    show('progress', count + ' verified approval' + (count === 1 ? '' : 's') + (complete ?
      ' · all required groups met' : ' · more approvals needed'));
    buttons();
  }
  function review() {
    const { legs, tx, recipient, cost } = session.review;
    show('terms', [
      'Review ID · ' + session.id, 'Kaspa mainnet · ' + legs.length + ' inputs → one payment',
      ...legs.map((l, i) => 'Input ' + i + ' · path ' + (l.branch + 1) + ' · ' + kasAmount(l.coin.amountSompi) +
        ' KAS\n' + l.coin.txid + ':' + l.coin.index + '\n' + l.address + '\nSequence · ' + l.sequence),
      'Lock time · ' + tx.lockTime, 'Total · ' + kasAmount(cost.total) + ' KAS',
      'Recipient · ' + recipient, 'Payment · ' + kasAmount(cost.amount) + ' KAS',
      'Network fee · ' + kasAmount(cost.fee) + ' KAS (' + cost.fee + ' sompi)',
      'Estimated mass · ' + cost.mass + ' · Storage mass · ' + cost.storage,
    ].join('\n\n'));
    show('details', JSON.stringify(session.review, null, 2));
    by('review').hidden = false;
    approvals();
    by('heading').focus();
  }
  async function read(id, limit) {
    const file = by(id).files[0];
    if (!file && id === 'coins') throw Error('Select an independent coin record for every input.');
    if (!file || file.size > limit) throw Error(id === 'file' ?
      'Choose a public project smaller than 160 KB.' : 'Choose a JSON record of at most 32 KiB.');
    const run = ++serial;
    const text = await file.text();
    return run === serial ? text : null;
  }

  by('open').hidden = false;
  by('open').onclick = () => {
    open();
    clear();
    by('section').hidden = false;
    by('file').focus();
  };
  by('reset').onclick = () => {
    clear();
    by('section').hidden = true;
    close();
    by('open').focus();
  };
  by('editor').oninput = invalidate;
  by('coins').onchange = invalidate;
  by('file').onchange = perform(async () => {
    invalidate();
    const source = await read('file', 160000);
    if (source === null) return;
    by('file').value = '';
    if (inputs.length >= MAX_GROUP) throw Error('Combine up to eight inputs.');
    addInput(source);
  });
  by('prepare').onclick = perform(async () => {
    invalidate();
    const text = await read('coins', MAX_RECORD);
    if (text === null) return;
    session = groupSpend(inputs.map(row => row.read()), text, by('recipient').value.trim(), answers());
    stopWatch = session.snapshot.watch(reason => {
      invalidate();
      by('coins').value = '';
      message(reason);
    });
    show('freshness',session.snapshot.summary);
    review();
  });
  by('consent').onchange = () => {
    serial++;
    by('release').checked = false;
    buttons();
  };
  by('release').onchange = buttons;
  by('reply').onchange = () => { serial++; buttons(); };
  by('request').onclick = perform(() => download('project-request.json', session.request(by('signer').value, consent())));
  by('save').onclick = perform(() => download('project-approvals.json', session.partial(consent())));
  by('merge').onclick = perform(async () => {
    if (!consent()) throw Error('Review the spend first.');
    show('feedback', '');
    const reply = await read('reply', MAX_RECORD);
    if (reply === null) return;
    session = session.merge(reply);
    approvals();
    show('feedback', 'Signature reply verified. ' + by('progress').textContent + '.');
    by('progress').focus();
  });
  by('finish').onclick = perform(() => {
    if (!by('release').checked) throw Error('Confirm the export first.');
    download('project-check-only.json', session.assemble(answers(), consent()));
    show('feedback', 'Check-only export requested. No node request or broadcast occurred.');
  });
  window.addEventListener('pagehide', clear);
}
