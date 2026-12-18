const T = {
  bg: 'var(--c-bg, #05090d)', surface: 'var(--c-surface, #0b1218)', raised: 'var(--c-raised, #111b23)', line: 'var(--c-line, rgba(255,255,255,.14))',
  text: 'var(--c-text, #e9f1f6)', muted: 'var(--c-muted, #9fb0bd)', accent: 'var(--c-accent, #49eacb)', accent2: 'var(--c-accent-2, #7aa7ff)', ink: 'var(--c-ink, #021a14)',
  good: 'var(--c-good, #49eacb)', bad: 'var(--c-bad, #ff8a8a)', warn: 'var(--c-warn, #ffd479)', r: 'var(--r, 14px)', rs: 'var(--r-s, 10px)', mono: 'var(--f-mono, ui-monospace, monospace)', ease: 'var(--ease, cubic-bezier(.16,1,.3,1))',
};

const cls = (c) => String(c || 'b').replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'b';

export const BLOCKS = [
  ['terms', 'Contract terms', 'Expandable conditions, deadlines and refunds'],
  ['review', 'Transaction summary', 'Read-only amount, fee and recipient fields'],
  ['availability', 'Unavailable action', 'Explain a disabled action to all visitors'],
  ['buttons', 'Buttons', 'Main, quiet and danger, with every state'],
  ['stat', 'Locked stat', 'A live number with its label'],
  ['seat', 'Player seat', 'Name, clock and whose turn it is'],
  ['board', 'Board', 'A square grid of playable cells'],
  ['clock', 'Two clocks', 'Each side with its own time'],
  ['ladder', 'Ladder', 'Ranked players with scores'],
  ['dialog', 'Confirm sheet', 'A native dialog with X and Esc'],
  ['countdown', 'Countdown', 'A ring that fills as the time runs'],
  ['tabs', 'Tabs', 'Keyboard friendly sections'],
  ['toast', 'Status line', 'Short messages screen readers hear'],
];

export function blockCode(kind, name, opts = {}) {
  const c = cls(name);
  const n = Math.max(3, Math.min(10, Number(opts.size) || 8));
  const focus = '.' + c + ' :focus-visible{outline:2px solid ' + T.accent + ';outline-offset:3px}';
  switch (kind) {
    case 'terms': return {
      html: '<details class="' + c + '">\n  <summary>Contract terms</summary>\n  <dl>\n    <dt>Spending conditions</dt><dd data-terms="conditions">Not provided</dd>\n    <dt>Deadline</dt><dd data-terms="deadline">Not provided</dd>\n    <dt>Refund policy</dt><dd data-terms="refund">Not provided</dd>\n  </dl>\n</details>',
      css: '.' + c + '{background:' + T.surface + ';border:1px solid ' + T.line + ';border-radius:' + T.rs + ';padding:8px 16px;color:' + T.text + '}\n.' + c + ' summary{min-height:44px;line-height:44px;font-weight:600;cursor:pointer}\n.' + c + ' dt{color:' + T.muted + '}\n.' + c + ' dd{margin:4px 0 16px;overflow-wrap:anywhere}\n' + focus,
    };
    case 'review': return {
      html: '<dl class="' + c + '" aria-label="Transaction summary">\n  <dt>Recipient</dt><dd data-review="recipient">Unavailable</dd>\n  <dt>Amount</dt><dd data-review="amount">Unavailable</dd>\n  <dt>Network fee</dt><dd data-review="fee">Unavailable</dd>\n</dl>',
      css: '.' + c + '{display:grid;grid:auto-flow / auto minmax(0,1fr);gap:14px;padding:16px;border:1px solid ' + T.line + ';border-radius:' + T.rs + ';color:' + T.text + '}\n.' + c + ' dt{color:' + T.muted + '}\n.' + c + ' dd{margin:0;text-align:end;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}',
    };
    case 'availability': return {
      html: '<div class="' + c + '">\n  <button type="button" disabled aria-describedby="' + c + '-reason">Continue</button>\n  <p id="' + c + '-reason" role="status">Action unavailable until the contract state is verified.</p>\n</div>',
      css: '.' + c + ' button{background:' + T.accent + ';color:' + T.ink + ';border:0;border-radius:' + T.rs + ';min-height:44px;padding:0 20px;font:inherit;cursor:pointer}\n.' + c + ' button:disabled{background:' + T.raised + ';color:' + T.muted + ';cursor:not-allowed}\n.' + c + ' p{color:' + T.muted + ';line-height:1.55;margin-top:8px}\n' + focus,
    };
    case 'buttons': return {
      html: '<div class="' + c + '">\n  <button class="' + c + '-main" type="button">Join the game</button>\n  <button class="' + c + '-quiet" type="button">Watch</button>\n  <button class="' + c + '-danger" type="button">Cancel game</button>\n  <button class="' + c + '-main" type="button" disabled>Waiting</button>\n</div>',
      css: '.' + c + '{display:flex;flex-wrap:wrap;gap:12px}\n.' + c + ' button{min-height:44px;padding:0 20px;border-radius:' + T.rs + ';border:0;font:600 1rem/1 var(--f-text,system-ui);cursor:pointer;transition:transform .18s ' + T.ease + ',background-color .18s,box-shadow .18s}\n.' + c + '-main{background:' + T.accent + ';color:' + T.ink + '}\n.' + c + '-main:hover{filter:brightness(1.08)}\n.' + c + '-quiet{background:transparent;color:' + T.text + ';box-shadow:inset 0 0 0 1px ' + T.line + '}\n.' + c + '-quiet:hover{box-shadow:inset 0 0 0 1px ' + T.accent + '}\n.' + c + '-danger{background:transparent;color:' + T.bad + ';box-shadow:inset 0 0 0 1px currentColor}\n.' + c + ' button:active{transform:translateY(1px) scale(.98)}\n.' + c + ' button:disabled{opacity:.5;cursor:not-allowed;transform:none;filter:none}\n' + focus,
    };
    case 'stat': return {
      html: '<div class="' + c + '" role="group" aria-label="Locked">\n  <span class="' + c + '-label"><span class="' + c + '-dot" aria-hidden="true"></span>Locked now</span>\n  <strong class="' + c + '-num" data-covex="locked">1,250.00</strong>\n  <span class="' + c + '-unit">KAS</span>\n</div>',
      css: '.' + c + '{display:grid;grid:auto-flow/auto 1fr;align-items:baseline;gap:4px 10px;padding:20px 22px;border-radius:' + T.r + ';background:' + T.surface + ';box-shadow:inset 0 0 0 1px ' + T.line + ';color:' + T.text + '}\n.' + c + '-label{grid-column:1/-1;display:flex;align-items:center;gap:8px;font:600 .75rem/1.4 ' + T.mono + ';letter-spacing:.1em;text-transform:uppercase;color:' + T.muted + '}\n.' + c + '-dot{width:8px;height:8px;border-radius:50%;background:' + T.good + ';box-shadow:0 0 0 0 ' + T.good + ';animation:' + c + '-pulse 2s infinite}\n.' + c + '-num{font:700 clamp(2rem,1.4rem + 2vw,4rem)/1 var(--f-display,system-ui);font-variant-numeric:tabular-nums;letter-spacing:-.02em}\n.' + c + '-unit{font:600 1rem/1 ' + T.mono + ';color:' + T.accent + '}\n@keyframes ' + c + '-pulse{70%{box-shadow:0 0 0 8px transparent}}\n@media (prefers-reduced-motion:reduce){.' + c + '-dot{animation:none}}',
    };
    case 'seat': return {
      html: '<div class="' + c + '" data-turn="true">\n  <span class="' + c + '-face" aria-hidden="true">W</span>\n  <span class="' + c + '-who"><strong>White</strong><span class="' + c + '-addr">kaspa:qr7a…9x2f</span></span>\n  <span class="' + c + '-time" aria-label="Time left">09:41</span>\n</div>',
      css: '.' + c + '{display:grid;grid:auto-flow/auto 1fr auto;align-items:center;gap:14px;padding:12px 16px;border-radius:' + T.r + ';background:' + T.surface + ';box-shadow:inset 0 0 0 1px ' + T.line + ';color:' + T.text + ';transition:box-shadow .25s ' + T.ease + '}\n.' + c + '[data-turn="true"]{box-shadow:inset 0 0 0 2px ' + T.accent + ',0 0 32px -12px ' + T.accent + '}\n.' + c + '-face{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:' + T.raised + ';font:700 1rem/1 var(--f-display,system-ui)}\n.' + c + '-who{display:grid;gap:2px;min-width:0}\n.' + c + '-addr{font:500 .8rem/1.3 ' + T.mono + ';color:' + T.muted + ';overflow-wrap:anywhere}\n.' + c + '-time{font:700 1.5rem/1 ' + T.mono + ';font-variant-numeric:tabular-nums}\n.' + c + '[data-turn="true"] .' + c + '-time{color:' + T.accent + '}',
    };
    case 'board': return {
      html: '<div class="' + c + '" role="grid" aria-label="Board" style="--n:' + n + '">\n' + Array.from({ length: n * n }, (_, i) => '  <button class="' + c + '-cell" type="button" role="gridcell" aria-label="' + String.fromCharCode(97 + (i % n)) + (n - Math.floor(i / n)) + '"></button>').join('\n') + '\n</div>',
      css: '.' + c + '{container-type:inline-size;display:grid;grid:auto-flow/repeat(var(--n),1fr);width:min(100%,80svh);aspect-ratio:1;border-radius:' + T.rs + ';overflow:clip;box-shadow:0 0 0 1px ' + T.line + ',0 30px 80px -30px rgba(0,0,0,.8)}\n.' + c + '-cell{border:0;padding:0;min-width:0;background:' + T.surface + ';cursor:pointer;transition:background-color .15s}\n.' + c + '-cell:nth-child(' + (n % 2 ? '2n' : '4n+2') + '),.' + c + '-cell:nth-child(4n+' + (n % 2 ? 4 : 3) + '){background:' + T.raised + '}\n.' + c + '-cell:hover{background:color-mix(in oklab,' + T.accent + ' 22%,' + T.surface + ')}\n.' + c + '-cell[aria-selected="true"]{box-shadow:inset 0 0 0 3px ' + T.accent + '}\n.' + c + '-cell:focus-visible{outline:2px solid ' + T.accent + ';outline-offset:-4px}',
    };
    case 'clock': return {
      html: '<div class="' + c + '">\n  <div class="' + c + '-side" data-on="true"><span>White</span><strong>04:59</strong></div>\n  <div class="' + c + '-side"><span>Black</span><strong>05:00</strong></div>\n</div>',
      css: '.' + c + '{display:grid;grid:auto-flow/1fr 1fr;gap:10px}\n.' + c + '-side{display:grid;gap:6px;padding:16px;border-radius:' + T.r + ';background:' + T.surface + ';box-shadow:inset 0 0 0 1px ' + T.line + ';color:' + T.muted + ';transition:all .25s ' + T.ease + '}\n.' + c + '-side span{font:600 .75rem/1 ' + T.mono + ';letter-spacing:.1em;text-transform:uppercase}\n.' + c + '-side strong{font:700 clamp(1.6rem,1.2rem + 1.6vw,3.2rem)/1 ' + T.mono + ';font-variant-numeric:tabular-nums;color:' + T.text + '}\n.' + c + '-side[data-on="true"]{background:color-mix(in oklab,' + T.accent + ' 14%,' + T.surface + ');box-shadow:inset 0 0 0 2px ' + T.accent + '}\n.' + c + '-side[data-on="true"] strong{color:' + T.accent + '}',
    };
    case 'ladder': return {
      html: '<ol class="' + c + '">\n' + ['kaspa:qz4…a81c', 'kaspa:qp9…77de', 'kaspa:qr2…0b5a', 'kaspa:qq8…e3f1'].map((a, i) => '  <li><span class="' + c + '-rank">' + (i + 1) + '</span><span class="' + c + '-who">' + a + '</span><span class="' + c + '-score">' + (1840 - i * 115) + '</span></li>').join('\n') + '\n</ol>',
      css: '.' + c + '{list-style:none;margin:0;padding:0;display:grid;gap:6px;counter-reset:r}\n.' + c + ' li{display:grid;grid:auto-flow/2.5rem 1fr auto;align-items:center;gap:12px;padding:10px 14px;border-radius:' + T.rs + ';background:' + T.surface + ';color:' + T.text + '}\n.' + c + ' li:first-child{box-shadow:inset 0 0 0 1px ' + T.accent + '}\n.' + c + '-rank{font:700 1rem/1 var(--f-display,system-ui);color:' + T.muted + '}\n.' + c + ' li:first-child .' + c + '-rank{color:' + T.accent + '}\n.' + c + '-who{font:500 .9rem/1.3 ' + T.mono + ';overflow-wrap:anywhere;min-width:0}\n.' + c + '-score{font:700 1rem/1 ' + T.mono + ';font-variant-numeric:tabular-nums}',
    };
    case 'dialog': return {
      html: '<dialog class="' + c + '" aria-labelledby="' + c + '-t" open>\n  <form method="dialog">\n    <button class="' + c + '-x" value="cancel" aria-label="Close">&times;</button>\n    <h2 id="' + c + '-t">Resign this game?</h2>\n    <p>Your opponent wins the table. The event keeps going.</p>\n    <div class="' + c + '-row"><button value="cancel" class="' + c + '-quiet">Keep playing</button><button value="ok" class="' + c + '-main">Resign</button></div>\n  </form>\n</dialog>',
      css: '.' + c + '{width:min(28rem,calc(100vw - 2rem));padding:24px;border:0;border-radius:' + T.r + ';background:' + T.surface + ';color:' + T.text + ';box-shadow:inset 0 0 0 1px ' + T.line + ',0 40px 120px rgba(0,0,0,.7)}\n.' + c + '::backdrop{background:rgba(0,0,0,.6);backdrop-filter:blur(6px)}\n.' + c + ' form{display:grid;gap:12px}\n.' + c + ' h2{margin:0;padding-right:48px;font:700 1.4rem/1.2 var(--f-display,system-ui)}\n.' + c + ' p{margin:0;color:' + T.muted + '}\n.' + c + '-x{position:absolute;top:12px;right:12px;width:44px;height:44px;border:0;border-radius:50%;background:transparent;color:' + T.text + ';font-size:1.5rem;cursor:pointer}\n.' + c + '-x:hover{background:' + T.raised + '}\n.' + c + '-row{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px}\n.' + c + '-row button{min-height:44px;padding:0 18px;border-radius:' + T.rs + ';border:0;font-weight:600;cursor:pointer}\n.' + c + '-main{background:' + T.bad + ';color:#1a0505}\n.' + c + '-quiet{background:transparent;color:' + T.text + ';box-shadow:inset 0 0 0 1px ' + T.line + '}\n' + focus,
    };
    case 'countdown': return {
      html: '<div class="' + c + '" style="--p:.62" role="timer" aria-label="Closes in 14 minutes">\n  <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44"/><circle class="' + c + '-fill" cx="50" cy="50" r="44" pathLength="1"/></svg>\n  <span class="' + c + '-in"><strong>14:02</strong><span>to close</span></span>\n</div>',
      css: '.' + c + '{position:relative;display:grid;place-items:center;width:min(100%,14rem);aspect-ratio:1;color:' + T.text + '}\n.' + c + ' svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}\n.' + c + ' circle{fill:none;stroke:' + T.raised + ';stroke-width:6}\n.' + c + '-fill{stroke:' + T.accent + '!important;stroke-linecap:round;stroke-dasharray:1;stroke-dashoffset:calc(1 - var(--p));transition:stroke-dashoffset .6s ' + T.ease + '}\n.' + c + '-in{display:grid;justify-items:center;gap:2px}\n.' + c + '-in strong{font:700 clamp(1.6rem,1.2rem + 1.4vw,2.6rem)/1 ' + T.mono + ';font-variant-numeric:tabular-nums}\n.' + c + '-in span{font:600 .75rem/1 ' + T.mono + ';letter-spacing:.1em;text-transform:uppercase;color:' + T.muted + '}',
    };
    case 'tabs': return {
      html: '<div class="' + c + '">\n  <div class="' + c + '-list" role="tablist" aria-label="Sections">\n    <button role="tab" aria-selected="true" type="button">Board</button>\n    <button role="tab" aria-selected="false" type="button">Moves</button>\n    <button role="tab" aria-selected="false" type="button">Rules</button>\n  </div>\n  <div class="' + c + '-panel" role="tabpanel">Pick a tab.</div>\n</div>',
      css: '.' + c + '-list{display:flex;gap:4px;padding:4px;border-radius:calc(' + T.rs + ' + 4px);background:' + T.surface + ';box-shadow:inset 0 0 0 1px ' + T.line + ';width:max-content;max-width:100%;overflow-x:auto}\n.' + c + '-list button{min-height:44px;padding:0 16px;border:0;border-radius:' + T.rs + ';background:transparent;color:' + T.muted + ';font-weight:600;cursor:pointer;white-space:nowrap}\n.' + c + '-list button[aria-selected="true"]{background:' + T.raised + ';color:' + T.text + ';box-shadow:inset 0 0 0 1px ' + T.accent + '}\n.' + c + '-panel{padding:16px 4px;color:' + T.text + '}\n' + focus,
    };
    case 'toast': return {
      html: '<p class="' + c + '" role="status" aria-live="polite"><span class="' + c + '-dot" aria-hidden="true"></span>Move sent. Kaspa confirms it in a second.</p>',
      css: '.' + c + '{display:inline-flex;align-items:center;gap:10px;margin:0;padding:12px 16px;border-radius:999px;background:' + T.raised + ';color:' + T.text + ';box-shadow:inset 0 0 0 1px ' + T.line + ',0 20px 50px -20px rgba(0,0,0,.8);animation:' + c + '-in .4s ' + T.ease + ' both}\n.' + c + '-dot{width:8px;height:8px;border-radius:50%;background:' + T.good + '}\n@keyframes ' + c + '-in{from{opacity:0;transform:translateY(8px)}}\n@media (prefers-reduced-motion:reduce){.' + c + '{animation:none}}',
    };
    default: return { html: '', css: '' };
  }
}
