import { useLayoutEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import VprogPicker from '../src/pages/studio-ide/VprogPicker.jsx';
import VprogWorkspace from '../src/pages/studio-ide/VprogWorkspace.jsx';
import TreasuryRehearsal from '../src/pages/TreasuryRehearsal.jsx';
import Roadmap from '../src/pages/Roadmap.jsx';
import GrantExample from './GrantExample.jsx';
import '../src/pages/studio-ide/ide.css';
import '../src/pages/studio-ide/ideCraft.css';
import '../src/pages/studio-ide/idePhoneFix.css';
import './offline.css';

export default function Research() {
  const { pathname, search, hash } = useLocation();
  const selection = new URLSearchParams(search).get('vprog');
  useLayoutEffect(()=>{
    const target = document.getElementById(hash.slice(1));
    if (target) {
      target.focus({preventScroll:true});
      target.scrollIntoView();
    } else window.scrollTo(0,0);
  },[hash,pathname]);
  if (pathname === '/activity' || pathname === '/recover') {
    return <TreasuryRehearsal recover={pathname==='/recover'}/>;
  }
  if (pathname === '/roadmap') return <Roadmap/>;
  if (pathname === '/grant') return <main className="lab"><GrantExample/>
    <Link to="/studio?vprog=treasury">Open the grant example in Studio</Link>
  </main>;
  if (pathname === '/studio' && selection) {
    return <div className="ide-root ide-picker-root">
      <main className="ide-picker-stage"><VprogWorkspace selection={selection}/></main>
    </div>;
  }
  return <main className="lab">
    <h1>Local research</h1>
    <p>Work with fictional credits on this device. Export a file before switching profiles.</p>
    <VprogPicker/>
    <Link to="/grant">Review grant approvals</Link>
    <Link to="/activity?rehearsal=treasury">Rehearse settlement</Link>
    <Link to="/recover?rehearsal=treasury">Recover from a saved record</Link>
  </main>;
}
