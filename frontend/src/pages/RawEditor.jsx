import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Braces, Copy, Scissors, Search, ArrowDown, ArrowUp, X } from '../lib/routeIcons.js';
import { isRawRedeemHex, highlightKaspaScript } from '../lib/opcodeScript.js';
import { normalizeScriptHex } from '../lib/kaspaScript.js';
import { palette } from '../lib/logicProject.js';
import { findText, replaceText, scriptDiagnostic } from '../lib/rawSearch.js';
import './rawEditor.css';

// Never insert an opcode that needs a payload. The separate instruction
// editor accepts those exact bytes and verifies the prefix and length.
const words=palette.filter(r=>r.usable && (r.byte===0 || r.byte>0x4e));
const simplify=word=>word.toLowerCase().replace(/^op_?/,'');
const cursor=text=>({start:text.selectionStart,end:text.selectionEnd});

function suggest(text,{start,end},manual) {
  if(start!==end || isRawRedeemHex(text)) return null;
  const before=text.slice(0,start);
  const line=before.slice(before.lastIndexOf('\n')+1);
  // A quoted '#' or '//' is data. Skip strings and literals even when
  // the user is still typing their closing delimiter.
  const chunks=/"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|<[^>]*(?:>|$)|#.*|\/\/.*|[A-Za-z_]\w*/g;
  let part,token='';
  while((part=chunks.exec(line))) {
    if(chunks.lastIndex===line.length) token=part[0];
  }
  if(token && !/^[A-Za-z_]/.test(token)) return null;
  if(!manual && token.length<2) return null;
  const from=start-token.length;
  if(from && !/[\s,]/.test(text[from-1])) return null;
  const tail=text.slice(start).match(/^\w*/)[0];
  if(!token&&tail) return null;
  const prefix=simplify(token);
  const options=words.filter(r=>simplify(r.name).startsWith(prefix));
  if(!options.length || (!manual && options.some(r=>simplify(r.name)===prefix))) return null;
  return {text,from,to:start+tail.length,at:start,options,index:0};
}

function paint(text,isHex,match,extent) {
  // Mark only the active occurrence. No extra elements for thousands of
  // identical matches and no changes to native input or clipboard offsets.
  function part(start,end) {
    if(match==null || start>=match+extent || end<=match)return text.slice(start,end);
    const a=Math.max(start,match),b=Math.min(end,match+extent);
    return <>{text.slice(start,a)}<mark>{text.slice(a,b)}</mark>{text.slice(b,end)}</>;
  }
  if(isHex) return <span data-tone="bytes">{part(0,text.length)}</span>;
  // Mask escaped quotes before lexing. Render only original text, keeping
  // every character (including tabs and trailing spaces) at its offset.
  const tokens=highlightKaspaScript(text.replace(/\\[\\'"]/g,'xx'));
  if(tokens.length>2500) return part(0,text.length);
  let start=0;
  return tokens.map(({text:token,cls})=>{
    const at=start;
    start+=token.length;
    if(!cls && (match==null || at>=match+extent || start<=match))return text.slice(at,start);
    return <span key={at} data-tone={cls}>{part(at,start)}</span>;
  });
}

export default function RawEditor({value,onChange,error,onInspect,spot}) {
  const box=useRef(null),mirror=useRef(null),gutter=useRef(null),menu=useRef(null);
  const id=useId();
  const [caret,setCaret]=useState({start:0,end:0});
  const [hint,setHint]=useState('');
  const [suggestions,show]=useState(null);
  const pending=useRef(null);
  // Clipboard permission prompts can outlive a project edit. Never send a
  // late cut through a stale project updater, even if the bytes still match.
  const latest=useRef(onChange);
  useLayoutEffect(()=>{latest.current=onChange;},[onChange]);
  // A textarea exposes LF regardless of the imported file's line endings.
  // Never rewrite the stored source just to display it.
  const text=value.replace(/\r\n?/g,'\n');
  const raw=isRawRedeemHex(text);
  const bytes=raw?normalizeScriptHex(text).length/2:0;
  const search=useRef(null);
  const [finding,open]=useState(false);
  const [query,ask]=useState('');
  const [substitute,fill]=useState('');
  const [index,move]=useState(0);
  const [message,tell]=useState('');
  const matches=useMemo(()=>finding?findText(text,query):[],[finding,text,query]);
  const active=index<matches.length?index:0;
  const diagnostic=useMemo(()=>scriptDiagnostic(text,error),[text,error]);
  const marked=spot && caret.start===spot.start && caret.end===spot.end && spot.end<=text.length;
  const match=finding?matches[active]:marked?spot.start:diagnostic?.at;
  const extent=finding?query.length:marked?spot.end-spot.start:diagnostic?.length;
  const picks=suggestions?.text===text && suggestions.at===caret.start && caret.start===caret.end?suggestions:null;
  const selected=picks?.options[picks.index];
  const layers=useMemo(()=>{
    const lines=text.split('\n').length;
    return {numbers:Array.from({length:lines},(_,i)=>i+1).join('\n'),chars:String(lines).length,
      content:paint(text,raw,match,extent)};
  },[text,raw,match,extent]);
  const before=text.slice(0,finding && match!=null?match:caret.start);
  const line=before.split('\n').length;
  const column=before.length-before.lastIndexOf('\n');

  const sync=useCallback(()=>{
    const input=box.current;
    mirror.current.style.transform='translate('+(-input.scrollLeft)+'px,'+(-input.scrollTop)+'px)';
    gutter.current.style.transform='translateY('+(-input.scrollTop)+'px)';
  },[]);
  useLayoutEffect(()=>{
    const input=box.current;
    const target=pending.current;
    if(target && text===target.value) {
      input.focus({preventScroll:true});
      input.setSelectionRange(target.at,target.at);
    }
    pending.current=null;
    const next=cursor(input);
    setCaret(old=>old.start===next.start&&old.end===next.end?old:next);
    sync();
  },[text,sync]);
  useLayoutEffect(()=>{
    const input=box.current;
    function track() {
      const next=cursor(input);
      setCaret(old=>old.start===next.start&&old.end===next.end?old:next);
    }
    input.addEventListener('select',track);
    input.addEventListener('selectionchange',track);
    return ()=>{
      input.removeEventListener('select',track);
      input.removeEventListener('selectionchange',track);
    };
  },[]);
  useLayoutEffect(()=>{
    if(!picks) return;
    const list=menu.current;
    const choice=list.children[picks.index];
    if(choice.offsetTop<list.scrollTop) list.scrollTop=choice.offsetTop;
    else if(choice.offsetTop+choice.offsetHeight>list.scrollTop+list.clientHeight)
      list.scrollTop=choice.offsetTop+choice.offsetHeight-list.clientHeight;
  },[picks]);

  const reveal=useCallback(()=>{
    const mark=mirror.current.querySelector('mark');
    if(!mark)return;
    const input=box.current;
    const hit=mark.getBoundingClientRect(),area=input.getBoundingClientRect();
    if(hit.left<area.left+8 || hit.right>area.left+input.clientWidth-8)
      input.scrollLeft+=hit.left-area.left-16;
    if(hit.top<area.top+8 || hit.bottom>area.top+input.clientHeight-8)
      input.scrollTop+=hit.top-area.top-input.clientHeight/3;
    sync();
  },[sync]);
  useLayoutEffect(()=>{
    if((finding||marked) && match!=null)reveal();
  },[finding,marked,match,extent,text,reveal]);
  useLayoutEffect(()=>{
    if(!spot||spot.start<0||spot.end>text.length||spot.start>=spot.end)return;
    const input=box.current;
    input.focus({preventScroll:true});
    input.setSelectionRange(spot.start,spot.end);
    setCaret(cursor(input));
    input.scrollIntoView({block:'nearest'});
  },[spot,text]);
  useLayoutEffect(()=>{
    if(finding)search.current.select();
  },[finding]);

  function beginFind() {
    if(finding){search.current?.select();return;}
    const input=box.current;
    const selection=input.value.slice(input.selectionStart,input.selectionEnd);
    if(selection && !selection.includes('\n')) {
      ask(selection);
      move(Math.max(0,findText(text,selection).indexOf(input.selectionStart)));
    }
    show(null);setHint('');tell('');open(true);
  }
  function focusMatch() {
    const input=box.current;
    input.focus({preventScroll:true});
    if(match!=null){
      input.setSelectionRange(match,match+extent);
      reveal();
    }
    open(false);
  }
  function step(direction) {
    tell('');
    if(matches.length)move((active+direction+matches.length)%matches.length);
  }
  function apply(all) {
    if(query===substitute||!matches.length)return;
    try {
      const updated=replaceText(value,query,substitute,all?'all':active);
      const after=matches[active]+substitute.length;
      const next=findText(updated.replace(/\r\n?/g,'\n'),query).findIndex(at=>at>=after);
      move(all||next===-1?0:next);
      tell(all?'Replaced '+matches.length+'.':'Replaced one match.');
      onChange(updated);
    } catch (e) { tell(e.message); }
  }
  function findKeys(e) {
    if(e.nativeEvent.isComposing)return;
    if((e.ctrlKey||e.metaKey) && !e.shiftKey && e.key.toLowerCase()==='f'){
      e.preventDefault();e.stopPropagation();beginFind();
    }else if(finding && e.key==='Escape'){
      e.preventDefault();e.stopPropagation();focusMatch();
    }else if(finding && e.key==='Enter' && e.target.tagName==='INPUT'){
      e.preventDefault();
      if(e.target===search.current)step(e.shiftKey?-1:1);
      else apply(false);
    }
  }

  function replace(start,end,word) {
    const next=text.slice(0,start)+word+text.slice(end);
    show(null);
    const at=start+word.length;
    if(next===text) {
      box.current.focus();
      box.current.setSelectionRange(at,at);
      return;
    }
    pending.current={at,value:next};
    onChange(next);
  }
  function accept(entry) {
    const input=box.current;
    if(!picks || input.value!==text || input.selectionStart!==picks.at || input.selectionEnd!==picks.at)return;
    const suffix=picks.to===text.length?' ':'';
    replace(picks.from,picks.to,entry.name+suffix);
  }
  function complete() {
    const input=box.current;
    input.focus({preventScroll:true});
    setCaret(cursor(input));
    const options=suggest(text,cursor(input),true);
    setHint(options?'':'Place the cursor on an opcode or after a space in assembly.');
    show(options);
  }
  function key(e) {
    if(e.nativeEvent.isComposing)return;
    if((e.ctrlKey||e.metaKey) && e.key===' '){
      e.preventDefault();complete();return;
    }
    if(!picks)return;
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();show(null);return;}
    if(e.ctrlKey||e.altKey||e.metaKey||e.shiftKey)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();
      const n=picks.options.length;
      show({...picks,index:(picks.index+(e.key==='ArrowDown'?1:-1)+n)%n});
    }else if(e.key==='Enter'){e.preventDefault();accept(selected);}
    else if(e.key==='Tab'||e.key==='ArrowLeft'||e.key==='ArrowRight')show(null);
  }

  async function copy(cut) {
    const input=box.current;
    const {start,end}=cursor(input);
    if(cut && start===end)return;
    const original=input.value;
    try {
      await navigator.clipboard.writeText(start===end?original:original.slice(start,end));
      if(!input.isConnected)return;
      if(cut) {
        if(input.value!==original || input.selectionStart!==start || input.selectionEnd!==end || latest.current!==onChange) {
          setHint('Copied. The project or selection changed, so the script was left intact.');return;
        }
        replace(start,end,'');
      }
      setHint(cut?'Selection cut.':start===end?'Script copied.':'Selection copied.');
    }catch{setHint('Clipboard unavailable. Select the text and use the browser’s copy command.');}
  }

  return <section className="raw-editor" aria-label="Redeem script editor" onKeyDown={findKeys}>
    <div className="raw-tools" onMouseDown={e=>e.preventDefault()}>
      <span>{raw?'Redeem hex':'Assembly'}</span>
      {onInspect&&<button type="button" onClick={()=>onInspect(cursor(box.current))}>Inspect in Logic</button>}
      <button type="button" aria-label="Find and replace" aria-expanded={finding} aria-keyshortcuts="Control+f Meta+f"
        title="Find and replace (Ctrl + F)" onClick={finding?focusMatch:beginFind}><Search size={14} aria-hidden="true"/>Find</button>
      <button type="button" disabled={raw} onClick={picks ? ()=>show(null) : complete}
        aria-expanded={!!picks} aria-controls={picks?id:undefined} aria-keyshortcuts="Control+Space Meta+Space"
        title={raw?'Use the instruction editor to add hex bytes':'Suggest opcode (Ctrl + Space)'}>
        <Braces size={15} aria-hidden="true"/>Suggest
      </button>
      <button type="button" disabled={!text} aria-label="Copy script or selection" onClick={()=>copy(false)}>
        <Copy size={14} aria-hidden="true"/>Copy
      </button>
      <button type="button" disabled={caret.start===caret.end} aria-label="Cut selection" onClick={()=>copy(true)}>
        <Scissors size={14} aria-hidden="true"/>Cut
      </button>
    </div>
    {finding&&<div className="raw-search" role="search" aria-label="Search script">
      <div>
        <input ref={search} aria-label="Find text" placeholder="Find text" autoCapitalize="off" autoCorrect="off" value={query} autoComplete="off" spellCheck={false}
          onChange={e=>{ask(e.target.value);move(0);tell('');}}/>
        <span role="status">{query?(matches.length?active+1+' of '+matches.length:'No matches'):''}</span>
        <button type="button" disabled={!matches.length} onClick={()=>step(-1)} aria-label="Previous match" title="Previous match (Shift + Enter)"><ArrowUp size={15}/></button>
        <button type="button" disabled={!matches.length} onClick={()=>step(1)} aria-label="Next match" title="Next match (Enter)"><ArrowDown size={15}/></button>
        <button type="button" onClick={focusMatch} aria-label="Close search" title="Close search (Esc)"><X size={15}/></button>
      </div>
      <div>
        <input aria-label="Replace with" placeholder="Replace with" autoCapitalize="off" autoCorrect="off" value={substitute} autoComplete="off" spellCheck={false}
          onChange={e=>{fill(e.target.value);tell('');}}/>
        <button type="button" disabled={!matches.length||query===substitute} onClick={()=>apply(false)}>Replace</button>
        <button type="button" disabled={!matches.length||query===substitute} onClick={()=>apply(true)}>Replace all</button>
      </div>
      <small role="status">{message||'Exact text, including comments and data. Enter finds the next match. Esc returns to the script.'}</small>
    </div>}
    <div className="raw-body" style={{'--gutter':Math.max(2,layers.chars)+'ch'}}>
      <div className="raw-gutter" aria-hidden="true"><div ref={gutter}>{layers.numbers}</div></div>
      <div className="raw-pad">
        <div className="raw-back" aria-hidden="true"><div ref={mirror}>{layers.content}</div></div>
        <textarea ref={box} value={value} rows={6} wrap="off" dir="ltr" spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
          placeholder="Op2 Op3 OpAdd Op5 OpEqual" aria-label="Redeem hex or assembly"
          aria-autocomplete="list" aria-controls={picks?id:undefined} aria-describedby={id+'-help'}
          aria-activedescendant={picks?id+'-'+picks.index:undefined}
          onFocus={()=>open(false)} onSelect={e=>setCaret(cursor(e.currentTarget))} onScroll={sync} onKeyDown={key}
          onBlur={e=>{setCaret(cursor(e.currentTarget));show(null);}} onPointerDown={()=>show(null)}
          onChange={e=>{
            const input=e.currentTarget,position=cursor(input);
            setHint('');setCaret(position);
            show(e.nativeEvent.isComposing?null:suggest(input.value,position,false));
            onChange(input.value);
          }}/>
      </div>
    </div>
    {picks&&<div ref={menu} className="raw-options" id={id} role="listbox" aria-label="Opcode suggestions">
      {picks.options.map((r,i)=><div key={r.byte} id={id+'-'+i} role="option" aria-selected={i===picks.index}
        onMouseDown={e=>e.preventDefault()} onClick={()=>accept(r)}>
        <span>{r.name}</span><span>{r.stack}</span>
      </div>)}
    </div>}
    <div className="raw-info">
      <span>Ln {line}, Col {column}</span>
      {!finding&&diagnostic&&<button type="button" className="raw-jump" onClick={focusMatch}>
        Error at line {diagnostic.line}, column {diagnostic.column}
      </button>}
      <span id={id+'-help'} className="sr-only">{finding?'':picks?'Arrow keys to choose, Enter to insert, Escape to close.':
        raw?'Use Instructions below to edit individual bytes.':'Ctrl or Cmd + Space for opcodes'}</span>
      {picks?<span>{picks.index+1} of {picks.options.length}</span>:null}
      {!finding&&!picks&&raw?<span>{bytes} {bytes===1?'byte':'bytes'}</span>:null}
    </div>
    {hint&&<small role="status">{hint}</small>}
  </section>;
}
