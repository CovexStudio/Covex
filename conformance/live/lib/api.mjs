export const API = 'https://covex.studio/api';
export async function post(path, body) {
  const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 2000) }; }
  return { status: r.status, body: j };
}
export async function get(path) {
  const r = await fetch(API + path); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 2000) }; }
  return { status: r.status, body: j };
}
export const hexToArr = (h) => Array.from(Buffer.from(h, 'hex'));
export async function kaspaApi(path, opts) {
  const r = await fetch('https://api.kaspa.org' + path, opts); const t = await r.text(); try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; }
}
