import {describe, expect, it} from 'vitest';
import config from '../../../vite.config.js';

function output(css) {
  const bundle={style:{type:'asset',fileName:'app.css',source:css}};
  config.plugins.find(p=>p.name==='covex-px-to-rem').generateBundle({},bundle);
  return bundle.style.source;
}

describe('responsive CSS in production',()=>{
  it('scales the row and its placeholder without changing the escaped utility names',()=>{
    const row=String.raw`.min-h-\[68px\]`;
    const spacer=String.raw`.h-\[calc\(68px\+env\(safe-area-inset-top\,0px\)\)\]`;
    const env='env(safe-area-inset-top,0px)';
    expect(output(row+'{min-height:68px}'+spacer+'{height:calc(68px + '+env+')}'))
      .toBe(row+'{min-height:4.25rem}'+spacer+'{height:calc(4.25rem + '+env+')}');
  });
  it('preserves selectors, identifiers, media conditions, strings and URLs',()=>{
    const start='@media(min-width:768px){.image24px{--size32px:';
    const end=';background:url(/sprite48px.svg);content:"64px"}}';
    expect(output(start+'clamp(-8px,var(--size24px),16px)'+end))
      .toBe(start+'clamp(-0.5rem,var(--size24px),1rem)'+end);
  });
});
