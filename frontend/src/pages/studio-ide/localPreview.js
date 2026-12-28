import { staticLook } from './ideLifecycle.js';

// staticLook puts a restrictive CSP before any authored markup. Parse the
// entire document off-screen so root selectors, language and direction survive.
// No project node is ever inserted into the host document.
// The result still requires a frame with no sandbox allowances and strict CSP.
export function previewDocument(files,page,scene) {
  const markup=staticLook({...files,'index.html':files[page]},scene,page);
  const fragment=new DOMParser().parseFromString(markup,'text/html');
  const policy=fragment.head.firstElementChild;
  if (!policy?.matches('meta[http-equiv="Content-Security-Policy" i]')) {
    return {srcDoc:'',findings:['The page could not be prepared for static preview.']};
  }
  const findings=new Set();
  for (const element of fragment.querySelectorAll('script,iframe,frame,embed,object,base,link,meta[http-equiv],portal,template')) {
    if (element===policy) continue;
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
  return {srcDoc:'<!doctype html>'+fragment.documentElement.outerHTML,findings:[...findings]};
}
