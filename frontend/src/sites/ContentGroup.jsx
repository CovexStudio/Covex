import { useEffect, useId, useState } from 'react';
import { remainingTime } from '../lib/siteDesign.js';

function Schedule({deadline}) {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    let timer;
    function tick() {
      clearTimeout(timer);
      if (document.hidden || !deadline) return;
      const t = Date.now();
      update(t);
      const left = Date.parse(deadline) - t;
      if (left > 0) timer = setTimeout(tick, Math.min(left, 60000 - t % 60000 + 10));
    }
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [deadline]);
  const utc = deadline.replace('T', ' ').replace('Z', ' UTC');
  const local = new Intl.DateTimeFormat(undefined, {
    day:'numeric', month:'short', year:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short',
  }).format(new Date(deadline));
  return <div className="ds-schedule">
    <strong>{remainingTime(deadline, now)}</strong>
    <time dateTime={deadline}>{local} · {utc}</time>
    <span>Creator’s schedule only. Check the covenant for spending conditions.</span>
  </div>;
}

function Tabs({items, title}) {
  const id = useId();
  const [selected, select] = useState(0);
  const current = Math.min(selected, items.length - 1);
  function move(e) {
    const next = {
      ArrowRight:(current + 1) % items.length, ArrowLeft:(current + items.length - 1) % items.length,
      Home:0, End:items.length - 1,
    }[e.key];
    if (!Number.isInteger(next)) return;
    e.preventDefault();
    select(next);
    e.currentTarget.children[next].focus();
  }
  return <>
    <div className="ds-group-tabs" role="tablist" aria-label={title || 'More information'} onKeyDown={move}>
      {items.map((item, i) => <button key={i} id={id+'-tab-'+i} type="button" role="tab"
        aria-controls={id+'-panel-'+i} aria-selected={current === i} tabIndex={current === i ? 0 : -1}
        onClick={() => select(i)}>{item.title || 'Tab '+(i+1)}</button>)}
    </div>
    {items.map(({body},i) => <div key={i} role="tabpanel" className="ds-group-copy" id={id+'-panel-'+i}
      aria-labelledby={id+'-tab-'+i} tabIndex={0} hidden={i!==current}>{body}</div>)}
  </>;
}

export default function ContentGroup({section, heading, index, preview}) {
  // Published views and the preview use the same normalized, text-only data.
  const {type, title, items, count, compact, align, deadline} = section;
  const empty = type === 'schedule' ? !deadline : !items.length;
  if (empty && !preview) return null;
  return <section className="ds-panel ds-group" data-design-layer={preview ? index : undefined}
    aria-label={title || (type === 'schedule' ? 'Creator schedule' : 'More information')}
    data-testid={'ds-'+type}>
    {heading}
    {empty ? <p className="ds-muted">{type === 'schedule' ? 'Set a time in Properties to preview the countdown.' :
      'Add text in Properties to preview this group.'}</p> :
      type === 'schedule' ? <Schedule deadline={deadline}/> :
      type === 'tabs' ? <Tabs title={title} items={items}/> :
      <div className="ds-columns" style={{'--column-count':Math.min(items.length, count),
        '--compact-count': Math.min(items.length, compact || 1), textAlign:align || 'start'}}>
        {items.map((item,i) => <div key={i}>
          {item.title && <h3>{item.title}</h3>}
          {item.body && <div className="ds-group-copy">{item.body}</div>}
        </div>)}
      </div>}
  </section>;
}
