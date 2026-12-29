import { ArrowDown, ArrowUp, Trash2 } from '../lib/routeIcons.js';
import { cleanText } from '../lib/siteDesign.js';

function Choice({label, value, options, onChange}) {
  return <label className="uis-field">
    <span className="uis-label">{label}</span>
    <select className="uis-in" aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
      {options.map(([id,text]) => <option key={id} value={id}>{text}</option>)}
    </select>
  </label>;
}

export default function TextGroupControls({ section, change, split }) {
  const { type, count, compact, align, items } = section;
  const setItem = (index, patch) => change({items:items.map((item,i) => i===index ? {...item,...patch} : item)});
  const move = (index, delta) => {
    const next = [...items];
    next.splice(index+delta,0,...next.splice(index,1));
    change({items:next});
  };
  return <>
    <Choice label="Show as" value={type} options={[[ 'columns','Columns' ],[ 'tabs','Tabs' ]]}
      onChange={type => change({type})}/>
    {type==='columns' && <>
      <div className="uis-group-choices">
        <Choice label="Max columns" value={count || 2} options={[[2,'Two'],[3,'Three'],[4,'Four']]}
          onChange={count=>change({count:Number(count)})}/>
        <Choice label="Narrow layout" value={compact || 1} options={[[1,'Stack'],[2,'Paired']]}
          onChange={compact=>change({compact:Number(compact)})}/>
      </div>
      <Choice label="Column alignment" value={align || 'start'} options={[['start','Start'],['center','Center'],['end','End']]}
        onChange={align=>change({align})}/>
      <span className="uis-hint">Groups up to 420 px use the narrow layout. Below 276 px they always stack.</span>
    </>}
    {items.map((item,i) => <div className="uis-sub" key={i}>
      <div className="uis-row">
        <strong className="uis-label">Item {i+1}</strong>
        <div className="uis-group-actions">
          <button type="button" className="uis-mini" aria-label={'Move item '+(i+1)+' up'} disabled={i===0}
            onClick={()=>move(i,-1)}><ArrowUp size={15}/></button>
          <button type="button" className="uis-mini" aria-label={'Move item '+(i+1)+' down'} disabled={i===items.length-1}
            onClick={()=>move(i,1)}><ArrowDown size={15}/></button>
          <button type="button" className="uis-mini" aria-label={'Remove item '+(i+1)}
            onClick={()=>change({items:items.filter((_,k)=>k!==i)})}><Trash2 size={15}/></button>
        </div>
      </div>
      <input className="uis-in" maxLength={120} value={item.title} placeholder="Title" aria-label={'Item '+(i+1)+' title'}
        onChange={e=>setItem(i,{title:cleanText(e.target.value,120)})}/>
      <textarea className="uis-in" rows={3} maxLength={600} value={item.body} placeholder="Text" aria-label={'Item '+(i+1)+' text'}
        onChange={e=>setItem(i,{body:cleanText(e.target.value,600)})}/>
    </div>)}
    <div className="uis-row">
      {items.length<6 && <button type="button" className="uis-mini" onClick={()=>change({items:[...items,{title:'',body:''}]})}>Add item</button>}
      {split && <button type="button" className="uis-mini" onClick={split}>Split into text layers</button>}
    </div>
    <p className="uis-hint">Blank items stay hidden. To split the group, clear its heading and give each item text and a title up to 80 characters. The page can hold 12 layers.</p>
  </>;
}
