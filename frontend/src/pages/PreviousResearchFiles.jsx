import { useState } from 'react';

// Read only the old isolated draft slots. Never parse their contents or use
// a title, an address or a project identifier in the download name.
function availableFiles() {
  const keys = [];
  try {
    for (let i=0; i<localStorage.length; i++) {
      const key = localStorage.key(i);
      if (/^covex:studio-vprog:v1:[0-9a-f]{32}$/.test(key)) keys.push(key);
    }
    const files = keys.sort().map((key,i) => ({key,label:'project '+(i+1),name:'project-'+(i+1)}));
    if (localStorage.getItem('covex.local.grant-042.v1') !== null) {
      files.push({key:'covex.local.grant-042.v1',label:'rehearsal record',name:'record'});
    }
    return files;
  } catch {
    return null;
  }
}

export default function PreviousResearchFiles() {
  const [files] = useState(availableFiles);
  const [error,setError] = useState('');
  function download({key,name}) {
    setError('');
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) throw Error();
      const bytes = new TextEncoder().encode(raw);
      if (new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes) !== raw) throw Error();
      const href = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
      const a = document.createElement('a');
      a.href = href;
      a.download = 'covex-previous-'+name+'.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(href),60000);
    } catch {
      setError('This browser could not export the original file. Keep local storage intact and reopen this page in the profile that saved it.');
    }
  }
  if (!files) return <p className="mt-4">Previous local files are unavailable. To export them, allow storage in the original browser profile.</p>;
  if (!files.length) return null;
  return <div className="mt-6">
    <h3 className="font-semibold">Earlier local files</h3>
    <p className="mt-2">Keep a copy for offline inspection. Downloads leave the original in this browser.</p>
    {files.map(file=><button type="button" className="block min-h-11 text-kaspa-green underline-offset-4 hover:underline"
      key={file.key} onClick={()=>download(file)}>Download previous {file.label}</button>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}
