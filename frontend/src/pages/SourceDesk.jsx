import {sourceVisible,otherScratch} from '../lib/studioAssociation.js';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useWallet } from '../components/WalletContext.jsx';
import { loadSourceDraft } from '../lib/sourceProject.js';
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

export default function SourceDesk({id}) {
  const {appNetwork,address,networkMismatch}=useWallet();
  const owner=networkMismatch?null:address;
  const location=useLocation();
  const query=new URLSearchParams(location.search);
  const file=id||query.get('file');
  if(!file && ['s','rule','claim','kind'].some(k=>query.has(k))) return <Sandbox key={location.search}/>;
  const compiler=query.get('compiler')==='argent'?'argent':'';
  const alternate=!file && !sourceVisible(owner,appNetwork,scratch);
  const target=file || (alternate?otherScratch(owner,appNetwork):scratch);
  if (file && !sourceVisible(owner,appNetwork,target)) return <div className="source-unavailable">
    <h1>Source unavailable</h1><p>Connect the account that compiled this project.</p><Link to="/build">Back to Build</Link>
  </div>;
  return <SourceSession key={[appNetwork,target,compiler].join(':')} network={appNetwork} id={target} alternate={alternate} compiler={compiler}/>;
}
