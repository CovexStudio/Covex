import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import './workspaceBar.css';

const views = ['Code', 'Logic', 'Test'];
const specification = `Covex Build accepts a public, UTF-8 JSON logic project. Use the complete schema and example in docs/studio-projects.md in CovexStudio/Covex. The project schema is 1. Start with a project exported from the active network. Keep all four actor slots. Keep every monetary value in integer sompi, encoded as a decimal string. Each path is an alternative and its rules are conjunctive. Preserve exact opaque script bytes in raw. Include witness types only. Do not invent support, drop conditions or include private keys, witness values, seeds, credentials, approvals or funding outpoints. Use the documented packing tool to recompute the artifact and checksums, never guess a digest. A covex.application.v1 bundle adds a default design and optional state previews. Nothing is signed, funded or published on import. Provide positive and rejecting test scenarios and state any external dependencies.
https://github.com/CovexStudio/Covex/blob/main/docs/studio-projects.md

For source code only, supply a UTF-8 .sil, .arg, .argent, .asm or .hex file up to 100 KB. For a source file and its page design use covex.source.v1. Start with an exported file, preserve the declared network and language and recompute the SHA-256 using the documented encoder. Never include wallet data. Build compiles the imported code only on request.
https://github.com/CovexStudio/Covex/blob/main/docs/source-projects.md`;

export function WorkspaceBar({ active, select, children }) {
  const [message, setMessage] = useState('');
  const menu = useRef(null);
  useEffect(()=>{
    const panel=menu.current;
    function close(e){
      if(!panel?.open)return;
      if(e.type==='keydown'){
        if(e.key!=='Escape')return;
        panel.querySelector('summary')?.focus();
      }else if(panel.contains(e.target))return;
      panel.open=false;
    }
    document.addEventListener('keydown',close);
    document.addEventListener('pointerdown',close);
    document.addEventListener('focusin',close);
    return ()=>{
      document.removeEventListener('keydown',close);
      document.removeEventListener('pointerdown',close);
      document.removeEventListener('focusin',close);
    };
  },[]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(specification);
      setMessage('Developer instructions copied.');
    } catch { setMessage('Clipboard unavailable. Select the text below.'); }
  }
  return <div className="cv-views">
    <nav aria-label="Project views">
      {views.map(label => <button key={label} type="button" aria-pressed={active === label} onClick={() => select(label)}>{label}</button>)}
    </nav>
    <details ref={menu} className="cv-file-menu" onToggle={e => { if (!e.currentTarget.open) setMessage(''); }}>
      <summary>Project</summary>
      <div className="cv-file-list">
        {children}
        <button type="button" onClick={copy}>Copy developer instructions</button>
        <a download="covex-developer-instructions.txt" href={'data:text/plain;charset=utf-8,'+encodeURIComponent(specification)}>Download instructions</a>
        <Link to="/studio?pick=1">All projects</Link>
        {message && <small role="status">{message}</small>}
        {message.startsWith('Clipboard') && <textarea aria-label="Developer instructions" readOnly value={specification} onFocus={e => e.target.select()} />}
      </div>
    </details>
  </div>;
}
