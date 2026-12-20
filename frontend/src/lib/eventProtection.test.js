import { expect,it } from 'vitest';
import { readFileSync } from 'node:fs';
import { eventFilterLink,SAVED_EVENTS } from './eventDiscovery.js';
import { changeMute, mutedEvents, MUTED_EVENTS, reportPreview } from './eventProtection.js';

const id=n=>n.toString(16).padStart(64,'0');
function fixture() {
  const values=new Map([[SAVED_EVENTS,JSON.stringify([id(1)])]]);
  const host={localStorage:{
    getItem:key=>values.get(key)??null,
    setItem:(key,value)=>values.set(key,value),
    removeItem:key=>values.delete(key),
  }};
  return {values,host};
}
it('keeps muted event IDs local, reversible, deduplicated and separate from saved IDs and filter links',()=>{
  const {values,host}=fixture();
  expect(changeMute(id(1),true,host)).toEqual(new Set([id(1)]));
  changeMute(id(1),true,host);
  changeMute(id(2),true,host);
  expect([...mutedEvents(host)]).toEqual([id(1),id(2)]);
  expect(eventFilterLink({query:'Chess',muted:[...mutedEvents(host)]})).toBe('/explore#events?q=Chess');
  changeMute(id(1),false,host);
  changeMute(id(2),false,host);
  expect(values).toEqual(new Map([[SAVED_EVENTS,JSON.stringify([id(1)])]]));
});
it('does not silently hide anything or discard an unreadable or full set',()=>{
  const {values,host}=fixture();
  expect(()=>changeMute('bad',true,host)).toThrow();
  for(const raw of ['not JSON','{}','x'.repeat(7001),JSON.stringify([id(1),null]),JSON.stringify([[id(1)]])]) {
    values.set(MUTED_EVENTS,raw);
    expect(mutedEvents(host)).toBeNull();
    expect(()=>changeMute(id(2),true,host)).toThrow();
    expect(values.get(MUTED_EVENTS)).toBe(raw);
  }
  values.set(MUTED_EVENTS,JSON.stringify(Array.from({length:100},(_,i)=>id(i))));
  expect(()=>changeMute(id(100),true,host)).toThrow(/Unmute/);
  expect(mutedEvents(host).size).toBe(100);
  host.localStorage.setItem=()=>{throw new Error('private storage error');};
  expect(()=>changeMute(id(1),false,host)).toThrow('This browser could not save the change.');
  expect(mutedEvents(host).size).toBe(100);
  expect(mutedEvents({get localStorage(){throw new Error();}})).toBeNull();
});

const project={id:id(2),revision:9,digest:id(3),record:{name:'untrusted',cover:{sha256:id(4)},ui:{digest:id(5)}},
  cover:{review:'passed',sha256:id(4)},ui:{review:'passed',version:7,digest:id(5)},
  owner_address:'ignored',signed_message:'ignored',request:{url:'ignored'}};
const evidence={proof:true,files:[{path:'ignored'}]};
it('limits local reports to the reviewed fields and a fixed reason code',()=>{
  expect(JSON.parse(reportPreview(project,evidence,'media'))).toEqual({
    format:'covex-event-report-v1',reason:'media',event_id:id(2),revision:9,creator_record_check:'matched',
    signed_record_sha256:id(3),listed_cover_sha256:id(4),manifest_sha256:id(5),interface_version:7,
  });
  for(const reason of ['','__proto__','constructor','other',null,['wallet']])expect(reportPreview(project,evidence,reason)).toBe('');
  expect(reportPreview({...project,id:[id(2)]},evidence,'link')).toBe('');
});
it('withholds unverified, mismatched and malformed hashes, file versions and revisions',()=>{
  const parse=(p,ev)=>JSON.parse(reportPreview(p,ev,'terms'));
  expect(parse({...project,cover:{...project.cover,review:'pending'},revision:7.7},{proof:false,files:[]})).toMatchObject({
    creator_record_check:'mismatch',signed_record_sha256:null,listed_cover_sha256:null,revision:null,manifest_sha256:null,interface_version:null,
  });
  expect(parse({...project,cover:{...project.cover,sha256:id(9)},ui:{...project.ui,digest:id(9)}},{files:[{}]})).toMatchObject({
    creator_record_check:'unverified',signed_record_sha256:null,listed_cover_sha256:null,manifest_sha256:null,interface_version:null,
  });
});
it('points to the published contact in Terms without submitting a message',()=>{
  const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
  expect(read('../pages/Terms.jsx')).toMatch(/mailto:.*EMAIL[\s\S]*<Mail\s*\/>/);
  expect(read('../App.jsx')).toContain('path="/terms"');
  const panel=read('../components/details/EventProtection.jsx');
  expect(panel).toContain('href="/terms"');
  expect(panel).not.toMatch(/mailto:|fetch\(|sendBeacon|navigator.share/);
});
