import {sourceVisible,otherScratch} from '../lib/studioAssociation.js';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useWallet } from '../components/WalletContext.jsx';
import { decodeBuildShare, sourceShareLink, readSharedSource } from '../lib/sharedSource.js';
import { loadSourceDraft, newSourceDraft, sourceLanguages } from '../lib/sourceProject.js';
import { readSandboxDraft } from '../lib/editorDraft.js';
import Sandbox from './Sandbox.jsx';

// A persistent tab-local scratch file keeps /build stable. Imports get their own
// random identity. Never auto-open an arbitrary existing project on a fresh tab.
const scratch = '0'.repeat(32);
function SourceSession({network,id,compiler,alternate}) {
  const [file]=useState(()=>{
    try {
      const loaded=loadSourceDraft(network,id);
      return {id,...loaded,active:compiler || loaded.active};
    }
    catch(error) {
      if(id!==scratch && !alternate) return {error:error.message};
      return {id,name:'Untitled',active:compiler || 'silverscript',
        buffers:{silverscript:alternate?'':readSandboxDraft()?.source || '',argent:'',script:''}};
    }
  });
  if(file.error) return <div className="source-unavailable">
    <h1>Source unavailable</h1>
    <p role="alert">{file.error}</p>
    <Link to="/build">Back to Build</Link>
  </div>;
  return <Sandbox sourceProject={file}/>;
}

function SharedSource({network,hash}) {
  const navigate=useNavigate();
  const [error,warn]=useState('');
  const file=readSharedSource(hash,network);
  const close=<Link className="inline-flex min-h-11 items-center text-kaspa-green" to="/build" replace>Back to Build</Link>;
  if(!file) return <div className="source-unavailable">
    <p role="alert">This source link is incomplete, private or for another network. Ask for the original public file.</p>
    {close}
  </div>;
  const open=()=>{
    try { navigate(newSourceDraft(network,file),{replace:true}); }
    catch (e) { warn(e.message); }
  };
  return <section className="mx-auto w-full max-w-3xl space-y-4 px-4 pb-20" aria-label="Shared file">
    <h2 className="text-xl font-bold">Shared {sourceLanguages[file.language]} source</h2>
    <p>Review this code before using it. Opening a copy leaves your other files alone. It does not compile, publish or fund anything.</p>
    <textarea readOnly aria-label="Shared source preview" value={file.source} spellCheck={false}
      className="min-h-64 w-full rounded-xl border border-white/15 bg-black/50 p-4 font-mono text-sm"/>
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap items-center gap-5">
      <button type="button" className="open-work min-h-11" onClick={open}>Open as new file</button>
      {close}
    </div>
  </section>;
}

export default function SourceDesk({id}) {
  const {appNetwork,address,networkMismatch}=useWallet();
  const owner=networkMismatch?null:address;
  const location=useLocation();
  const query=new URLSearchParams(location.search);
  const file=id||query.get('file');
  if(query.has('s')) {
    const old=query.getAll('s');
    const link=old.length===1 && !location.hash
      ? sourceShareLink(decodeBuildShare(old[0]),'silverscript',appNetwork) : '';
    return <Navigate replace to={link || '/build#source=invalid'} />;
  }
  if(location.hash.startsWith('#source=')) {
    return <SharedSource key={location.hash} network={appNetwork} hash={location.hash}/>;
  }
  if(!file && ['rule','claim','kind'].some(k=>query.has(k))) return <Sandbox key={location.search}/>;
  const compiler=query.get('compiler')==='argent'?'argent':'';
  const alternate=!file && !sourceVisible(owner,appNetwork,scratch);
  const target=file || (alternate?otherScratch(owner,appNetwork):scratch);
  if (file && !sourceVisible(owner,appNetwork,target)) return <div className="source-unavailable">
    <h1>Source unavailable</h1><p>Connect the account that compiled this project.</p><Link to="/build">Back to Build</Link>
  </div>;
  return <SourceSession key={[appNetwork,target,compiler].join(':')} network={appNetwork} id={target} alternate={alternate} compiler={compiler}/>;
}
