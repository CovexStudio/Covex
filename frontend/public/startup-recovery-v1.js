// Independent of the module graph. Only offer a manual retry before React mounts.
(() => {
  const root = document.getElementById('root');
  if (!root || root.hasChildNodes()) return;
  const timer = setTimeout(() => {
    observer.disconnect();
    if (root.hasChildNodes()) return;
    const message = document.createElement('section');
    message.setAttribute('role', 'status');
    message.style.cssText = 'max-width:29rem;margin:16vh auto;padding:24px;color:#e3e7ea;font:16px/1.6 system-ui';
    const title = document.createElement('strong');
    title.textContent = 'Covex is taking longer to open';
    const body = document.createElement('p');
    body.textContent = 'Some files may still be loading. Check your connection, then retry if this screen stays open.';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry loading';
    retry.style.cssText = 'background:#49eacb;color:#06110d;padding:12px 18px;font:inherit;border:0;border-radius:10px;cursor:pointer';
    retry.addEventListener('click', () => { if (message.isConnected) location.reload(); });
    message.append(title, body, retry);
    root.appendChild(message);
  }, 15000);
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    observer.disconnect();
  });
  observer.observe(root, {childList:true});
})();
