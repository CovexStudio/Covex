import { afterEach, expect, it, vi } from 'vitest';
import IdeAssets from '../IdeAssets.jsx';
import IdeCrowd from '../IdeCrowd.jsx';
import IdeDesign from '../IdeDesign.jsx';
import { clock, fitSize } from '../ideAssets.js';
import { fontsIn } from '../ideArt.js';
import { writeCrowd } from '../../../lib/crowdEntry.js';

// Exercise the panel handlers in Node with deterministic inputs. Preserve hook
// slots between calls and flush effects after each render, without a browser.
let slot;
vi.mock('react', async original => {
  const memo = (fn, deps) => {
    const cell = slot();
    if (!deps || !cell.deps || deps.some((d, i) => !Object.is(d, cell.deps[i]))) {
      cell.deps = deps;
      cell.value = fn();
    }
    return cell.value;
  };
  const effect = (fn, deps) => {
    const cell = slot();
    memo(() => { cell.run = () => { cell.cleanup?.(); cell.cleanup = fn(); }; }, deps);
  };
  return {
    ...await original(), useMemo: memo, useEffect: effect, useLayoutEffect: effect,
    useRef: value => memo(() => ({ current: value }), []),
    useState(initial) {
      const cell = slot();
      if (!('value' in cell)) cell.value = typeof initial === 'function' ? initial() : initial;
      return [cell.value, next => { cell.value = typeof next === 'function' ? next(cell.value) : next; }];
    },
  };
});

const panels = [];
function panel(component, props) {
  const cells = [];
  panels.push(() => cells.forEach(cell => cell.cleanup?.()));
  return (changes = {}) => {
    Object.assign(props, changes);
    let i = 0;
    slot = () => { const index = i++; return cells[index] ??= {}; };
    const tree = component(props);
    cells.forEach(cell => { cell.run?.(); delete cell.run; });
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node?.props) { nodes.push(node); visit(node.props.children); }
    }
    visit(tree);
    return predicate => nodes.find(x => predicate(x.props, x.type));
  };
}
afterEach(() => {
  for (const cleanup of panels.splice(0)) cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function openAsset(path) {
  const file = { bytes: Uint8Array.of(1, 2) };
  const onSave = vi.fn();
  const assets = panel(IdeAssets, { files: { [path]: file }, onSave, setToast: vi.fn() });
  assets()(p => p.title === path).props.onClick();
  const child = assets()(p => p.path === path);
  return { render: panel(child.type, { ...child.props }), onSave };
}

function image(type) {
  vi.useFakeTimers();
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob(done, mime) { done(new Blob([mime], { type: type ?? mime })); },
  }) });
  const result = openAsset('assets/lake.jpg');
  const tree = result.render();
  const img = tree((_, tag) => tag === 'img').props;
  img.ref.current = { naturalWidth: 800, naturalHeight: 400, src: img.src };
  img.onLoad({ currentTarget: img.ref.current });
  return result;
}

it('draws the first crop from inside a full image and positions both axes relative to the preview', () => {
  const { render } = image();
  const box = render()(p => p.className === 'ide-crop-box').props;
  const currentTarget = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 400, height: 201 }) };
  box.ref.current = currentTarget;
  const down = { clientX: 110, clientY: 70.25, currentTarget, pointerId: 1, preventDefault: vi.fn() };
  box.onPointerDown(down);
  box.onPointerMove({ ...down, clientX: 310, clientY: 170.75 });
  box.onPointerUp(down);
  const next = render();
  expect(next(p => p.className === 'ide-crop-rect')?.props.style).toEqual({ left: '25%', top: '25%', width: '50%', height: '50%' });
  const moved = next(p => p.className === 'ide-crop-box').props;
  moved.onPointerDown({ ...down, clientX: 210, clientY: 120.5 });
  moved.onPointerMove({ ...down, clientX: 260, clientY: 120.5 });
  expect(render()(p => p.className === 'ide-crop-rect').props.style.left).toBe('37.5%');
});

it('blocks saving stale bytes during a format change or replacement under the same path', async () => {
  const { render, onSave } = image();
  const save = tree => tree(p => p.children === 'Save as a new file').props;
  render();
  await vi.advanceTimersByTimeAsync(200);
  expect(save(render()).disabled).toBe(false);
  render()(p => p.children === 'PNG').props.onClick();
  expect(save(render()).disabled).toBe(true);
  await save(render()).onClick();
  expect(onSave).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  await save(render()).onClick();
  expect(onSave).toHaveBeenCalledWith('assets/lake-small.png', new TextEncoder().encode('image/png'), '');
  const loading = render({ file: { bytes: Uint8Array.of(3) } });
  expect(loading(p => p.children === 'Save as a new file')?.props.disabled ?? true).toBe(true);
});

it('rejects a silent PNG fallback when a WebP output was requested', async () => {
  const { render } = image('image/png');
  render();
  await vi.advanceTimersByTimeAsync(200);
  const next = render();
  expect(next(p => p.children === 'Replace this file').props.disabled).toBe(true);
  expect(next(p => p.children === 'Working')).toBeUndefined();
});

it('bounds output dimensions and carries rounded frame times to the next minute', () => {
  expect(fitSize(500, 300, -20)).toEqual({ w: 500, h: 300 });
  expect(fitSize(500, 300, 0.1)).toEqual({ w: 1, h: 1 });
  expect(clock(59.99)).toBe('1:00.0');
  expect(clock(9.99)).toBe('0:10.0');
  expect(clock(Infinity)).toBe('0:00.0');
});

it('releases the prior font face and ignores a late preview after leaving the asset', async () => {
  const fonts = { add: vi.fn(), delete: vi.fn() };
  vi.stubGlobal('document', { fonts });
  const pending = [];
  vi.stubGlobal('FontFace', class {
    load() { return new Promise(resolve => pending.push(() => resolve(this))); }
  });
  const { render } = openAsset('assets/title.woff2');
  render();
  await Promise.resolve();
  pending.shift()();
  await Promise.resolve();
  expect(fonts.add).toHaveBeenCalledTimes(1);
  render({ file: { bytes: Uint8Array.of(2) } });
  expect(fonts.delete).toHaveBeenCalledWith(fonts.add.mock.calls[0][0]);
  await Promise.resolve();
  panels.pop()();
  pending.shift()();
  await Promise.resolve();
  expect(fonts.add).toHaveBeenCalledTimes(1);
});

it('reports a rejected font instead of leaving the preview loading', async () => {
  vi.stubGlobal('document', { fonts: {} });
  vi.stubGlobal('FontFace', class { constructor() { throw Error('unsupported'); } });
  const { render } = openAsset('assets/title.woff2');
  render();
  await Promise.resolve();
  await Promise.resolve();
  expect(render()(p => p.className === 'ide-fine').props.children.join(' ')).toMatch(/could not|unavailable/i);
});

it('does not apply the previous covenant contribution or counter to a new source', () => {
  const src = 'contract Event(int initial) {\n    int participants = initial;\n' +
    'entry enter(int amount) { require(tx.outputs[0].value == tx.inputs[0].value + amount); ' +
    'validateOutputState(0, State { participants: participants + 1 }); }\n}\n';
  const first = writeCrowd(src, { entryKas: '17.5', counter: 'participants' });
  expect(first.ok).toBe(true);
  const onWrite = vi.fn();
  const render = panel(IdeCrowd, { source: first.source, hasSource: true, onWrite });
  const field = (tree, name) => tree(p => p['data-testid'] === 'ide-crowd-' + name).props;
  expect(field(render(), 'kas').value).toBe('17.5');
  const second = src.replaceAll('participants', 'joined');
  render({ source: second });
  expect(field(render(), 'count').value).toBe('joined');
  expect(field(render(), 'kas').value).toBe('1');
  field(render(), 'kas').onChange({ target: { value: '2.5' } });
  field(render(), 'apply').onClick();
  expect(onWrite).toHaveBeenCalledWith(writeCrowd(second, { entryKas: '2.5', counter: 'joined' }).source);
  render({ source: onWrite.mock.calls[0][0] });
  field(render(), 'on').onChange({ target: { checked: false } });
  field(render(), 'apply').onClick();
  render({ source: onWrite.mock.calls[1][0] });
  expect(field(render(), 'on').checked).toBe(false);
  expect(render()(p => p.role === 'status').props.children).toMatch(/removed/);
});

it('keeps an explicit heading font while tuning spacing and drops it on shuffle', () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const render = panel(IdeDesign, { files: { 'assets/Folio.woff2': { bytes: Uint8Array.of(1) } }, cid: 'sample' });
  const direction = () => render()(p => p.art && p.setOpts).props;
  const initial = direction();
  initial.setArt({ ...initial.art, display: { name: 'Folio', stack: '"Folio", system-ui, sans-serif' } });
  const change = direction();
  expect(change.art.display.name).toBe('Folio');
  change.setOpts(o => ({ ...o, density: 15 }));
  direction();
  expect(direction().art.display.name).toBe('Folio');
  direction().setOpts(o => ({ ...o, n: o.n + 1 }));
  direction();
  expect(direction().art.display.name).not.toBe('Folio');
});

it('keeps the existing asset when a poster cannot be encoded as WebP', async () => {
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob(done) { done(new Blob(['PNG'], { type: 'image/png' })); },
  }) });
  const { render, onSave } = openAsset('assets/lake.mp4');
  const video = render()((_, tag) => tag === 'video').props;
  video.ref.current = { videoWidth: 320, videoHeight: 240, duration: 5, currentTime: 1.5, readyState: 2, src: video.src };
  video.onLoadedMetadata({ currentTarget: video.ref.current });
  await render()(p => p.children === 'Save this frame as a poster').props.onClick();
  expect(onSave).not.toHaveBeenCalled();
});

it('discards late WebP bytes when the more recent PNG conversion finishes first', async () => {
  const { render, onSave } = image();
  const pending = new Map();
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob(done, type) { pending.set(type, () => done(new Blob([type], { type }))); },
  }) });
  render();
  await vi.advanceTimersByTimeAsync(200);
  render()(p => p.children === 'PNG').props.onClick();
  render();
  await vi.advanceTimersByTimeAsync(200);
  pending.get('image/png')();
  await vi.advanceTimersByTimeAsync(0);
  pending.get('image/webp')();
  await vi.advanceTimersByTimeAsync(0);
  await render()(p => p.children === 'Save as a new file').props.onClick();
  expect(onSave).toHaveBeenCalledWith('assets/lake-small.png', new TextEncoder().encode('image/png'), '');
});

it('distinguishes font variants and files sharing the same display name', () => {
  const paths = ['assets/Folio.woff2', 'assets/Folio-Bold.woff2', 'other/Folio.woff'];
  const fonts = fontsIn(Object.fromEntries(paths.map(path => [path, {}])));
  expect(new Set(fonts.map(f => f.stack)).size).toBe(paths.length);
  expect(new Set(fonts.map(f => f.path))).toEqual(new Set(paths));
});

it.each(['Direction', 'Type'])('%s includes selected font files once in the CSS written to the draft', tool => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), confirm: () => true });
  const files = {
    'assets/Folio.woff2': { bytes: Uint8Array.of(1) },
    'assets/Unused.woff': { bytes: Uint8Array.of(2) },
    'style.css': { text: '.author { margin: 0; }' },
  };
  const onWrite = vi.fn((path, text) => { files[path] = { text }; });
  const render = panel(IdeDesign, { files, cid: 'sample', onWrite, setToast: vi.fn() });
  const direction = () => render()(p => p.art && p.setOpts);
  const { art, setArt } = direction().props;
  const face = { name: 'Folio', stack: '"Folio", system-ui, sans-serif' };
  setArt({ ...art, display: face, text: face });
  if (tool === 'Type') render()(p => p.title === 'Font pairing and fluid sizes').props.onClick();
  const child = tool === 'Type' ? render()(p => p.art && p.files && p.onAppend) : direction();
  const edit = panel(child.type, { ...child.props });
  for (let i = 0; i < 2; i++) edit()(p => typeof p.children === 'string' && p.children.endsWith('to style.css')).props.onClick();
  const css = files['style.css'].text;
  expect(css.match(/@font-face/g) || []).toHaveLength(1);
  expect(css).toContain('font-family: "Folio"');
  expect(css).toContain('url("assets/Folio.woff2") format("woff2")');
  expect(css).not.toContain('Unused.woff');
  expect(css).toContain('.author { margin: 0; }');
});
