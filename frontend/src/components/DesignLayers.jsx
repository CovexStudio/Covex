import { useRef } from 'react';
import { Coins, Fingerprint, History, Columns3, Clock3, PanelsTopLeft, CircleHelp, Eye, EyeOff, FileText, GripVertical, Heading, Layers, ListOrdered, Megaphone, Plus } from '../lib/routeIcons.js';
import { SECTION_TYPES } from '../lib/siteDesign.js';

const parts = {info:FileText, steps:ListOrdered, faq:CircleHelp, notice:Megaphone, columns:Columns3, tabs:PanelsTopLeft, schedule:Clock3};
const evidence = {outputs:Coins, script:Fingerprint, record:History};
const title = type => SECTION_TYPES.find(([id]) => id === type)?.[1] || type;

export function Divider({width, resize}) {
  const grip = useRef(null);
  const clamp = n => resize(Math.min(490, Math.max(292, n)));
  return <div role="separator" aria-label="Properties width" aria-orientation="vertical" tabIndex={0}
    aria-valuemin={292} aria-valuemax={490} aria-valuenow={width} className="uis-divider"
    onPointerDown={e => {
      grip.current = {x:e.clientX, width};
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => {
      if (grip.current && e.currentTarget.hasPointerCapture(e.pointerId)) clamp(grip.current.width + grip.current.x - e.clientX);
    }}
    onLostPointerCapture={()=>{grip.current=null;}}
    onKeyDown={e=>{
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      clamp(({ArrowLeft:width+16, ArrowRight:width-16, Home:292, End:490})[e.key]);
    }}/>
}

export function DesignLayers({sections, add, move, toggle, select, current, pasted, paste}) {
  const dragged = useRef(null);
  return <div className="uis-layers" role="group" aria-label="Page layers">
    <strong>Layers</strong>
    <button type="button" onClick={()=>select('content')} aria-pressed={current==='content'}><Heading/>Page header</button>
    {sections.map((s,i)=><div className="uis-layer" key={i} draggable
      onDragStart={e=>{dragged.current=i;e.dataTransfer.setData('text/plain',s.type);}}
      onDragEnd={()=>{dragged.current=null;}}
      onDragOver={e=>{if(dragged.current!==null)e.preventDefault();}}
      onDrop={e=>{
        e.preventDefault();
        const from=dragged.current;
        dragged.current=null;
        if(from!==null&&from!==i)move(from,i-from);
      }}>
      <button type="button" aria-pressed={current===i} onClick={()=>select(i)}
        title="Move with Alt + Up or Down" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onKeyDown={e=>{
          if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
          e.preventDefault();move(i,e.key==='ArrowUp'?-1:1,true);
        }}><GripVertical/><span>{s.title || title(s.type)}</span></button>
      <button type="button" aria-label={(s.on?'Hide ':'Show ')+title(s.type)+' layer '+(i+1)} onClick={()=>toggle(i,{on:!s.on})}>{s.on?<Eye/>:<EyeOff/>}</button>
    </div>)}
    <strong>Insert</strong>
    {pasted && <button type="button" onClick={paste} disabled={sections.length >= 12}>
      <Plus/>Paste {title(pasted.type)}</button>}
    {Object.entries(parts).map(([id,Icon])=><button type="button" key={id} disabled={sections.length>=12}
      onClick={()=>add(id)}><Icon/>{title(id)}<Plus/></button>)}
    <strong>Claim data</strong>
    {Object.entries(evidence).map(([id,Icon])=><button type="button" key={id} disabled={sections.length>=12}
      onClick={()=>add(id)}><Icon/>{title(id)}<Plus/></button>)}
    {sections.length>=12&&<p className="uis-hint">Remove a section to add another.</p>}
    <button type="button" onClick={()=>select('style')}><Layers/>Page style</button>
  </div>;
}
