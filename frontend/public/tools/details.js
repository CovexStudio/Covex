// The standalone tools must also work without React, a wallet or an API.
(() => {
  const panel = document.getElementById('covex-details-sheet');
  const slot = document.querySelector('[data-inspect-tool]');
  if (!slot || !panel || window.self !== window.top) return;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'cxd-btn cxd-btn-icon';
  trigger.setAttribute('data-covex-details-control','1');
  trigger.setAttribute('aria-label','Details');
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-controls',panel.id);
  trigger.setAttribute('aria-expanded','false');
  trigger.title = 'Details';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const glyph = document.createElementNS(ns,'path');
  glyph.setAttribute('d','M8 7l-5 5 5 5M16 7l5 5-5 5');
  svg.append(glyph);
  trigger.append(svg);
  slot.append(trigger);
  function open() {
    if (panel.open) return;
    const root = document.documentElement;
    root.classList.toggle('cxd-reserve', root.scrollHeight > root.clientHeight && innerWidth > root.clientWidth);
    panel.showModal();
    trigger.setAttribute('aria-expanded','true');
    panel.querySelector('button').focus({preventScroll:true});
  }
  trigger.addEventListener('click',open);
  panel.addEventListener('close',()=>{
    document.documentElement.classList.remove('cxd-reserve');
    trigger.setAttribute('aria-expanded','false');
    trigger.focus({preventScroll:true});
    const url = new URL(location.href);
    if (url.searchParams.has('details') || url.hash==='#details') {
      url.searchParams.delete('details');
      if(url.hash==='#details') url.hash='';
      history.replaceState(history.state,'',url);
    }
  });
  panel.addEventListener('click',event=>{
    if(event.target!==panel)return;
    const rect=panel.getBoundingClientRect();
    if(event.clientX<rect.left || event.clientY<rect.top || event.clientX>rect.right || event.clientY>rect.bottom)panel.close();
  });
  panel.addEventListener('keydown',event=>{
    if(event.key==='Tab') {
      event.preventDefault();
      panel.querySelector('button').focus();
    }
  });
  if(new URLSearchParams(location.search).has('details') || location.hash==='#details')open();
})();
