import { newTest, kasText } from '../../lib/platform/testBench.js';

export const HELP = [
  'Type JavaScript to run it in your preview, with your page, its DOM and Covex. Use await freely.',
  'help                 this list',
  'pages                the pages of your app and their links',
  'open <page>          show a page in the preview, for example open rules',
  'run <file.js>        run one of your files in the preview again',
  'compile              compile your SilverScript and list its entries',
  'test <entry> ...     run an entry on the Kaspa engine without sending anything.',
  '                     Arguments are name=value. A signature is key:alice, a key is key:alice.',
  '                     input=1.5 sets the coin in KAS, out=1.49 the value that stays in the covenant,',
  '                     locktime=<DAA score>, expect=refuse when the spend must fail.',
  'sim                  what the preview simulates now',
  'sim daa <score>      the preview answers Covex.chain.tip() with this DAA score',
  'sim wallet <address> the preview answers as if this kaspa: address is connected (none to clear)',
  'sim emit <name> <json>  sends a host event to your page, as Covex does when a wallet changes',
  'sim off              back to the real chain tip and wallet',
  'clear                empty the terminal',
  'ls                   every file in the project',
  'cat <file>           print a file',
  'new <file>           add a file, for example new app.tsx',
  'source               open covenant.sil, the SilverScript of this covenant',
  'build                compile covenant.sil with the Build compiler',
  'state                the state fields of the coin on chain now',
  'coin                 the coin this covenant holds now',
  'paths                what each spend path leaves, and warnings',
  'checks               run the page checks',
  'go <tool>            open a tool: files, design, style, covenant, tx, sim, steps, data, sdk, versions, deploy',
  'design <tool>        open a design tool: direction, color, type, layout, blocks, motion, scene, sound, check',
  'preview <screen>     phone, tablet, desktop, tv or all; add fit, 50 or 100, and turn',
  'inspect <selector>   size, box and styles of an element in your preview',
  'reload | save | format | export   the same as the buttons',
  'deploy               open Deploy; signing always happens in Covex Wallet',
  'TypeScript and JSX files build to JavaScript in your browser. Nothing runs on a server.',
];

/** Splits a line into words; "quoted words" and 'quoted words' stay together. */
export function words(line) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(line || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const COMMANDS = new Set(['help', 'pages', 'open', 'run', 'compile', 'test', 'sim', 'clear', 'ls', 'cat', 'new', 'source', 'build', 'state', 'coin', 'paths', 'checks', 'go', 'design', 'preview', 'inspect', 'reload', 'save', 'format', 'export', 'deploy']);

/** True when the line starts with a terminal command rather than JavaScript. */
export function isCommand(line) {
  const w = words(line)[0] || '';
  if (!COMMANDS.has(w)) return false;
  // "test(1)" or "open = 2" is JavaScript; a command is followed by a space or nothing.
  return new RegExp(`^\\s*${w}(\\s|$)`).test(String(line));
}

/** Builds a bench test from `test <entry> name=value ...`. Throws a plain reason. */
export function testFromWords(rest, entries) {
  const [entryName, ...pairs] = rest;
  const names = Object.keys(entries || {});
  if (!entryName) throw new Error(`Name an entry: ${names.join(', ') || 'compile first'}.`);
  const entry = entries[entryName];
  if (!entry) throw new Error(`There is no entry ${entryName}. The entries are ${names.join(', ')}.`);
  const t = newTest(entryName);
  for (const pair of pairs) {
    const i = pair.indexOf('=');
    if (i < 1) throw new Error(`Write arguments as name=value, not ${pair}.`);
    const k = pair.slice(0, i);
    const v = pair.slice(i + 1);
    if (k === 'input') t.input = v;
    else if (k === 'out') t.outputs = [{ kind: 'same', amount: v, state: {}, redeem: '' }];
    else if (k === 'locktime') t.lockTime = v;
    else if (k === 'expect') { if (!['pass', 'refuse'].includes(v)) throw new Error('expect is pass or refuse.'); t.expect = v; }
    else if (entry.params.some((p) => p.name === k)) t.args[k] = v;
    else throw new Error(`${entryName} has no argument ${k}. Its arguments are ${entry.params.map((p) => p.name).join(', ') || 'none'}.`);
  }
  return t;
}

const typeText = (t) => (t ? `${t.kind}${t.len ? `[${t.len}]` : ''}` : '');

/** The text of a compile for the terminal. */
export function compileText(c) {
  const lines = [`${c.name}: ${c.size} bytes`];
  for (const e of Object.values(c.entries || {})) lines.push(`  ${e.name}(${e.params.map((p) => `${typeText(p.type)} ${p.name}`).join(', ')})`);
  return lines;
}

/**
 * Runs one line. ctx gives what the Studio page can do:
 *   pages(), openPage(path), files, repl(code, mode) -> { ok, text }, hasPreview,
 *   compile() -> { name, size, entries }, test(test) -> runTest result, sim() -> state,
 *   setSim(patch), emit(name, data)
 * Returns [{ kind: 'out' | 'err' | 'note', text }]. 'clear' returns [{ kind: 'clear' }].
 */
export async function runLine(line, ctx) {
  const text = String(line || '').trim();
  if (!text) return [];
  const out = (t) => ({ kind: 'out', text: t });
  const err = (t) => ({ kind: 'err', text: t });
  const note = (t) => ({ kind: 'note', text: t });
  if (!isCommand(text)) {
    if (!ctx.hasPreview) return [err('JavaScript runs in your preview. Sign in and let the preview start, then try again.')];
    const r = await ctx.repl(text, 'auto');
    return [r.ok ? out(r.text) : err(r.text)];
  }
  const [cmd, ...rest] = words(text);
  try {
    if (cmd === 'help') return HELP.map(note);
    if (ctx.extra && ctx.extra[cmd]) return (await ctx.extra[cmd](rest, { out, err, note })) || [];
    if (cmd === 'clear') return [{ kind: 'clear' }];
    if (cmd === 'pages') {
      const list = ctx.pages();
      return list.map((p) => out(`${p.path.padEnd(24)} ${p.title}${p.home ? ' (home)' : `  ?page=${p.path.replace(/\.html$/, '')}`}`));
    }
    if (cmd === 'open') {
      const want = String(rest[0] || 'index').replace(/\.html$/, '');
      const hit = ctx.pages().find((p) => p.path === `${want}.html`);
      if (!hit) return [err(`There is no page ${want}. Type pages to see them.`)];
      ctx.openPage(hit.path);
      return [note(`Showing ${hit.path} in the preview.`)];
    }
    if (cmd === 'run') {
      const f = rest[0];
      if (!f || !/\.m?js$/.test(f)) return [err('Name a .js file, for example run app.js.')];
      if (!ctx.files[f] || ctx.files[f].bytes) return [err(`There is no script ${f}.`)];
      if (!ctx.hasPreview) return [err('Files run in your preview. Sign in and let the preview start, then try again.')];
      const r = await ctx.repl(ctx.files[f].text || '', 'script');
      return [r.ok ? note(`Ran ${f}.`) : err(r.text)];
    }
    if (cmd === 'compile') {
      const c = await ctx.compile();
      return compileText(c).map(out);
    }
    if (cmd === 'test') {
      const c = await ctx.compile();
      const t = testFromWords(rest, c.entries);
      const r = await ctx.test(t);
      const lines = [r.ok ? out(`${t.entry}: ${r.accepted ? 'accepted' : 'refused'}, as expected.`) : err(`${t.entry}: ${r.accepted ? 'accepted' : 'refused'}, but the test expected it to ${t.expect === 'refuse' ? 'fail' : 'pass'}.`)];
      lines.push(note(r.text));
      if (r.scriptBytes) lines.push(note(`Unlock script ${r.scriptBytes} bytes, fee about ${kasText(BigInt(Math.round(Number(r.fee) || 0)))} KAS. Nothing was sent.`));
      return lines;
    }
    if (cmd === 'sim') {
      const [what, ...args] = rest;
      if (!what) {
        const s = ctx.sim();
        return [
          out(`DAA score: ${s.daa ? s.daa : 'the real chain tip'}`),
          out(`Wallet: ${s.wallet === undefined ? 'the real wallet' : s.wallet || 'not connected'}`),
          note('Signing and sending never happen in the preview.'),
        ];
      }
      if (what === 'off') { ctx.setSim({ daa: '', wallet: undefined }); return [note('The preview uses the real chain tip and wallet again.')]; }
      if (what === 'daa') {
        if (!/^\d{1,15}$/.test(String(args[0] || ''))) return [err('Write a whole DAA score, for example sim daa 120000000.')];
        ctx.setSim({ daa: args[0] }); return [note(`Covex.chain.tip() now answers DAA score ${args[0]}.`)];
      }
      if (what === 'wallet') {
        const a = String(args[0] || '');
        if (a === 'none') { ctx.setSim({ wallet: '' }); ctx.emit('wallet', { address: null }); return [note('The preview acts as if no wallet is connected.')]; }
        if (!/^kaspa:[a-z0-9]{61,63}$/.test(a)) return [err('Write a kaspa: address, or none.')];
        ctx.setSim({ wallet: a }); ctx.emit('wallet', { address: a }); return [note(`The preview acts as if ${a} is connected.`)];
      }
      if (what === 'emit') {
        const name = args[0];
        if (!name || !/^[a-z][a-z0-9_.-]{0,39}$/i.test(name)) return [err('Name the event, for example sim emit wallet {"address":null}.')];
        let data = null;
        if (args.length > 1) { try { data = JSON.parse(args.slice(1).join(' ')); } catch { return [err('The data after the name must be JSON.')]; } }
        ctx.emit(name, data); return [note(`Sent ${name} to your page.`)];
      }
      return [err('sim takes daa, wallet, emit or off. Type help.')];
    }
  } catch (e) {
    return [err(String(e?.message || e))];
  }
  return [err('Type help to see what the terminal can do.')];
}
