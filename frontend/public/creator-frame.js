(() => {
  'use strict';

  const MAX_DOCUMENT_BYTES = 1_500_000;
  let installed = false;

  const copyAttributes = (from, to, blocked = new Set()) => {
    for (const attribute of Array.from(from.attributes || [])) {
      const name = attribute.name.toLowerCase();
      if (blocked.has(name) || name.startsWith('on')) continue;
      to.setAttribute(attribute.name, attribute.value);
    }
  };

  const activateScripts = async (root) => {
    for (const inert of Array.from(root.querySelectorAll('script'))) {
      const script = document.createElement('script');
      copyAttributes(inert, script, new Set(['integrity', 'crossorigin']));
      if (inert.src) {
        const source = new URL(inert.getAttribute('src'), window.location.href);
        // A sandbox without allow-same-origin has the security origin `null`, even
        // though its location still resolves against covex.studio. Compare URL origins
        // to the runner URL rather than the opaque security origin so same-site public
        // assets such as custom-ui-bridge.js can load while remote code stays blocked.
        const runnerOrigin = new URL('/', document.baseURI).origin;
        if (source.origin !== runnerOrigin) {
          inert.remove();
          continue;
        }
        script.src = source.href;
        // Like a plain page: an external script without async runs, in order, before the scripts after it.
        if (!inert.hasAttribute('async')) script.async = false;
      } else {
        script.textContent = inert.textContent || '';
      }
      const waitsForLoad = Boolean(script.src) && !script.async;
      const loaded = waitsForLoad
        ? new Promise((resolve) => {
            script.addEventListener('load', resolve, { once: true });
            script.addEventListener('error', resolve, { once: true });
          })
        : null;
      inert.replaceWith(script);
      if (loaded) await loaded;
    }
  };

  // The creator frame is sandboxed without allow-forms. Chromium then drops the
  // submit event, so a type=submit control looks dead. Cancel that blocked
  // submission and deliver the event the page listens for. form-action stays
  // 'none', so this cannot navigate.
  const deliverSubmit = (form) => {
    if (!form) return;
    queueMicrotask(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  };

  const submitsForm = (control) => {
    if (!control || !control.form) return false;
    const tag = control.tagName;
    const type = (control.getAttribute('type') || (tag === 'BUTTON' ? 'submit' : '')).toLowerCase();
    if (tag === 'BUTTON') return type === 'submit';
    return tag === 'INPUT' && (type === 'submit' || type === 'image');
  };

  document.addEventListener('click', (event) => {
    const control = event.target && event.target.closest ? event.target.closest('button, input') : null;
    if (!submitsForm(control)) return;
    event.preventDefault();
    deliverSubmit(control.form);
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.repeat || event.isComposing) return;
    const field = event.target;
    if (!field || field.tagName !== 'INPUT' || !field.form) return;
    const type = (field.getAttribute('type') || 'text').toLowerCase();
    if (type === 'submit' || type === 'button' || type === 'checkbox' || type === 'radio' || type === 'file') return;
    event.preventDefault();
    deliverSubmit(field.form);
  }, true);

  const install = async (html) => {
    if (installed) return;
    const source = String(html || '');
    if (!source || new Blob([source]).size > MAX_DOCUMENT_BYTES) {
      throw new Error('Creator document is empty or exceeds the frame limit.');
    }
    installed = true;
    const parsed = new DOMParser().parseFromString(source, 'text/html');
    parsed.querySelectorAll('base, meta[http-equiv]').forEach((node) => node.remove());

    copyAttributes(parsed.documentElement, document.documentElement, new Set(['xmlns']));
    copyAttributes(parsed.body, document.body);

    const headNodes = Array.from(parsed.head.children).filter((node) => {
      const tag = node.tagName.toLowerCase();
      return tag !== 'base' && !(tag === 'meta' && node.hasAttribute('http-equiv'));
    });
    document.head.replaceChildren(...headNodes.map((node) => document.importNode(node, true)));
    document.body.replaceChildren(...Array.from(parsed.body.childNodes).map((node) => document.importNode(node, true)));

    await activateScripts(document.head);
    await activateScripts(document.body);
    window.parent.postMessage({ type: 'COVEX_CREATOR_READY' }, '*');
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== 'COVEX_CREATOR_DOCUMENT') return;
    install(event.data.html).catch((error) => {
      document.body.textContent = `Creator page could not start: ${error?.message || String(error)}`;
      window.parent.postMessage({ type: 'COVEX_CREATOR_ERROR' }, '*');
    });
  });

  window.parent.postMessage({ type: 'COVEX_CREATOR_RUNNER_READY' }, '*');
})();
