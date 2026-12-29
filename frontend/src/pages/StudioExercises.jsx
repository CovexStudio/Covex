import {useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ArrowUpRight,BookOpen,Download,X} from '../lib/routeIcons.js';
import {childId,exerciseFile,exercisePath,exercises} from '../lib/studioExercises.js';
import './studioExercises.css';

function Original({id,network,children}){
  const [problem,warn]=useState('');
  function save(){
    try{
      const data=exerciseFile(id,network);
      const url=URL.createObjectURL(new Blob([data],{type:'application/json'}));
      const link=document.createElement('a');
      link.download=id+'.json';link.href=url;
      link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
      warn('');
    }catch{warn('The original project cannot be verified on this network.');}
  }
  return <><button type="button" className="sx-file" onClick={save}><Download size={15} aria-hidden="true"/>{children}</button>
    {problem&&<p role="alert">{problem}</p>}</>;
}

function Details({exercise:x,network}){
  return <>
    <dl className="sx-facts">{[
      ['Who can sign',x.who],['When funds can move',x.when],['What can fail',x.fail],
      ['What to back up',x.keep],['Try it',x.edit]
    ].map(([label,text])=><div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
    <div className="sx-files">
      <Original id={x.id} network={network}>Original project</Original>
      {x.id==='05-successor'&&<Original id={childId} network={network}>Next script file</Original>}
    </div>
    <p className="sx-note">These are public practice files. Export saves your current rules or script, without temporary signer identities or test inputs. A sample draft cannot recover a funded address.</p>
  </>;
}

export function ExerciseGuide({exercise,network}){
  return <details className="sx-guide" data-testid="exercise-guide">
    <summary><BookOpen size={16} aria-hidden="true"/><span>How it works, {exercise.title}</span><small>Never fund this example</small></summary>
    <p>Run the prepared cases in Test. The engine checks a sample transaction. It cannot confirm current chain time, spendable balances or settlement.</p>
    <Details exercise={exercise} network={network}/>
  </details>;
}

export default function StudioExercises({network}){
  const dialog=useRef(null),panel=useRef(null);
  const [index,choose]=useState(0);
  const x=exercises[index];
  function select(i){
    choose(i);
    if(panel.current)panel.current.scrollTop=0;
  }
  return <>
    <button className="sx-trigger" type="button" aria-haspopup="dialog" onClick={()=>dialog.current?.showModal()}>
      <BookOpen size={16} aria-hidden="true"/>Browse all {exercises.length} examples
    </button>
    {createPortal(<dialog className="sx-picker" aria-labelledby="sx-library-title" ref={dialog} data-testid="exercise-picker">
      <header>
        <h2 id="sx-library-title">Studio examples</h2>
        <button type="button" aria-label="Close examples" onClick={()=>dialog.current.close()}><X size={19} aria-hidden="true"/></button>
      </header>
      <div className="sx-body">
        <nav aria-label="Choose an example">
          {exercises.map((item,i)=><button type="button" key={item.id} aria-pressed={i===index} onClick={()=>select(i)}>{item.title}</button>)}
        </nav>
        <label className="sx-mobile">Example
          <select value={index} onChange={e=>select(Number(e.target.value))}>
            {exercises.map((item,i)=><option value={i} key={item.id}>{item.title}</option>)}
          </select>
        </label>
        <article ref={panel} tabIndex={0} aria-labelledby="sx-title">
          <h3 id="sx-title" aria-live="polite">{x.title}</h3>
          <p>{x.idea}</p>
          <p className="sx-safety">Practice only. Never fund this example.</p>
          <Details exercise={x} network={network}/>
        </article>
      </div>
      <footer>
        {network==='mainnet'?<>
          <small>Studio v1. Opens a separate copy in a new tab</small>
          <nav aria-label="Open example in a new tab">
            {['Code','Logic','Design','Test'].map(view=><a target="_blank" rel="noopener noreferrer"
              key={view} href={exercisePath(x.id,view.toLowerCase())}>{view}{view==='Test'&&<ArrowUpRight size={16} aria-hidden="true"/>}</a>)}
          </nav>
        </>:<p>The original files use the mainnet project format. The exercises need no wallet or funds.</p>}
      </footer>
    </dialog>,document.body)}
  </>;
}
