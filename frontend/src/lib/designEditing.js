// Display-only controls. Nothing here changes project rules or the public design format.
import { normalizeDesign } from './siteDesign.js';

export function availableStyles(pages,stages,current){
  return Object.keys(pages).filter(id=>id!==current&&Object.hasOwn(stages,id)).map(id=>({
    id,label:stages[id],style:normalizeDesign({style:pages[id].design?.style}).style,
  }));
}
export const previewWidths={mobile:390,tablet:768,desktop:1280};
export const insertable=['info','steps','faq','notice'];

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
      if(rule.type==='pay')rows.push(['Destination',participant(rule.who)]);
      if(rule.type==='next')rows.push(['Destination','Specified successor lock']);
    }
    if(lock!=='0')rows.push(['Minimum DAA',lock]);
    if(sequence!=='0')rows.push(['Relative delay',sequence+' DAA units']);
    if(value)rows.push(['Output',value+' sompi']);
    return rows;
  });
}
