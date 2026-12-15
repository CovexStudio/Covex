import { StreamLanguage } from '@codemirror/language';

export const SIL = 'covenant.sil';
export const plainName = (n) => { const s = String(n || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim().toLowerCase(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };
const SRC = /\.(tsx?|jsx)\.txt$/i;

export const isTsSource = (p) => SRC.test(String(p || ''));
export const shown = (p) => String(p || '').replace(SRC, '.$1');
export const stored = (p) => (/\.(tsx?|jsx)$/i.test(String(p || '')) ? String(p) + '.txt' : String(p || ''));
export const outOf = (p) => String(p || '').replace(SRC, '.js');

const H = 'const h=(t,p,...c)=>{if(typeof t==="function")return t({...(p||{}),children:c});const e=t===Fragment?document.createDocumentFragment():document.createElement(t);for(const[k,v]of Object.entries(p||{})){if(k.startsWith("on")&&typeof v==="function")e.addEventListener(k.slice(2).toLowerCase(),v);else if(k==="className")e.setAttribute("class",v);else if(k==="style"&&typeof v==="object")Object.assign(e.style,v);else if(v!==false&&v!=null)e.setAttribute(k,v===true?"":v);}const add=(x)=>{if(x==null||x===false)return;if(Array.isArray(x))x.forEach(add);else e.append(x instanceof Node?x:String(x));};c.forEach(add);return e;};const Fragment=Symbol("f");\n';

export async function transpile(p, text) {
  const { transform } = await import('sucrase');
  const ext = shown(p).split('.').pop().toLowerCase();
  const transforms = ext === 'ts' ? ['typescript'] : ext === 'tsx' ? ['typescript', 'jsx'] : ['jsx'];
  const out = transform(String(text || ''), { transforms, jsxPragma: 'h', jsxFragmentPragma: 'Fragment', production: true, disableESTransforms: true }).code;
  return (transforms.includes('jsx') && /\bh\(/.test(out) ? H : '') + out;
}

const word = (list) => new Set(list.split(' '));

function cLike({ keywords, types, builtins }) {
  return StreamLanguage.define({
    token(stream, st) {
      if (st.block) { if (stream.match(/.*?\*\//)) st.block = false; else stream.skipToEnd(); return 'comment'; }
      if (stream.eatSpace()) return null;
      if (stream.match('//')) { stream.skipToEnd(); return 'comment'; }
      if (stream.match('/*')) { st.block = true; return 'comment'; }
      if (stream.match(/^#\s*\w+/)) return 'meta';
      if (stream.match(/^#\[[^\]]*\]/)) return 'meta';
      if (stream.match(/^0x[0-9a-f]+/i) || stream.match(/^\d+(\.\d+)?([eE][+-]?\d+)?[uf]?/)) return 'number';
      if (stream.match(/^"([^"\\]|\\.)*"?/)) return 'string';
      const m = stream.match(/^[A-Za-z_]\w*/);
      if (m) { const w = m[0]; if (keywords.has(w)) return 'keyword'; if (types.has(w)) return 'typeName'; if (builtins.has(w)) return 'atom'; if (stream.peek() === '(') return 'propertyName'; return 'variableName'; }
      if (stream.match(/^[+\-*/%=<>!&|^~?:]+/)) return 'operator';
      stream.next();
      return null;
    },
    startState: () => ({ block: false }),
    languageData: { commentTokens: { line: '//', block: { open: '/*', close: '*/' } } },
  });
}

export const glsl = () => cLike({
  keywords: word('if else for while do return break continue discard uniform varying attribute in out inout const precision highp mediump lowp struct layout fn let var loop switch case default'),
  types: word('void bool int uint float double vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 sampler2D samplerCube f32 i32 u32 vec2f vec3f vec4f'),
  builtins: word('gl_Position gl_FragColor gl_FragCoord texture texture2D mix smoothstep step clamp sin cos fract floor dot cross normalize length abs pow exp min max'),
});

export const silver = () => cLike({
  keywords: word('contract entry function require if else for return true false struct new this'),
  types: word('int bool byte string pubkey sig datasig bytes State'),
  builtins: word('tx checkSig checkMultiSig checkDataSig validateOutputState validateOutputStateWithTemplate readInputState readInputStateWithTemplate OpInputCovenantId OpCovInputCount OpCovInputIdx OpAuthOutputCount activeInputIndex blake2b sha256'),
});
