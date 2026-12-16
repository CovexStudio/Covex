// ideLocalJs.js (2026-12-16). Plain JavaScript in the Studio terminal before the preview runs.
// The line runs in a hidden frame, sandboxed without allow-same-origin, that loads
// /site-sdk/studio-js.html. That frame has an opaque origin: it cannot read this page, its
// storage or its cookies. Nothing here touches a wallet, signing or the chain.
// A line that never answers (for example while (true) {}) is stopped after LOCAL_TIMEOUT_MS by
// removing the frame, which also clears the variables kept between lines. The look only
// preview is then taken out and put back, so the next line can start a fresh frame.

export const LOCAL_SRC = '/site-sdk/studio-js.html';
export const LOCAL_TIMEOUT_MS = 10000;

let box = null; // { frame, ready, resolveReady, pending: Map }

// A stopped frame that was stuck in a loop can keep running while another frame with an
// opaque origin stays on the page (the look only preview, sandbox=""), and then the next
// local frame never loads. Taking those frames out of the page for a moment and putting
// them back ends the stuck one. They reload, and their scripts stay off.
function releaseLookFrames() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  for (const look of document.querySelectorAll('iframe.ide-frame')) {
    if (look.getAttribute('sandbox') !== '' || !look.parentNode) continue;
    const parent = look.parentNode;
    const next = look.nextSibling;
    try { look.remove(); parent.insertBefore(look, next); } catch { /* gone */ }
  }
}

function drop(reason) {
  if (!box) return;
  const b = box;
  box = null;
  try { b.frame.remove(); } catch { /* gone */ }
  releaseLookFrames();
  for (const [, p] of b.pending) p({ ok: false, text: reason });
  b.pending.clear();
}

function onMessage(ev) {
  if (!box || ev.source !== box.frame.contentWindow) return;
  const m = ev.data;
  if (!m || m.cvxLocal !== 1) return;
  if (m.localReady === true) { box.resolveReady(); return; }
  if (typeof m.localOut !== 'string') return;
  const p = box.pending.get(m.localOut);
  if (!p) return;
  box.pending.delete(m.localOut);
  p({ ok: m.ok === true, text: String(m.text ?? '').slice(0, 8000) });
}

function start() {
  if (box && box.frame.isConnected) return box;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = 'Local JavaScript';
  frame.className = 'ide-local-js';
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  const b = { frame, pending: new Map(), resolveReady: () => {} };
  b.ready = new Promise((resolve) => { b.resolveReady = resolve; });
  box = b;
  if (start.listeningOn !== window) { window.addEventListener('message', onMessage); start.listeningOn = window; }
  frame.src = LOCAL_SRC;
  document.body.appendChild(frame);
  return b;
}

/** Runs one line locally. Resolves { ok, text }. */
export function runLocalJs(code, mode = 'auto') {
  if (typeof document === 'undefined') return Promise.resolve({ ok: false, text: 'Local JavaScript needs a browser.' });
  const b = start();
  const id = 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      if (box === b) drop('Stopped.');
      resolve({ ok: false, text: 'Stopped after ' + (LOCAL_TIMEOUT_MS / 1000) + ' seconds. A line that never finishes, such as a loop without an end, is stopped, and the variables kept between lines are cleared.' });
    }, LOCAL_TIMEOUT_MS);
    b.pending.set(id, finish);
    const send = () => {
      if (done || box !== b) return;
      try { b.frame.contentWindow.postMessage({ cvxLocal: 1, id, code: String(code), mode }, '*'); } catch { finish({ ok: false, text: 'Local JavaScript could not start. Reload Studio and try again.' }); }
    };
    // The frame answers when its script has loaded; if the ready message was missed, send anyway.
    Promise.race([b.ready, new Promise((r) => setTimeout(r, 1500))]).then(send);
  });
}

/** Removes the hidden frame. */
export function stopLocalJs() { drop('Stopped.'); }
