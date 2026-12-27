import { staticLook } from './ideLifecycle.js';

// Parse in an inert template. Browser parsing handles case, quoted attributes
// and SVG links. No project node is ever inserted into the host document.
// The result still requires a frame with no sandbox allowances and strict CSP.
export function previewDocument(files,page,scene) {
  const markup=staticLook({...files,'index.html':files[page]},scene,page);
  const template=document.createElement('template');
  template.innerHTML=markup;
  const fragment=template.content;
  const findings=new Set();
  for (const element of fragment.querySelectorAll('script,iframe,frame,embed,object,base,link,meta[http-equiv],portal,template')) {
    if (element.hasAttribute('http-equiv') && element===fragment.firstElementChild) continue;
    if (element.localName!=='template') findings.add('Embedded content and navigation are unavailable in static preview.');
    element.remove();
  }
  for (const element of fragment.querySelectorAll('*')) {
    for (const name of element.getAttributeNames()) {
      if (/^(on|ping$|(?:xlink:)?href$|action$|formaction$|srcdoc$|srcset$|autofocus$|target$)/i.test(name)) {
        if (/(?:href|action)$/i.test(name)) findings.add('Links and form submissions are inert here. Check their destinations before publishing.');
        element.removeAttribute(name);
      }
    }
    if (element.matches('img,source') && element.getAttribute('src')==='data:,') findings.add('A media file is missing, external or too large to embed.');
    if (element.matches('button,input,select,textarea')) {
      element.setAttribute('disabled','');
      findings.add('Page controls are inert. Check their handlers separately and use the rehearsal controls to simulate a response.');
    }
  }
  return {srcDoc:'<!doctype html>'+template.innerHTML,findings:[...findings]};
}
