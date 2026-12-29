import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as library from '../../pages/studio-ide/library.js';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
const owner = 'owner';
const id = 'a4'.repeat(32);
const cid = 'c8'.repeat(32);
const event = {id,owner_address:owner,record:{roots:[{covenant_id:cid}]}};
const saved = {cid,owner,rev:1,files:1};
const funded = {owner,covenant_id:cid,txid:id,index:1,submission:'confirmed',network:'mainnet'};
const visible = (mine=[],published=[],workspaces=[]) =>
  library.hasCreatorProject(owner, 'mainnet', mine, {published,saved:workspaces});

describe('Studio navigation',()=>{
  it('uses the same project visibility for both text-only navigation slots',()=>{
    const app = read('App.jsx');
    expect(app.match(/\{showStudio && <Link to="\/studio"/g)).toHaveLength(2);
    expect(app.match(/<Link to="\/studio"/g)).toHaveLength(2);
    expect(read('components/StudioProjects.jsx')).not.toContain('covex.studio.exists.');
  });
  it('leaves explicit blank and import actions and no bundled example in either library state',()=>{
    const source=read('pages/studio-ide/LocalGallery.jsx');
    expect(source).toContain('Start blank');
    expect(source).toContain('Import project');
    expect(source).not.toMatch(/StudioExample|Open example|nightwalk/i);
    expect(read('pages/studio-ide/library.css')).not.toContain('.studio-example');
    expect(read('pages/studio-ide/library.css')).not.toContain('1.1fr');
  });
  it('rejects empty rosters, source edits, simulated, foreign and claimed-only references',()=>{
    expect(visible()).toBe(false);
    for(const override of [{draft:true},{simulated:true},{owner:'other'},{network:'testnet'},{claimed:true},{index:-1},{submission:'failed'},{txid:'00'.repeat(32)}])
      expect(visible([{...funded,...override}])).toBe(false);
    expect(visible([{compiled:true,id,owner}])).toBe(false);
    expect(visible([funded])).toBe(true);
    expect(visible([{...funded,submission:'accepted'}])).toBe(true);
  });
  it('requires an exact owner and root on a real event, even with multiple creators in the reply',()=>{
    expect(visible([],[event])).toBe(true);
    expect(visible([],[{...event,unlisted:true,ended:true}])).toBe(true);
    const invalid=[null,{},...[{id:''},{id:'00'.repeat(32)},{owner_address:'visitor'},{removed:true},{deleted:true},{network:'testnet'},{record:{roots:[]}},{record:{...event.record,network:'testnet'}},{record:{roots:[{covenant_id:'00'.repeat(32)}]}}].map(row=>({...event,...row}))];
    expect(visible([],invalid)).toBe(false);
    expect(visible([],[...invalid,event])).toBe(true);
    expect(library.hasCreatorProject('','mainnet',[funded],{published:[event],saved:[saved]})).toBe(false);
    expect(library.hasCreatorProject(owner,'testnet',[funded],{published:[event],saved:[saved]})).toBe(false);
  });
  it('accepts a session-bound workspace summary and rejects contradictory or empty records',()=>{
    expect(visible([],[],[saved])).toBe(true);
    expect(visible([],[],[{cid,rev:1,files:1}])).toBe(true);
    for(const override of [{owner:'other'},{network:'testnet'},{cid:'00'.repeat(32)},{cid:'unrelated'},{deleted:true},{removed:true}])
      expect(visible([],[],[{...saved,...override}])).toBe(false);
  });
});
