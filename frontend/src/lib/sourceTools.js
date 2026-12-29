import { opcodeLibrary } from './opcodeChoices.js';
import { decodeKaspaScript, isRawRedeemHex, resolveKaspaScript } from './opcodeScript.js';
import { opcodeReadiness } from './opcodePolicy.js';
import { normalizeScriptHex, scriptDefect } from './kaspaScript.js';
import { instructionLocations } from './nativeInspection.js';

// Suggestions are a small, documented subset. Never infer semantics from
// arbitrary identifiers in the file, comments, or a generated actor script.
const shared = {
  entry: 'A callable spending path. Its arguments are supplied at spend time.',
  require: 'Reject this path if the condition is false.',
  int: 'An integer value.',
  bool: 'A Boolean value.',
  true: 'Boolean true.',
  false: 'Boolean false.',
  return: 'Return a result from a function.',
};
const reference = {
  silver: {
    ...shared,
    contract: 'Declare the contract. Supply constructor values before compiling.',
    function: 'A helper called from within this contract.',
    if: 'Execute a branch when its condition is true.',
    else: 'Execute the alternative branch.',
    pubkey: 'A public key. Never enter private keys in source.',
    sig: 'A transaction signature supplied by the signer.',
    byte: 'A byte. Use byte[32] for exactly 32 bytes.',
    checkSig: 'checkSig(signature, publicKey) checks a transaction signature. Require its result.',
    'this.activeInputIndex': 'Index of the input currently executing the script.',
    'this.ageDaa': 'Relative lock expressed in DAA units. This is not a wall clock.',
    'tx.daa': 'Absolute DAA lock. Compare against a DAA threshold, not a calendar date.',
    'tx.outputs.length': 'Number of transaction outputs.',
  },
  argent: {
    ...shared,
    app: 'List the actors in the application.',
    actor: 'Defines an actor. Compile to inspect its generated SilverScript.',
    owns: 'Specifies the type of state held by an actor.',
    state: 'Declare a record of state fields or read the state of a consumed actor.',
    fn: 'Declare an Argent helper function.',
    consumes: 'Name the actors consumed by this entry.',
    emits: 'Describe the successor actors emitted by this entry.',
    become: 'Construct a successor actor with the specified state.',
    none: 'Used with emits when the entry emits no successor.',
  },
};
const pairs = { '(':')', '{':'}', '[':']' };
const excluded = /\/\/[^\n]*|;;[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*(?:"|(?=\n|$))|'(?:\\.|[^'\\\n])*(?:'|(?=\n|$))/g;
const rawExcluded = /\/\/[^\n]*|#[^\n]*|<[^>\n]*(?:>|(?=\n|$))|"(?:\\.|[^"\\\n])*(?:"|(?=\n|$))|'(?:\\.|[^'\\\n])*(?:'|(?=\n|$))/g;
const lineAt = (text, at) => text.slice(0,at).split('\n').length;

function scan(source, language, cursor) {
  let hidden = false, issue;
  const text = source.replace(language === 'script' ? rawExcluded : excluded, (part, at) => {
    const end = part.startsWith('/*') ? '*/' : part[0] === '<' ? '>' : /^["']/.test(part) ? part[0] : '';
    const open = !end || part.length < end.length * 2 || !part.endsWith(end);
    if (cursor > at && (cursor < at + part.length || (cursor === at + part.length && open))) hidden = true;
    if (end && open && !issue) issue = { at, reason: 'Missing ' + end };
    return part.replace(/[^\n]/g, ' ');
  });
  const stack = [], matches = new Map();
  for (const token of text.matchAll(/[()[\]{}]/g)) {
    if (pairs[token[0]]) stack.push(token);
    else {
      const entry = stack.pop();
      if (!entry || pairs[entry[0]] !== token[0]) {
        issue ??= {at:token.index, reason:'Unexpected ' + token[0]};
        break;
      }
      matches.set(entry.index, token.index);
      matches.set(token.index, entry.index);
    }
  }
  if (stack.length && !issue) issue = {at:stack.at(-1).index, reason:'Missing ' + pairs[stack.at(-1)[0]]};
  return { text, matches, hidden, issue };
}

export function partner(source, at, language = 'silver') {
  return scan(source, language).matches.get(at) ?? -1;
}

// Exact locations in the textarea's LF representation. Only declarations with
// a recognisable header make the outline. Parameters are local to the header's
// own balanced body; unresolved or duplicate names keep all candidate links.
export function declarations(source, language) {
  if (language === 'script') return [];
  const { text, matches } = scan(source, language);
  const pattern = language === 'argent'
    ? /\b(app|actor|state|entry|fn)\s+([A-Za-z_]\w*)\s*(?=[({]|owns\b)/g
    : /\b(contract|function|struct|entry)\s+([A-Za-z_]\w*)\s*(?=[({])/g;
  const rows = [];
  let line=1, cursor=0;
  function location(at) {
    while (cursor<at) if (text[cursor++]==='\n') line++;
    return line;
  }
  for (const token of text.matchAll(pattern)) {
    const [, kind, name] = token;
    const start = token.index + token[0].indexOf(name, kind.length);
    const open = token.index + token[0].length;
    const close = text[open] === '(' ? matches.get(open) : null;
    // Ignore nested declarations in malformed parameter lists. Limit the
    // displayed signature so one long input cannot dominate the outline.
    if (close != null) pattern.lastIndex=close+1;
    const stop = close != null ? close+1 : start+name.length;
    const signature = text.slice(start,Math.min(start+120,stop)).replace(/\s+/g,' ')+(stop>start+120?'…':'');
    rows.push({kind,name,start,end:start + name.length,line:location(start),signature});
    if (close == null) continue;
    const body = text.indexOf('{',close);
    if (body < 0 || !matches.has(body) || !/^\s*(?:(?:->|:)\s*\w+\s*)?$/.test(text.slice(close+1,body))) continue;
    for (const arg of text.slice(open+1,close).matchAll(/(?:^|,)\s*([A-Za-z_]\w*(?:\s*\[\s*\w*\s*\])*)\s+([A-Za-z_]\w*)\s*(?=,|$)/g)) {
      const [, type, name] = arg;
      const start = open+1+arg.index+arg[0].lastIndexOf(name);
      rows.push({kind:'parameter',name,start,end:start+name.length,line:location(start),
        signature:type+' '+name, scope:[open,matches.get(body)]});
    }
  }
  return rows;
}

function visible(source,language,at) {
  return declarations(source,language).filter(row => !row.scope || row.scope[0] < at && at < row.scope[1]);
}

function wordAt(text, at) {
  const prefix = text.slice(0,at).match(/[\w.]+$/)?.[0] || '';
  const after = text.slice(at).match(/^[\w.]*/)[0];
  return {prefix,word:prefix+after,start:at-prefix.length,end:at+after.length};
}

export function completions(source, language, at) {
  if (scan(source,language,at).hidden) return [];
  const {prefix,word,start,end} = wordAt(source,at);
  if (!prefix && word || /^\d/.test(prefix)) return [];
  const raw = language === 'script';
  if (raw && (isRawRedeemHex(source) || start > 0 && !/[\s,]/.test(source[start-1]))) return [];
  const normalize = value => raw ? value.toLowerCase().replace(/^op_?/, '') : value.toLowerCase();
  const names = raw
    ? opcodeLibrary.filter(r=>r.fragment && opcodeReadiness(r.byte,'author').allowed && r.gate!=='Trap' && (!r.byte || r.byte>0x4e)).map(r=>r.name)
    : [...visible(source,language,at).map(r=>r.name), ...Object.keys(reference[language])];
  const query = normalize(prefix);
  return [...new Set(names)].filter(name => name!==word && normalize(name).startsWith(query))
    .slice(0,8).map(name=>({name,start,end}));
}

function decodeRaw(source) {
  const raw = isRawRedeemHex(source);
  const {hex,error} = raw ? {hex:normalizeScriptHex(source)} : decodeKaspaScript(source);
  if (!hex) return {locations:[], issue:error || 'Write an instruction first.'};
  const locations = instructionLocations(hex,{opaque:true,redeem:hex},source);
  const issue = scriptDefect(hex);
  return {locations, hex, raw, issue};
}

export function disassembly(source, at) {
  const {locations, hex, raw, issue} = decodeRaw(source);
  if (!locations.length || locations.some(row=>row.start == null)) {
    return {note:issue || 'Cannot match every instruction to this source.'};
  }
  const links=locations.map(row=>{
    const bytes=hex.slice(2*row.offset,2*(row.offset+row.length));
    const display=bytes.length<=16 ? bytes : bytes.slice(0,12)+'… ('+row.length+' bytes)';
    return {...row,label:row.offset+', '+row.name+', '+display};
  });
  const selected=locations.findIndex(row=>row.end>at);
  const note=(raw ? 'Hex' : 'Assembly')+', '+hex.length/2+' bytes. Select an instruction by byte offset.';
  return {note:(issue ? issue+' ' : '') + note,links,page:Math.floor((selected<0?links.length-1:selected)/8)};
}

export function inspectSource(source, language, at) {
  if (language === 'script') {
    const {locations, hex, raw, issue} = decodeRaw(source);
    const row = locations.find(r=>r.start<=at && at<r.end) || locations.find(r=>r.end===at);
    if (!row) return {note:issue || 'Place the caret on an instruction. Only exact source matches can be inspected.'};
    const bytes = hex.slice(row.offset*2,(row.offset+row.length)*2);
    return {note:(issue ? issue+' ' : '') + (raw ? 'Hex' : 'Assembly')+', '+row.name+', byte offset '+row.offset+', '+row.effect+', '+row.meaning,
      links:[{...row,label:'Select instruction'}], bytes};
  }
  const state = scan(source, language, at);
  if (state.hidden) return {note:'Place the caret on a name outside comments and strings.'};
  const {word} = wordAt(state.text, at);
  const links = visible(source,language,at).filter(r=>r.name===word);
  const note = Object.hasOwn(reference[language], word) ? reference[language][word]
    : links.length ? 'Matching declarations' : 'No documented name or matching declaration here.';
  return {note, links};
}

export function reindent(source,language) {
  const {text,issue} = scan(source,language);
  if (issue) return {error:issue.reason+' near line '+lineAt(source,issue.at)+'.', at:issue.at};
  const lines = source.split('\n');
  const raw = language==='script';
  const original = raw && resolveKaspaScript(source);
  if (raw && (!original.ok || isRawRedeemHex(source))) return {error:'Use complete assembly for indentation. Hex stays unchanged.'};
  let depth = 0;
  const formatted = text.split('\n').map((line,i)=>{
    const original = lines[i];
    // Preserve all comments and literal-only lines, including multiline text.
    if (!line.trim() || /^\s*(?:\/\*|["'])/.test(original)) return original;
    const head = raw ? /^(?:OP_?)?(?:ELSE|ENDIF)\b/i.test(line.trim()) : line.trimStart().startsWith('}');
    const prefix = ' '.repeat(Math.min(128,Math.max(0,depth-Number(head))*(language==='argent'?4:2)));
    if (raw) {
      for (const op of line.matchAll(/\b(?:OP_?)?(NOTIF|IF|ENDIF)\b/gi)) depth += op[1].toUpperCase()==='ENDIF'?-1:1;
    } else for (const brace of line.match(/[{}]/g)||[]) depth+=brace==='{'?1:-1;
    return prefix+original.replace(/^[ \t]+/,'');
  }).join('\n');
  if (raw && (depth!==0 || resolveKaspaScript(formatted).hex !== original.hex)) return {error:'Check the branches before formatting.'};
  return {text:formatted};
}
