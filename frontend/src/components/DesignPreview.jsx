import { useLayoutEffect, useRef, useState } from 'react';
import { previewWidth, previewWidths } from '../lib/designEditing.js';

const modes=[['fit','Fit'],['mobile','Mobile'],['tablet','Tablet'],['desktop','Desktop']];

export default function DesignPreview({viewport,setViewport,stage,expanded,expand,selectCanvas,children}){
  const scroll=useRef(null);
  const [size,measure]=useState(0),[overview,scaleDown]=useState(false);
  const [custom,resize]=useState(390),[draft,input]=useState(null);
  const width=viewport==='custom'?custom:previewWidths[viewport];
  const invalid=draft!==null&&previewWidth(draft)===null;
  const overflow=!!width&&size>0&&width>size;
  const scale=overflow&&overview?size/width:1;
  useLayoutEffect(()=>{
    const box=scroll.current;
    function update(){
      const styles=getComputedStyle(box);
      measure(Math.floor(box.clientWidth-parseFloat(styles.paddingLeft)-parseFloat(styles.paddingRight)));
    }
    update();
    if(typeof ResizeObserver==='undefined'){
      window.addEventListener('resize',update);
      return ()=>window.removeEventListener('resize',update);
    }
    const observer=new ResizeObserver(update);
    observer.observe(box);
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{
    // Start larger frames at the content, instead of a blank left margin.
    const box=scroll.current;
    box.scrollLeft=Math.max(0,(box.scrollWidth-box.clientWidth)/2);
  },[width,scale,size]);
  function apply(){
    const next=previewWidth(draft);
    if(next){resize(next);setViewport('custom');}
    input(null);
  }
  return <div className="uis-preview-col">
    <div className="uis-bar">
      <span className="uis-preview-state">Preview{stage?' · '+stage:''}</span>
      <label className="uis-preview-width">
        <input aria-label="Custom preview width" inputMode="numeric" autoComplete="off" maxLength={4}
          title="Enter a width from 280 to 1920 pixels" aria-invalid={invalid}
          value={draft??String(width||size||'')} onFocus={e=>e.target.select()} onChange={e=>input(e.target.value)}
          onBlur={apply} onKeyDown={e=>{
            if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();input(null);e.currentTarget.select();}
          }}/> px
      </label>
      <div className="uis-seg" role="group" aria-label="Preview width">
        {modes.map(([id,label])=><button type="button" key={id} data-testid={'uis-viewport-'+id}
          aria-pressed={viewport===id} title={id==='fit'?'Fit available space':previewWidths[id]+' px'}
          onClick={()=>setViewport(id)}>{label}</button>)}
      </div>
      {!stage&&<button type="button" className="uis-mini" data-testid="uis-expand" aria-pressed={expanded} onClick={expand}>{expanded?'Show controls':'Full preview'}</button>}
      {invalid?<span className="uis-size-hint" role="status">Use a whole width from 280 to 1920 px.</span>:
        overflow&&<div className="uis-size-hint">
          <span>{overview?'Overview · '+Math.round(scale*100)+'%':'Pan to inspect at 100%'}</span>
          <button type="button" className="uis-mini" onClick={()=>scaleDown(!overview)}>{overview?'Actual size':'Overview'}</button>
        </div>}
    </div>
    <div ref={scroll} className="uis-stage" data-viewport={viewport} data-testid="uis-stage"
      role="region" aria-label="Page preview" tabIndex={overflow&&!overview?0:-1}>
      <div className="uis-frame" style={width&&scale===1?{width:width+'px'}:undefined}
        tabIndex={0} role="region" aria-label="Preview content" onClick={selectCanvas}>
        <div className="uis-artboard" style={scale<1?{width:width+'px',zoom:scale}:undefined}>{children}</div>
      </div>
    </div>
  </div>;
}
