import { snapTo } from './ideCanvasFx.js';

const rounded = (n) => Math.round(n * 100) / 100;
const size = (n) => Math.max(1, rounded(n));

// A ratio belongs to the layer, not the current rounded width and height.
// Recomputing it after each one-pixel change introduces cumulative drift.
export function sizePatch(layer, axis, n) {
  if (layer.locked || !Number.isFinite(n)) return {};
  const v = size(n);
  if (!layer.ratio) return { [axis]: v };
  const w = Math.max(1, layer.ratio, axis === 'w' ? v : v * layer.ratio);
  return { w: size(w), h: size(w / layer.ratio) };
}

// Pointer distances are in board units. Project them onto the displayed axes,
// then move the center by half the change so the opposite handle stays fixed.
export function resizeLayer(layer, handle, dx, dy, { turned = true, grid = 0, proportional = false } = {}) {
  if (layer.locked || (!dx && !dy)) return layer;
  const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const sy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const angle = turned ? (layer.r || 0) * Math.PI / 180 : 0;
  const c = Math.cos(angle), s = Math.sin(angle);
  const u = dx * c + dy * s;
  const v = dy * c - dx * s;
  const { w, h, x, y } = layer;
  let dw = sx * u, dh = sy * v;
  if (grid && !angle) {
    if (sx) dw = sx > 0 ? snapTo(x + w + dx, grid) - x - w : x - snapTo(x + dx, grid);
    if (sy) dh = sy > 0 ? snapTo(y + h + dy, grid) - y - h : y - snapTo(y + dy, grid);
  }
  let width = sx ? size(Math.round(w + dw)) : w;
  let height = sy ? size(Math.round(h + dh)) : h;
  if (layer.ratio || proportional) {
    const axis = !sy || (sx && Math.abs(dw / w) > Math.abs(dh / h)) ? 'w' : 'h';
    const ratio = layer.ratio || w / h;
    const patch = sizePatch({ ratio }, axis, axis === 'w' ? width : height);
    width = patch.w;
    height = patch.h;
  }
  const cx = sx * (width - w) / 2;
  const cy = sy * (height - h) / 2;
  return { ...layer, w: width, h: height,
    x: rounded(x + (w - width) / 2 + cx * c - cy * s),
    y: rounded(y + (h - height) / 2 + cx * s + cy * c) };
}

export function rotationFromDrag(layer, start, end, snap) {
  const angle = (p) => Math.atan2(p.y - layer.y - layer.h / 2, p.x - layer.x - layer.w / 2);
  const deg = layer.r + (angle(end) - angle(start)) * 180 / Math.PI;
  const step = snap ? 15 : 1;
  return ((Math.round(deg / step) * step % 360) + 360) % 360;
}

// Optionally center the old artboard inside the new one. Rotation, content,
// percentages, effects timing and the dimensions of locked layers are preserved.
export function resizedBoard(board, width, height, scaleLayers) {
  const w = Math.max(100, Math.min(4000, Math.round(width)));
  const h = Math.max(100, Math.min(8000, Math.round(height)));
  if (!scaleLayers || (board.w === w && board.h === h)) return { ...board, w, h };
  const k = Math.min(w / board.w, h / board.h);
  const x = (w - board.w * k) / 2, y = (h - board.h * k) / 2;
  return { ...board, w, h, items: board.items.map((it) => {
    if (it.locked) return it;
    const copy = { ...it, x: rounded(x + it.x * k), y: rounded(y + it.y * k),
      w: size(k * it.w), h: size(k * it.h) };
    for (const field of ['size', 'radius', 'strokeW', 'pad', 'ls', 'shadow', 'blur']) {
      if (Number.isFinite(it[field])) copy[field] = rounded(it[field] * k);
    }
    return copy;
  }) };
}

// Space complete, unrotated layer groups in board units. Preserve the selection
// origin where possible and keep the far edge inside the board. A partial group,
// a locked layer or an impossible fit must never silently change the layout.
export function spaceLayers(board, ids, axis, gap) {
  const size=axis==='x'?'w':'h';
  if (!['x','y'].includes(axis)||!Number.isInteger(gap)||gap<0) return {error:'Use a whole pixel gap.'};
  const selected=new Set(ids);
  const groups=new Map();
  for(const item of board.items){
    if (!selected.has(item.id)) continue;
    if (item.locked || item.hidden || item.r) return {error:'Choose visible, unlocked layers without rotation.'};
    const key=item.group?'group:'+item.group:'layer:'+item.id;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(item);
  }
  if(board.items.some(item=>item.group && !selected.has(item.id) && groups.has('group:'+item.group))){
    return {error:'Select the entire group to adjust spacing.'};
  }
  if(groups.size<2)return {error:'Select at least two separate layers or groups.'};
  const rows=Array.from(groups.values(),items=>{
    const start=Math.min(...items.map(item=>item[axis]));
    return {items,start,length:Math.max(...items.map(item=>item[axis]+item[size]))-start};
  }).sort((a,b)=>a.start-b.start);
  const length=rows.reduce((n,row)=>n+row.length,0)+gap*(rows.length-1);
  if (length>board[size])return {error:'These layers need more space. Reduce the gap or enlarge the board.'};
  let at=Math.max(0,Math.min(rows[0].start,board[size]-length));
  const move=new Map();
  for(const row of rows){
    for(const item of row.items)move.set(item,at-row.start);
    at+=row.length+gap;
  }
  return {items:board.items.map(item=>move.get(item)?{...item,[axis]:item[axis]+move.get(item)}:item)};
}
