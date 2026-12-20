import { useLayoutEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../lib/copy.js';
import { diagnostic } from '../lib/nativeInspection.js';
import { opcodeLesson, witnessText } from '../lib/opcodeLessons.js';

function Sample({ label, text, offset }) {
  const [notice, setNotice] = useState('');
  const at = offset * 2;
  return <div className="op-sample">
    <div><strong>{label}</strong>
      <button type="button" aria-label={'Copy ' + label} onClick={async () => {
        setNotice((await copyToClipboard(text)) ? 'Copied' : 'Select the text to copy it.');
      }}>Copy</button>
    </div>
    <pre tabIndex={0} aria-label={label}>{Number.isInteger(offset)
      ? <>{text.slice(0, at)}<mark>{text.slice(at, at + 2)}</mark>{text.slice(at + 2)}</>
      : text}</pre>
    <span role="status">{notice}</span>
  </div>;
}

function Context({ binding, raw = false }) {
  return <p>{binding
    ? 'Native v1 only. Input 0 binds output 0 to the same ID (32 bytes of 0x12). The successor redeem script is 51.'
    : 'Native v0. One P2SH input pays back to the same lock.'}{' '}
    100,000,000 sompi in, {binding || raw ? '90,000,000' : '99,000,000'} out.
    Lock time and sequence are zero.</p>;
}

function Pair({ example, byte }) {
  const offset = example.anchors[byte];
  return <>
    <p>{example.actor
      ? 'argentc 0.1.0 → SilverScript → native hold(). Initial integer 0. This v0 case checks for zero authorized outputs. Other entries and actor transitions are outside this example.'
      : (example.initial ? 'Constructor argument 0. ' : 'Empty constructor. ') + 'Use entry test().'}</p>
    {example.actor && <Sample label="Argent source" text={example.original} />}
    <Sample label="SilverScript source" text={example.source} />
    <p>{example.binding ? 'Emitted' : 'Active on the accepting path'} at byte {offset} (zero-based). The compiler also inserts dispatch and stack instructions.</p>
    <Sample label="Redeem hex" text={example.redeem} offset={offset} />
    <Context binding={example.binding} />
    <p>Witness items in push order, selector last. A dash means one empty item.</p>
    <Sample label="Accepted witness" text={witnessText(example.yes)} />
    <Sample label={'Rejected witness · ' + example.error} text={witnessText(example.no)} />
    <p>{diagnostic(example.error)?.detail}</p>
  </>;
}

function Silver({ row, lesson }) {
  const { silver, emitted, alternative, support } = lesson;
  if (silver) return <Pair example={silver} byte={row.byte} />;
  if (emitted) return <>
    <strong>Compiled only</strong>
    <p>The compiler emitted this instruction at byte {emitted.offset}. No successful execution of this source was checked.</p>
    <p>{row.byte === 0xa6 ? 'No proof was generated or verified. Studio refuses proof programs.'
      : row.byte === 0xd4 ? 'The sample block is a placeholder. Execution needs selected-chain context.'
        : 'No signature was supplied to this example.'}</p>
    <Sample label="SilverScript source" text={emitted.source} />
    <Sample label="Redeem hex" text={emitted.redeem} offset={emitted.offset} />
  </>;
  if (alternative) return <>
    <strong>Different instructions</strong>
    <p>This source illustrates a related condition using {alternative.uses.join(', ')}. It has no matching replay pair here. Check its assumptions before adapting it.</p>
    <Sample label="Alternative source" text={alternative.source} />
  </>;
  return <p>{row.fixtures.build.length || row.fixtures.studio.length
    ? 'Seen in compiled output, without a passing example for this instruction.'
    : 'No matching SilverScript example in the checked set.'} {support.simulation}</p>;
}

function Argent({ row, lesson }) {
  const [chosen, setChosen] = useState(0);
  const items = lesson.argent;
  if (!items.length) return <p>{row.fixtures.argent.length
    ? 'Present in the generated actor code, outside the active hold path.'
    : 'No matching instruction in the three checked actor outputs.'} Argent coverage is limited to Account, Counter and Target.</p>;
  return <>
    {items.length > 1 && <select aria-label="Example actor" value={chosen} onChange={event => setChosen(Number(event.target.value))}>
      {items.map((item, index) => <option key={item.actor} value={index}>{item.actor}</option>)}
    </select>}
    <Pair key={items[chosen].id} example={items[chosen]} byte={row.byte} />
  </>;
}

export default function OpcodeExamples({ row }) {
  const [view, setView] = useState('native');
  const lesson = opcodeLesson(row);
  const { raw, silver, emitted, argent, support } = lesson;
  const panel = useRef(null);
  useLayoutEffect(() => {
    const catalog = panel.current.closest('.opcode-catalog');
    if (!catalog || catalog.scrollHeight <= catalog.clientHeight) return;
    const start = panel.current.parentElement.getBoundingClientRect().top;
    catalog.scrollTop += start - catalog.getBoundingClientRect().top - 4;
  }, []);
  return <div className="op-examples" ref={panel}>
    <select aria-label="Opcode example" value={view} onChange={event => setView(event.target.value)}>
      <option value="native">Raw · {raw.title}</option>
      <option value="silver">SilverScript · {silver ? 'replayed' : emitted ? 'compile only' : lesson.alternative ? 'alternative' : 'limits'}</option>
      <option value="argent">Argent · {argent.length ? 'hold replayed' : 'limits'}</option>
      <option value="limits">Visual, wallet and relay</option>
    </select>
    {view === 'native' && <>
      <p>{raw.note}</p>
      <Sample label="Accepted script" text={raw.yes} />
      <Sample label={'Rejected script · ' + raw.error} text={raw.no} />
      <p>{diagnostic(raw.error)?.detail}</p>
      <Context binding={raw.mode === 'covenant'} raw />
      <p>No extra witness items. These native probes can include bytes the editor blocks.</p>
    </>}
    {view === 'silver' && <Silver row={row} lesson={lesson} />}
    {view === 'argent' && <Argent row={row} lesson={lesson} />}
    {view === 'limits' && <>
      <p><strong>Visual fixtures</strong> · {row.fixtures.visual.join(', ') || 'No example recorded'}</p>
      <p>{support.simulation}</p>
      <p>{support.wallet} {support.relay}</p>
      <p>{support.recovery}</p>
    </>}
    <p className="op-lab-note">Offline fixtures · VM {lesson.version}. No funding, broadcast or relay check.</p>
    <button className="op-back" type="button" onClick={() => {
      const catalog = panel.current.closest('.opcode-catalog');
      catalog.scrollTop = 0;
      catalog.querySelector('input[type="search"]').focus();
    }}>Back to opcode search</button>
  </div>;
}
