// Embedded in the standalone classic script, after the common helpers.
// The public page can inspect public metadata. Private signing requires a local copy.
const localSigner = location.protocol === 'file:' && window.top === window;
let review = 0;
let reading = 0;
let signing = false;
if (localSigner) {
  $('priv').closest('.card').hidden = false;
  $('buildSign').closest('.card').hidden = false;
  $('priv').disabled = false;
}

function kindClaim(kind) {
  const base = canonicalKindBase(kind);
  return Object.hasOwn(CLAIMABILITY, base) ? CLAIMABILITY[base] : null;
}

function renderClaimability(k) {
  const info = kindClaim(k.kind);
  const title = document.createElement('div');
  const label = document.createElement('span');
  const name = document.createElement('span');
  const note = document.createElement('div');
  const allowed = info.offline === true;
  const refund = info.offline === 'refund-only';
  label.className = 'pill ' + (allowed ? 'ok' : refund ? 'warn' : 'danger');
  label.textContent = allowed ? 'offline-claimable' : refund ? 'refund branch only (offline)'
    : 'NOT offline-claimable (needs the configured outcome-key signature)';
  name.className = 'mono';
  name.textContent = k.kind;
  title.append(label, ' ', name);
  note.className = 'note';
  note.textContent = info.note;
  $('claimability').replaceChildren(title, note);
}

function syncControls() {
  $('buildSign').disabled = !localSigner || !WASM || !kit || signing || sending || kindClaim(kit.kind)?.offline === false;
  $('lookupUtxo').disabled = !localSigner || !kit?.p2sh || signing || sending;
}

function discardKit() {
  ++reading;
  kit = null;
  invalidateSignedTx();
  for (const id of ['priv','preimage','oracleSig','refundKeySig','lockTime','sequence','branchSel',
    'fundTx','fundIdx','fundAmt','dest']) $(id).value = '';
  for (const id of ['kitOut','buildOut','lockHint','seqHint']) {
    $(id).textContent = '';
    $(id).style.display = 'none';
  }
  $('claimability').textContent = 'Parse the current kit to check its spending conditions.';
  syncControls();
}

$('kit').addEventListener('input', discardKit);
$('priv').addEventListener('input', invalidateSignedTx);
$('fileInput').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  event.target.value = '';
  discardKit();
  $('kit').value = '';
  const token = reading;
  try {
    const text = await file.text();
    if (token !== reading) return;
    $('kit').value = text;
    $('parseKit').click();
  } catch {
    if (token === reading) showOut($('kitOut'), 'Could not read the file. Choose a kit or paste its JSON.', 'err');
  }
});
syncControls();
