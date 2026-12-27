// Shared editor for the claimed site and each Logic project state.
// Only the application's presentation changes here.
import TextGroupControls from './TextGroupControls.jsx';
import { useEffect, useMemo, useState, useRef } from 'react';
import { previewModel } from '../lib/claim/previewModel.js';
import { controlOf, readoutFace } from '../lib/claim/callForm.js';
import { fieldLabel, typeLabel } from '../lib/claim/claimModel.js';
import DesignedSite from '../sites/DesignedSite.jsx';
import {
  BACKDROPS, BUTTONS, FONTS, LAYOUTS, SECTION_TYPES, SURFACES,
  arrangeActions, cleanText, defaultDesign, parseSiteConfig, pagePalette, presetOf, studioDesignFor, initialConfig, saveStudioDesign, siteConfigOf,
} from '../lib/siteDesign.js';
import './uiStudio.css';
import './designDesk.css';
import DesignPreview from './DesignPreview.jsx';
import { duplicateSection, canMoveAction, insertable, combineText, splitText, insertLayer } from '../lib/designEditing.js';
import { DesignLayers, Divider } from './DesignLayers.jsx';
import { PanelLeft, PanelRight, Redo2, Undo2, Maximize, Minimize } from '../lib/routeIcons.js';

const TABS = [['content', 'Content'], ['style', 'Style'], ['actions', 'Actions'], ['sections', 'Sections'], ['json', 'JSON']];
const ADDABLE = insertable;

function Field({ label, children, hint }) {
  return <label className="uis-field"><span className="uis-label">{label}</span>{children}{hint ? <span className="uis-hint">{hint}</span> : null}</label>;
}
function Seg({ label, value, options, onChange, testid }) {
  return (
    <div className="uis-field"><span className="uis-label">{label}</span>
      <div className="uis-seg" role="group" aria-label={label}>
        {options.map(([id, l]) => <button key={id} type="button" data-testid={testid ? `${testid}-${id}` : undefined} aria-pressed={value === id} onClick={() => onChange(id)}>{l}</button>)}
      </div>
    </div>
  );
}
const T = (v, max) => cleanText(v, max);

function PreviewBody({ a, d }) {
  const hints = d?.fields || {};
  const args = a.args.filter((p) => p.control !== 'sig');
  return (
    <>
      {args.map((p) => {
        const h = hints[p.name] || {};
        const c = controlOf(p);
        return (
          <label key={p.name} className="cl-field">
            <span className="cl-field-label">{h.label || fieldLabel(p.name)} <span className="cl-type">{typeLabel(p.type)}</span>{h.help ? <span className="cs-fine ds-field-help">{h.help}</span> : null}</span>
            <input className="cl-input cs-mono" readOnly tabIndex={-1} placeholder={h.placeholder || (c.control === 'kas' ? 'Amount in KAS, such as 1.5' : c.control === 'key' ? 'kaspa:q... or 64 hex' : c.control === 'int' ? '0' : 'Value')} />
          </label>
        );
      })}
      {a.args.some((p) => p.control === 'sig') ? <p className="cs-fine">Signed by the visitor's wallet.</p> : null}
      <button type="button" className="cs-btn cs-btn-solid uis-fake-send" disabled aria-disabled="true">Sign and send</button>
    </>
  );
}

export default function UiStudio({ compiled, source = '', onBack, onNext, logic, sourcePage }) {
  const result = compiled?.result?.success && !compiled?.stale ? compiled.result : null;
  const compilerView = useMemo(() => (result ? previewModel({ source, result }) : null), [result, source]);
  const designProject = logic || sourcePage;
  const view = logic?.model || compilerView;
  const scriptHex = String(result?.script_hex || '').toLowerCase();
  const [local, setLocal] = useState(() => {
    if (logic) return null;
    if (sourcePage) return sourcePage.config||initialConfig(view);
    return studioDesignFor({redeem_hex:scriptHex, source:scriptHex?'':source}) || initialConfig(view);
  });
  const config = logic ? logic.config : local;
  const [saved, markSaved] = useState(null);
  const [undo, setUndo] = useState([]);
  const [redo, setRedo] = useState([]);
  const write = logic ? logic.update : value => {
    setLocal(value);
    sourcePage?.update(value);
  };
  const setConfig = change => {
    const next = typeof change === 'function' ? change(config) : change;
    setUndo(list => [...list.slice(-39), config]);
    setRedo([]);
    write(next);
  };
  function history(back) {
    const stack = back ? undo : redo;
    if (!stack.length) return;
    (back ? setUndo : setRedo)(stack.slice(0, -1));
    (back ? setRedo : setUndo)(list => [...list, config]);
    if(Number.isInteger(selected)&&selected>=stack.at(-1).design.sections.length)select('sections');
    write(stack.at(-1));
    if (tab === 'json') setJsonText(JSON.stringify(stack.at(-1), null, 2));
  }
  const [tab, setTab] = useState('content');
  const [clipboard, setClipboard] = useState(null);
  const copied = designProject?.copyLayer ? designProject.layer : clipboard;
  const [copyMessage, setCopyMessage] = useState('');
  const [styleSource,chooseStyle]=useState('');
  const [viewport, setViewport] = useState('fit');
  const [layers, showLayers] = useState(()=>typeof window!=='object'||window.innerWidth>=1100);
  const [properties, showProperties] = useState(true);
  const [width, resize] = useState(338);
  const [selected, select] = useState('content');
  const root = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonMsg, setJsonMsg] = useState({ error: '', ok: '' });
  useEffect(() => {
    if (logic || sourcePage || !view?.ok) return;
    const ok = saveStudioDesign({config:siteConfigOf(config), script_hex:scriptHex, source});
    let current=true;
    queueMicrotask(() => { if(current)markSaved(ok); });
    return () => {current=false;};
  }, [logic, sourcePage, config, scriptHex, source, view?.ok]);
  function setPanel(id){
    if(id==='json'&&tab!=='json')setJsonText(JSON.stringify(siteConfigOf(config),null,2));
    setTab(id);
  }

  if (!view || !view.ok) {
    return (
      <section className="uis uis-empty" data-testid="ui-studio" aria-label="Interface studio">
        <p className="uis-kicker">Design UI</p>
        <h2 className="uis-h">Design the interface</h2>
        <p className="uis-note">{view && !view.ok ? view.error : 'Compile your covenant first. Its actions and fields become the page you design here.'}</p>
        <button type="button" className="uis-btn" data-testid="ui-studio-back" onClick={onBack}>Back to code</button>
      </section>
    );
  }

  const d = { ...defaultDesign(), ...config.design, style: { ...defaultDesign().style, ...(config.design?.style || {}) } };
  const set = (patch) => setConfig((c) => ({ ...c, ...patch }));
  const setD = (patch) => setConfig((c) => ({ ...c, design: { ...c.design, ...patch } }));
  const setStyle = (patch) => setD({ style: { ...d.style, ...patch } });
  const actions = view.model.actions;
  const setAct = (name, patch) => setD({ actions: { ...d.actions, [name]: { ...(d.actions[name] || {}), ...patch } } });
  const setFieldHint = (name, field, patch) => {
    const a = d.actions[name] || {};
    setAct(name, { fields: { ...(a.fields || {}), [field]: { ...((a.fields || {})[field] || {}), ...patch } } });
  };
  const editableActions=arrangeActions(actions.map(a=>({...a,hidden:false})),{
    actions:Object.fromEntries(Object.entries(d.actions).map(([k,v])=>[k,{...v,hidden:false}]))
  });
  const moveAct = (name, dir) => {
    const order=editableActions.map(({a})=>a.name);
    const i=order.indexOf(name), j=i+dir;
    if(!canMoveAction(editableActions,i,dir))return;
    [order[i], order[j]] = [order[j], order[i]];
    const next = { ...d.actions };
    order.forEach((n, k) => { next[n] = { ...(next[n] || {}), order: k }; });
    setD({ actions: next });
  };
  const setSec = (i, patch) => setD({ sections: d.sections.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
  function inspect(target) {
    select(target);
    showProperties(true);
    const section = Number.isInteger(target);
    setTab(section?'sections':target);
    if (window.innerWidth<1100) showLayers(false);
    requestAnimationFrame(()=>{
      const panel=root.current?.querySelector('.uis-controls');
      const detail=section?panel?.querySelector('[data-layer-index="'+target+'"]'):null;
      const input=detail?.querySelector('.uis-in')||detail?.querySelector('input')||panel?.querySelector('[role=tabpanel] input');
      if(!detail)panel?.querySelector('.uis-pane')?.scrollTo(0,0);
      (detail||panel)?.scrollIntoView({block:'nearest'});
      input?.focus({preventScroll:true});
    });
  }
  function selectCanvas(e){
    if (expanded || e.target.closest('button,a,input,summary,select,textarea')) return;
    if (e.target.closest('.ds-hero,.ds-footer')) inspect('content');
    const el = e.target.closest('[data-design-layer]');
    if(el) inspect(+el.dataset.designLayer);
  }
  const moveSec = (i, dir, keyboard=false) => {
    const j = i + dir; if (j < 0 || j >= d.sections.length) return;
    const next = [...d.sections]; next.splice(j,0,next.splice(i,1)[0]); setD({ sections: next });
    if(!keyboard)inspect(j);
    else{
      select(j);setPanel('sections');
      requestAnimationFrame(()=>root.current?.querySelectorAll('.uis-layer button:first-child')[j]?.focus());
    }
  };
  function duplicate(i){
    const sections=duplicateSection(d.sections,i);
    if(sections!==d.sections){setD({sections});inspect(i+1);}
  }
  function copySection(section) {
    (designProject?.copyLayer || setClipboard)(section);
    setCopyMessage(designProject ? 'Copied. Paste in this state or another state.' : 'Copied to the layer library.');
  }
  function pasteSection() {
    const sections = insertLayer(d.sections, copied);
    if (sections === d.sections) return;
    setD({sections});
    setCopyMessage('');
    inspect(d.sections.length);
  }
  const addSec = (type) => {
    if(d.sections.length>=12)return;
    const base = { type, on: true, title: (SECTION_TYPES.find(([id]) => id === type) || [])[1] || '' };
    if (type === 'columns' || type === 'tabs') {
      base.title = '';
      base.items = [{title:'',body:''},{title:'',body:''}];
      if(type==='columns')base.count=2;
    }
    else if (type==='schedule') {base.deadline='';base.title='';}
    else if (type === 'steps' || type === 'faq') base.items = [{ title: '', body: '' }];
    else if (type === 'notice' || type === 'info') base.body = '';
    else base.title = '';
    setD({ sections: [...d.sections, base] });inspect(d.sections.length);
  };
  const preset = presetOf(d.style.preset);
  const accent = d.style.accent || preset.accent;
  const sourceStyle=designProject?.styles?.find(x=>x.id===styleSource)||designProject?.styles?.[0];
  const readouts = view.model.readouts.map((r) => ({ ...r, label: (config.readout_labels || {})[r.name] || readoutFace(r.name, r.type, r.value).label || r.label }));
  const bytes = view.facts ? Math.floor(view.facts.redeemHex.length / 2) : 0;

  const preview = (
    <DesignedSite
      preview
      viewport={viewport}
      previewRedeem={view.facts?.redeemHex}
      previewStage={designProject?.stage || 'Before funding'}
      site={config}
      design={d}
      kicker={`${view.spec?.contract || view.name} on Kaspa`}
      chips={[{ label: 'Preview', value: designProject?.stage || 'Before funding' }]}
      statsNode={readouts.length ? <div className="cx-reads">{readouts.map((r) => <div key={r.name} className="cx-read"><span className="cx-read-k">{r.label}</span><span className="cx-read-v">{String(r.value).length > 24 ? `${String(r.value).slice(0, 10)}...${String(r.value).slice(-8)}` : String(r.value)}</span></div>)}</div> : null}
      actions={actions}
      emptyActions={logic && !actions.length ? 'No confirmed action mapping. Inspect the script in Logic.' : undefined}
      renderActionBody={(a, dd) => logic ? <div className="uis-real-path">
        <strong>Path {a.index + 1}, {a.label}</strong><p>{a.description}</p>
        <button type="button" className="uis-btn" onClick={() => logic.tryPath(a.index)}>Test this path</button>
      </div> : <PreviewBody a={a} d={dd} />}
      detailsNode={(
        <section className="cs-panel" aria-label="Details">
          <p className="cs-label">Details</p>
          {view.lines.length ? <div className="uis-lines">{view.lines.slice(0, 4).map((l) => <p key={l} className="cs-fine">{l}</p>)}</div> : null}
          <p className="cs-fine">{bytes > 0 ? bytes.toLocaleString('en-US') + ' script bytes.' : 'No script available.'}</p>
        </section>
      )}
    />
  );

  return (
    <section ref={root} data-layers={layers&&!expanded} data-properties={properties&&!expanded}
      style={{'--inspector':width+'px'}} className={`uis uis-desk${expanded ? ' uis-expanded' : ''}`} data-testid="ui-studio" aria-label="Interface studio">
      <div className="uis-head">
        {!logic && <div className="min-w-0">
          <h2 className="uis-h">Design UI</h2>
          <p className="uis-note">The actions come from your compiled contract.</p>
        </div>}
        <div className="uis-head-go">
          {!expanded&&<button type="button" className="uis-mini" aria-pressed={layers} onClick={()=>showLayers(!layers)}><PanelLeft size={15}/>Layers</button>}
          {!expanded&&<button type="button" className="uis-mini" aria-pressed={properties} onClick={()=>showProperties(!properties)}><PanelRight size={15}/>Properties</button>}
          <button type="button" className="uis-mini" aria-label="Undo design" title="Undo design" disabled={!undo.length} onClick={() => history(true)}><Undo2 size={16}/></button>
          <button type="button" className="uis-mini" aria-label="Redo design" title="Redo design" disabled={!redo.length} onClick={() => history(false)}><Redo2 size={16}/></button>
          {designProject ? <button type="button" aria-label={expanded?'Edit design':'Preview'} title={expanded?'Edit design':'Preview'} className="uis-mini uis-full" onClick={() => setExpanded(!expanded)}>{expanded ? <><Minimize size={15}/>Edit design</> : <><Maximize size={15}/>Preview</>}</button> : <>
            <button type="button" className="uis-btn uis-btn-ghost" data-testid="ui-studio-back" onClick={onBack}>Back to code</button>
            <button type="button" className="uis-btn" data-testid="ui-studio-next" onClick={onNext}>Review deployment</button>
          </>}
        </div>
      </div>
      <div className="uis-grid">
        {layers&&!expanded&&<DesignLayers sections={d.sections} add={addSec} move={moveSec} toggle={setSec} select={inspect} current={selected} pasted={copied} paste={pasteSection}/>}
        {properties&&!expanded&&<Divider width={width} resize={resize}/>}
        <div className="uis-controls" data-testid="ui-studio-controls">
          <div className="uis-tabs" role="tablist" aria-label="Design sections" onKeyDown={e=>{
            const i=TABS.findIndex(([id])=>id===tab);
            const next={Home:0,End:TABS.length-1,ArrowRight:(i+1)%TABS.length,ArrowLeft:(i+TABS.length-1)%TABS.length}[e.key];
            if(next===undefined)return;
            e.preventDefault();
            const button=e.currentTarget.children[next];button.focus();button.click();
          }}>
            {TABS.map(([id, l]) => <button key={id} type="button" role="tab" tabIndex={tab===id?0:-1} aria-selected={tab === id} data-testid={`uis-tab-${id}`} onClick={() => {setPanel(id);select(id);}}>{l}</button>)}
          </div>
          <div className="uis-pane" role="tabpanel">
            {tab === 'content' ? (
              <>
                <Field label="Interface title"><input className="uis-in" data-testid="uis-name" maxLength={80} value={config.name} onChange={(e) => set({ name: T(e.target.value, 80) })} /></Field>
                <Field label="Label above the title" hint={`Shown small above the title. Empty shows ${view.spec?.contract || view.name} on Kaspa.`}><input className="uis-in" data-testid="uis-eyebrow" maxLength={60} value={d.eyebrow} onChange={(e) => setD({ eyebrow: T(e.target.value, 60) })} /></Field>
                <Field label="Subtitle"><input className="uis-in" data-testid="uis-subtitle" maxLength={180} value={config.subtitle} placeholder="One line under the title" onChange={(e) => set({ subtitle: T(e.target.value, 180) })} /></Field>
                <Field label="Intro" hint="A blank line starts a new paragraph."><textarea className="uis-in" data-testid="uis-description" rows={4} maxLength={600} value={config.description} onChange={(e) => set({ description: T(e.target.value, 600) })} /></Field>
                <Field label="Footer"><input className="uis-in" data-testid="uis-footer" maxLength={240} value={d.footer} onChange={(e) => setD({ footer: T(e.target.value, 240) })} /></Field>
                <div className="uis-field"><span className="uis-label">Links</span>
                  {d.links.map((l, i) => (
                    <div key={i} className="uis-row">
                      <input className="uis-in" aria-label={`Link ${i + 1} label`} value={l.label} maxLength={40} onChange={(e) => setD({ links: d.links.map((x, k) => (k === i ? { ...x, label: T(e.target.value, 40) } : x)) })} />
                      <input className="uis-in" aria-label={`Link ${i + 1} address`} value={l.url} onChange={(e) => setD({ links: d.links.map((x, k) => (k === i ? { ...x, url: e.target.value } : x)) })} />
                      <button type="button" className="uis-mini" onClick={() => setD({ links: d.links.filter((_, k) => k !== i) })}>Remove</button>
                    </div>
                  ))}
                  <LinkAdder disabled={d.links.length >= 6} onAdd={(l) => setD({ links: [...d.links, l] })} />
                </div>
                {!logic && <label className="uis-check"><input type="checkbox" checked={config.listed} onChange={(e) => set({ listed: e.target.checked })} /> Show it in Explore once published</label>}
              </>
            ) : null}
            {tab === 'style' ? (
              <>
                {sourceStyle&&<div className="uis-field">
                  <label className="uis-label" htmlFor="uis-source-style">Reuse style from</label>
                  <div className="uis-style-copy">
                    <select id="uis-source-style" className="uis-in" value={sourceStyle.id} onChange={e=>chooseStyle(e.target.value)}>
                      {designProject.styles.map(({id,label})=><option key={id} value={id}>{label}</option>)}
                    </select>
                    <button className="uis-mini" type="button" onClick={()=>setD({style:{...sourceStyle.style}})}>Copy style</button>
                  </div>
                  <p className="uis-hint">Keeps this page’s content, sections and actions.</p>
                </div>}
                <div className="uis-field"><span className="uis-label">Page background</span>
                  <div className="uis-row">
                    <input type="color" className="uis-color" aria-label="Page background" value={d.style.background||preset.bg} onChange={e=>setStyle({background:e.target.value})}/>
                    <span className="cs-mono">{d.style.background||preset.bg}</span>
                    <button className="uis-mini" type="button" disabled={!d.style.background} onClick={()=>setStyle({background:undefined})}>Reset</button>
                  </div>
                </div>
                <div className="uis-field"><span className="uis-label">Accent colour</span>
                  <div className="uis-row">
                    <input type="color" className="uis-color" aria-label="Pick an accent colour" value={accent} onChange={(e) => setStyle({ accent: e.target.value })} />
                    <input className="uis-in cs-mono" data-testid="uis-accent" value={d.style.accent} placeholder={preset.accent} maxLength={7} onChange={(e) => setStyle({ accent: e.target.value })} />
                    <button type="button" className="uis-mini" onClick={() => setStyle({ accent: '' })}>Clear accent</button>
                  </div>
                </div>
                {d.style.background&&pagePalette(d.style).accent!==accent&&<p className="uis-hint">The accent has low contrast. This background uses {pagePalette(d.style).light?'black':'white'} for legibility.</p>}
                <Seg label="Layout" value={d.style.layout} options={LAYOUTS} onChange={(v) => setStyle({ layout: v })} testid="uis-layout" />
                <Seg label="Surface" value={d.style.surface} options={SURFACES} onChange={(v) => setStyle({ surface: v })} testid="uis-surface" />
                <Seg label="Typography" value={d.style.font} options={FONTS} onChange={(v) => setStyle({ font: v })} testid="uis-font" />
                {!d.style.background&&<Seg label="Live DAG backdrop" value={d.style.backdrop} options={BACKDROPS} onChange={(v) => setStyle({ backdrop: v })} testid="uis-backdrop" />}
                <Seg label="Heading alignment" value={d.style.align||''} options={[[ '', 'Auto' ],['start','Left'],['center','Center'],['end','Right']]} onChange={align=>setStyle({align})} testid="uis-align"/>
                <Seg label="Text alignment" value={d.style.textAlign||'start'} options={[['start','Start'],['center','Center'],['end','End']]} onChange={textAlign=>setStyle({textAlign})}/>
                <Field label="Heading weight">
                  <select className="uis-in" value={d.style.weight||''} onChange={e=>setStyle({weight:Number(e.target.value)||undefined})}>
                    <option value="">Default</option>
                    {Object.entries({400:'Regular',500:'Medium',600:'Semibold',700:'Bold',800:'Extra bold'}).map(([v,n])=>
                      <option key={v} value={v}>{n}, {v}</option>)}
                  </select>
                </Field>
                <Seg label="Entrance" value={d.style.motion||''} options={[['','None'],['fade','Fade'],['rise','Rise']]} onChange={motion=>setStyle({motion})} testid="uis-motion"/>
                {[
                  ['titleSize','Heading',22,96,48], ['phoneSize','Mobile heading',20,56,30],
                  ['bodySize','Body text',14,21,15], ['measure','Page width',480,1440,860],
                  ['phoneInset','Mobile padding',8,28,14],
                  ['gap','Section gap',8,64,22], ['inset','Panel padding',8,48,22], ['corners','Panel radius',0,32,18],
                ].map(([key,title,min,max,base])=><div key={key} className="uis-dimension">
                  <label>{title}<input type="range" min={min} max={max} value={d.style[key]??base} onChange={e=>setStyle({[key]:Number(e.target.value)})}/></label>
                  <button type="button" title={'Reset '+title} aria-label={'Reset '+title} disabled={d.style[key]==null} onClick={()=>setStyle({[key]:undefined})}>{d.style[key]!=null?d.style[key]+' px':'Auto'}</button>
                </div>)}
                <Seg label="Buttons" value={d.style.buttons} options={BUTTONS} onChange={(v) => setStyle({ buttons: v })} testid="uis-buttons" />
              </>
            ) : null}
            {tab === 'actions' ? (
              <>
                <p className="uis-hint">Each action is a spend path in your code. Rename it, explain it, mark one as the main action, hide or reorder the rest.</p>
                {editableActions.some(x=>x.d?.primary)&&<p className="uis-hint">The main action is pinned first. Clear Main action to move it.</p>}
                {actions.length ? editableActions.map(({ a },position) => {
                  const o = d.actions[a.name] || {};
                  return (
                    <div key={a.name} className="uis-card" data-testid={`uis-action-${a.name}`}>
                      <div className="uis-card-head">
                        <strong>{o.label || a.label}</strong>
                        <span className="uis-card-tools">
                          <button type="button" className="uis-mini" aria-label={`Move ${a.label} up`} disabled={!canMoveAction(editableActions,position,-1)} onClick={() => moveAct(a.name, -1)}>Up</button>
                          <button type="button" className="uis-mini" aria-label={`Move ${a.label} down`} disabled={!canMoveAction(editableActions,position,1)} onClick={() => moveAct(a.name, 1)}>Down</button>
                        </span>
                      </div>
                      {logic?.bindings?.[a.index]&&<div className="uis-binding" data-testid={'path-binding-'+a.index}>
                        <span>Path {a.index+1}, {a.label}</span>
                        <dl>{logic.bindings[a.index].map(([label,value],n)=><div key={n}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
                        <button type="button" className="uis-mini" onClick={()=>logic.tryPath(a.index)}>Test path {a.index+1}</button>
                      </div>}
                      <Field label="Button and heading"><input className="uis-in" data-testid={`uis-action-label-${a.name}`} maxLength={80} value={o.label || ''} placeholder={a.label} onChange={(e) => setAct(a.name, { label: T(e.target.value, 80) })} /></Field>
                      <Field label="What it does, in plain words"><textarea className="uis-in" rows={2} maxLength={400} data-testid={`uis-action-desc-${a.name}`} value={o.description || ''} onChange={(e) => setAct(a.name, { description: T(e.target.value, 400) })} /></Field>
                      <Field label="Open button text"><input className="uis-in" maxLength={40} value={o.button || ''} placeholder="Open" onChange={(e) => setAct(a.name, { button: T(e.target.value, 40) })} /></Field>
                      <div className="uis-row">
                        <label className="uis-check"><input type="checkbox" data-testid={`uis-action-primary-${a.name}`} checked={!!o.primary} onChange={(e) => setD({ actions: Object.fromEntries(Object.entries({ ...d.actions, [a.name]: { ...o } }).map(([k, v]) => [k, { ...v, primary: k === a.name ? e.target.checked : false }])) })} /> Main action</label>
                        <label className="uis-check"><input type="checkbox" data-testid={`uis-action-show-${a.name}`} checked={!o.hidden} onChange={(e) => setAct(a.name, { hidden: !e.target.checked })} /> Show on the page</label>
                      </div>
                      {a.args.filter((p) => p.control !== 'sig').map((p) => {
                        const h = (o.fields || {})[p.name] || {};
                        return (
                          <div key={p.name} className="uis-sub">
                            <span className="uis-label">Field {fieldLabel(p.name)}, {typeLabel(p.type)}</span>
                            <div className="uis-row uis-row-3">
                              <input className="uis-in" aria-label={`Label for ${fieldLabel(p.name)}`} maxLength={60} value={h.label || ''} placeholder={fieldLabel(p.name)} onChange={(e) => setFieldHint(a.name, p.name, { label: T(e.target.value, 60) })} />
                              <input className="uis-in" aria-label={`Placeholder for ${fieldLabel(p.name)}`} maxLength={120} value={h.placeholder || ''} placeholder="Placeholder" onChange={(e) => setFieldHint(a.name, p.name, { placeholder: T(e.target.value, 120) })} />
                              <input className="uis-in" aria-label={`Help for ${fieldLabel(p.name)}`} maxLength={200} value={h.help || ''} placeholder="Help text" onChange={(e) => setFieldHint(a.name, p.name, { help: T(e.target.value, 200) })} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                }) : <p className="uis-hint">{logic?'No typed path mapping is available. Review the script in Code.':'No compiled actions are available.'}</p>}
              </>
            ) : null}
            {tab === 'sections' ? (
              <>
                {copied && <div className="uis-row">
                  <button type="button" className="uis-mini" disabled={d.sections.length>=12} onClick={pasteSection}>Paste layer</button>
                  <span className="uis-hint" role="status">{d.sections.length>=12?'Remove a layer to make space.':copyMessage}</span>
                </div>}
                {Number.isInteger(selected)&&d.sections[selected]?
                  <div className="uis-layer-nav"><button type="button" className="uis-mini" onClick={()=>select('sections')}>All sections</button>
                    <span>Layer {selected+1} of {d.sections.length}</span></div>:
                  <p className="uis-hint">Select a layer to edit it. Notices stay above the main content.</p>}
                {d.sections.map((s, i) => Number.isInteger(selected)&&d.sections[selected]&&selected!==i?null:(
                  <div key={i} className="uis-card" data-layer-index={i} data-selected={selected===i} data-testid={`uis-section-${s.type}`}>
                    <div className="uis-card-head">
                      <label className="uis-check"><input type="checkbox" checked={s.on} data-testid={`uis-section-on-${i}`} onChange={(e) => setSec(i, { on: e.target.checked })} /> <strong>{(SECTION_TYPES.find(([id]) => id === s.type) || [])[1]}</strong></label>
                      <span className="uis-card-tools">
                        <button type="button" className="uis-mini" aria-label="Move section up" disabled={!i} onClick={() => moveSec(i, -1)}>Up</button>
                        <button type="button" className="uis-mini" aria-label="Move section down" disabled={i===d.sections.length-1} onClick={() => moveSec(i, 1)}>Down</button>
                        {ADDABLE.includes(s.type)&&<button type="button" className="uis-mini" onClick={()=>copySection(s)}>Copy layer</button>}
                        {ADDABLE.includes(s.type)&&<button type="button" className="uis-mini" disabled={d.sections.length>=12} onClick={()=>duplicate(i)}>Duplicate</button>}
                        {s.type !== 'actions' ? <button type="button" className="uis-mini" onClick={() => {select('sections');setD({ sections: d.sections.filter((_, k) => k !== i) });}}>Remove</button> : null}
                      </span>
                    </div>
                    {s.on ? (
                      <>
                        {s.type !== 'source' ? <Field label={['outputs','script','record'].includes(s.type)?'Creator note':'Heading'}><input className="uis-in" maxLength={80} value={s.title} onChange={(e) => setSec(i, { title: T(e.target.value, 80) })} /></Field> : null}
                        {s.type==='info' && combineText(d.sections,i)!==d.sections && <button type="button" className="uis-mini"
                          onClick={()=>{setD({sections:combineText(d.sections,i)});inspect(i);}}>Group with next text layer</button>}
                        {['tabs','columns'].includes(s.type) && <TextGroupControls section={s} change={patch=>setSec(i,patch)}
                          split={splitText(d.sections,i)===d.sections?null:()=>{setD({sections:splitText(d.sections,i)});inspect(i);}}/>}
                        {s.type==='schedule' && <Field label="Scheduled time in UTC" hint="Visitors see this time in their own time zone and in UTC. This clock cannot unlock funds.">
                          <input className="uis-in" type="datetime-local" step="60" aria-label="Scheduled time in UTC"
                            value={(s.deadline||'').slice(0,16)} onChange={e=>setSec(i,{deadline:e.target.value?e.target.value+'Z':''})}/>
                        </Field>}
                        {s.type==='info'&&!s.body?.trim()&&<p className="uis-hint">Add text to show this section in the preview.</p>}
                        {s.type==='outputs'&&<p className="uis-hint">A claimed page can show the exact KAS amount and outpoints at its checked address. No balance is simulated here.</p>}
                        {s.type==='script'&&<p className="uis-hint">Preview the local script hash. On a claimed page, Covex checks the redeem script against the reported address.</p>}
                        {s.type==='record'&&<p className="uis-hint">Shows one output recorded when the page was claimed. It cannot establish the current balance or confirm settlement.</p>}
                        {logic&&s.type==='stats'&&<p className="uis-hint">Shows the selected preview state. A live balance needs a verified output.</p>}
                        {logic&&s.type==='actions'&&<button type="button" className="uis-mini" onClick={()=>inspect('actions')}>Inspect action bindings</button>}
                        {s.type === 'stats' && readouts.length ? readouts.map((r) => (
                          <Field key={r.name} label={`Label for ${fieldLabel(r.name)}`}><input className="uis-in" maxLength={120} value={(config.readout_labels || {})[r.name] || ''} placeholder={r.label} onChange={(e) => set({ readout_labels: { ...(config.readout_labels || {}), [r.name]: T(e.target.value, 120) } })} /></Field>
                        )) : null}
                        {s.type === 'notice' ? <Seg label="Tone" value={s.tone || 'info'} options={[['info', 'Calm'], ['warn', 'Caution']]} onChange={(v) => setSec(i, { tone: v })} /> : null}
                        {s.type === 'info' || s.type === 'notice' ? <Field label="Text"><textarea className="uis-in" rows={3} maxLength={600} value={s.body || ''} onChange={(e) => setSec(i, { body: T(e.target.value, 600) })} /></Field> : null}
                        {s.type === 'steps' || s.type === 'faq' ? (
                          <>
                            {(s.items || []).map((it, k) => (
                              <div key={k} className="uis-sub">
                                <div className="uis-row">
                                  <input className="uis-in" aria-label={s.type === 'faq' ? `Question ${k + 1}` : `Step ${k + 1} title`} maxLength={120} value={it.title} placeholder={s.type === 'faq' ? 'Question' : 'Step title'} onChange={(e) => setSec(i, { items: s.items.map((x, n) => (n === k ? { ...x, title: T(e.target.value, 120) } : x)) })} />
                                  <button type="button" className="uis-mini" onClick={() => setSec(i, { items: s.items.filter((_, n) => n !== k) })}>Remove</button>
                                </div>
                                <textarea className="uis-in" rows={2} maxLength={600} aria-label={s.type === 'faq' ? `Answer ${k + 1}` : `Step ${k + 1} text`} value={it.body} placeholder={s.type === 'faq' ? 'Answer' : 'What happens'} onChange={(e) => setSec(i, { items: s.items.map((x, n) => (n === k ? { ...x, body: T(e.target.value, 600) } : x)) })} />
                              </div>
                            ))}
                            {(s.items || []).length < 10 ? <button type="button" className="uis-mini" onClick={() => setSec(i, { items: [...(s.items || []), { title: '', body: '' }] })}>{s.type === 'faq' ? 'Add a question' : 'Add a step'}</button> : null}
                          </>
                        ) : null}
                        {s.type === 'source' ? <p className="uis-hint">{logic?'Shows draft rules and available script size. No published source or funding proof is available here.':'Shows covenant details available to this page.'}</p> : null}
                      </>
                    ) : null}
                  </div>
                ))}
                {d.sections.length < 12 ? (
                  <div className="uis-row uis-add">
                    <span className="uis-label">Add a section</span>
                    {ADDABLE.map((t) => <button key={t} type="button" className="uis-mini" data-testid={`uis-add-${t}`} onClick={() => addSec(t)}>{(SECTION_TYPES.find(([id]) => id === t) || [])[1]}</button>)}
                  </div>
                ) : null}
              </>
            ) : null}
            {tab === 'json' ? (
              <>
                <p className="uis-hint">Edit the public presentation for this view. Applying JSON replaces its current design. Use public text and HTTPS links only.</p>
                <textarea className="uis-in uis-json cs-mono" data-testid="uis-json" rows={18} spellCheck={false} value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
                <div className="uis-row">
                  <button type="button" className="uis-btn" data-testid="uis-json-apply" onClick={() => { try { const c = parseSiteConfig(jsonText); setConfig(c); setJsonText(JSON.stringify(c, null, 2)); setJsonMsg({ error: '', ok: 'Applied. Anything unknown was left out.' }); } catch (e) { setJsonMsg({ error: String(e.message || e), ok: '' }); } }}>Apply JSON</button>
                  <button type="button" className="uis-btn uis-btn-ghost" data-testid="uis-json-copy" onClick={() => { if (!navigator.clipboard) { setJsonMsg({ error: 'Select and copy the JSON above.' }); return; } navigator.clipboard.writeText(jsonText).then(() => setJsonMsg({ ok: 'Copied.' })).catch(() => setJsonMsg({ error: 'Select and copy the JSON above.' })); }}>Copy JSON</button>
                  <button type="button" className="uis-btn uis-btn-ghost" data-testid="uis-json-reset" onClick={() => { const c = initialConfig(view); setConfig(c); setJsonText(JSON.stringify(c, null, 2)); setJsonMsg({ error: '', ok: 'Back to the starting design.' }); }}>Reset to defaults</button>
                </div>
                {jsonMsg.error ? <p className="uis-err" role="alert">{jsonMsg.error}</p> : null}
                {jsonMsg.ok ? <p className="uis-hint" role="status">{jsonMsg.ok}</p> : null}
              </>
            ) : null}
          </div>
        </div>
        <DesignPreview viewport={viewport} setViewport={setViewport} stage={designProject?.stage}
          expanded={expanded} expand={()=>setExpanded(x=>!x)} selectCanvas={selectCanvas}>
          {preview}
        </DesignPreview>
      </div>
      {!logic && <div className="uis-foot">
        <button type="button" className="uis-btn uis-btn-ghost" onClick={onBack}>Back to code</button>
        <span className="uis-note">{sourcePage ? 'This design stays with the current source file in this tab.' : saved === false ? 'Storage unavailable. Copy the JSON before leaving.' : 'After funding, claim the covenant to review and publish its interface.'}</span>
        {onNext&&<button type="button" className="uis-btn" data-testid="ui-studio-next-foot" onClick={onNext}>Review deployment</button>}
      </div>}
    </section>
  );
}

function LinkAdder({ onAdd, disabled }) {
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const add = () => {
    let u;
    try { const x = new URL(url.trim()); u = x.protocol === 'https:' ? x.toString() : ''; } catch { u = ''; }
    if (!label.trim() || !u) { setErr('Give a label and an https address.'); return; }
    onAdd({ label: cleanText(label, 40).trim(), url: u }); setLabel(''); setUrl(''); setErr('');
  };
  if (disabled) return <span className="uis-hint">Six links at most.</span>;
  return (
    <>
      <div className="uis-row">
        <input className="uis-in" data-testid="uis-link-label" placeholder="Label, such as Docs" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
        <input className="uis-in" data-testid="uis-link-url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button type="button" className="uis-mini" data-testid="uis-link-add" onClick={add}>Add link</button>
      </div>
      {err ? <span className="uis-err">{err}</span> : null}
    </>
  );
}
