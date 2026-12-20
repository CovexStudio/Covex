// Display-only controls. Nothing here changes project rules or the public design format.
import { normalizeDesign } from './siteDesign.js';

export function availableStyles(pages,stages,current){
  return Object.keys(pages).filter(id=>id!==current&&Object.hasOwn(stages,id)).map(id=>({
    id,label:stages[id],style:normalizeDesign({style:pages[id].design?.style}).style,
  }));
}
export const previewWidths={mobile:390,tablet:768,desktop:1280};
export const insertable=['info','steps','faq','notice','columns','tabs','schedule','outputs','script','record'];

export function previewWidth(input) {
  if(!/^\d{3,4}$/.test(input))return null;
  const n=Number(input);
  return n>=280&&n<=1920?n:null;
}

export function duplicateSection(sections,index){
  const row=sections[index];
  if(!row||!insertable.includes(row.type)||sections.length>=12)return sections;
  const copy={...row};
  if(row.items)copy.items=row.items.map(item=>({...item}));
  return [...sections.slice(0,index+1),copy,...sections.slice(index+1)];
}

// Pin the main action. Move only within the visible editor order, never
// across the primary group or by an index derived from the unsorted source.
export function canMoveAction(list,index,delta){
  return Math.abs(delta)===1&&!!list[index]&&!!list[index+delta]&&
    !!list[index].d?.primary===!!list[index+delta].d?.primary;
}

export function pathBindings(project,view){
  if(view.error||view.opaque||project.raw.trim()||view.paths?.length!==project.paths.length)return [];
  const participant=id=>project.actors.find(actor=>actor.id===id)?.name||'Participant '+id.toUpperCase();
  return view.paths.map(({lock,sequence,value},index)=>{
    const rows=[];
    for(const rule of project.paths[index].rules){
      if(rule.type==='approve')rows.push(['Signer',participant(rule.who)]);
      if(rule.type==='quorum')rows.push(['Signers',rule.required+' of '+rule.who.map(participant).join(', ')]);
      if(rule.type==='secret')rows.push(['Other proof','Matching preimage']);
      if(rule.type==='sha256')rows.push(['Other proof','Preimage for the SHA-256 digest']);
      if(rule.type==='renew')rows.push(['Destination','Same locking script']);
      if(rule.type==='minOutput')rows.push(['Minimum output',rule.value+' sompi']);
      if(rule.type==='maxOutput')rows.push(['Maximum output',rule.value+' sompi']);
      if(rule.type==='feeCap')rows.push(['Maximum fee',rule.value+' sompi']);
      if(rule.type==='pay')rows.push(['Destination',participant(rule.who)]);
      if(rule.type==='next')rows.push(['Destination','Specified successor lock']);
    }
    if(lock!=='0')rows.push(['Minimum DAA',lock]);
    if(sequence!=='0')rows.push(['Relative delay',sequence+' DAA units']);
    if(value)rows.push(['Output',value+' sompi']);
    return rows;
  });
}

// Conversions are limited to adjacent text layers. Never move action,
// source or data bindings into author-editable text. Return the original
// reference for unavailable operations so the editor can avoid a false edit.
export function combineText(sections, index) {
  const pair = sections.slice(index, index + 2);
  if (pair.length !== 2 || !pair.every(s => s.type === 'info' && s.on && s.body?.trim())) return sections;
  const items = pair.map(({title, body}) => ({title, body}));
  return [...sections.slice(0, index), {type:'columns', on:true, title:'', count:2, items}, ...sections.slice(index + 2)];
}

export function splitText(sections, index) {
  const group = sections[index];
  if (!['columns','tabs'].includes(group?.type) || !group.items?.length || group.title?.trim() ||
      sections.length + group.items.length > 13 ||
      group.items.some(item => item.title.length > 80 || !item.body.trim())) return sections;
  const items = group.items.map(({title, body}) => ({type:'info', on:group.on, title, body}));
  return [...sections.slice(0, index), ...items, ...sections.slice(index+1)];
}

export function insertLayer(sections, layer) {
  if (!insertable.includes(layer?.type) || sections.length >= 12) return sections;
  const copy={...layer};
  if (copy.items) copy.items=copy.items.map(item => ({...item}));
  return [...sections,copy];
}
