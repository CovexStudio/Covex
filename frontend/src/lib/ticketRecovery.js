// The public board is reconstructed from the covenant fields. Private backups
// live in a separate namespace and never become the input to Copy kit.
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex } from './redeemer/covenantRedeemer.js';

const FORMAT = 'covex.draw-backup.v1';
const hex = /^[a-f0-9]{64}$/;
const hash = text => bytesToHex(blake2b(new TextEncoder().encode(text), { dkLen:32 }));
const round = kit => hash(JSON.stringify([kit.creator, kit.feeKey, kit.commitment, kit.refundAfter, kit.seedSompi]));
const storage = () => globalThis.localStorage;
const publicKey = (family, page, kit) => `${family}.board.${page || 'local'}.${round(kit)}`;
const privatePrefix = family => family + '.backup.';
const recordKey = record => privatePrefix(record.family) + [record.round, record.seat, record.owner, record.digest].join('.');
const secretValid = text => typeof text === 'string' && text.length > 0 && text.length <= 4096;

export function freshDrawSecret() {
  const bytes = new Uint8Array(32);
  if (!globalThis.crypto?.getRandomValues) throw new Error('Secure randomness is unavailable. Use a secure browser.');
  return bytesToHex(globalThis.crypto.getRandomValues(bytes));
}

export function publicBoard(text, { kitAddress, publicKit, tickets }) {
  if (typeof text !== 'string' || text.length > 64 * 1024) return '';
  try {
    const raw = JSON.parse(text);
    if (!Array.isArray(raw?.slots) || raw.slots.length > tickets ||
        ![raw.creator, raw.feeKey, raw.commitment].every(key => typeof key === 'string' && hex.test(key.toLowerCase())) ||
        !/^\d{1,20}$/.test(raw.refundAfter) || !/^\d{1,20}$/.test(raw.seedSompi ?? '0')) return '';
    let empty = false;
    for (const slot of raw.slots) {
      if (!slot) { empty = true; continue; }
      if (empty || ![slot.owner, slot.secretHash].every(key => typeof key === 'string' && hex.test(key.toLowerCase()))) return '';
    }
    const { terms, board } = kitAddress(raw);
    return JSON.stringify(publicKit(terms, board), null, 2);
  } catch { return ''; }
}

export function extendsBoard(from, to) {
  return round(from) === round(to) && from.slots.every((slot,i) => !slot ||
    (slot.owner === to.slots[i]?.owner && slot.secretHash === to.slots[i]?.secretHash));
}

export function openingBoard({ family, page, published, visitor, codec, preferNewerKit, store = storage }) {
  const source = publicBoard(published, codec);
  try {
    if (!source) {
      if (page || visitor || published) return '';
      return publicBoard(store().getItem(family + '.last'),codec) || publicBoard(store().getItem(family),codec);
    }
    // A later refund time or a different creator never supersedes a named event.
    const kit = JSON.parse(source);
    const candidate = publicBoard(store().getItem(publicKey(family,page,kit)),codec);
    if (candidate && extendsBoard(kit,JSON.parse(candidate))) return preferNewerKit(source,candidate);
  } catch { /* blocked storage cannot prevent a visit */ }
  return source;
}

export function rememberBoard({ family, page, text, codec, store = storage }) {
  try {
    const canonical = publicBoard(text,codec);
    if (!canonical) return false;
    const board = JSON.parse(canonical);
    const key = publicKey(family,page,board);
    const old = store().getItem(key);
    if (old && !extendsBoard(JSON.parse(old),board)) return false;
    store().setItem(key,canonical);
    if (!page) store().setItem(family + '.last',canonical);
    return true;
  } catch { return false; }
}

// Seat zero is the creator. Other seats are numbered in sale order.
export function recoveryRecord(family, kit, seat, reveal) {
  const slot = seat === 0 ? { owner:kit.creator, secretHash:kit.commitment } : kit.slots[seat-1];
  if (!Number.isSafeInteger(seat) || seat < 0 || !secretValid(reveal) || hash(reveal) !== slot?.secretHash)
    throw new Error('The saved reveal does not match this draw. Check the original file.');
  return { family, round:round(kit), seat, owner:slot.owner, digest:slot.secretHash, kit, reveal };
}

export function saveDrawRecord(record, store = storage) {
  try {
    const key = recordKey(record);
    const value = JSON.stringify(record);
    const old = store().getItem(key);
    if (old !== null && old !== value) return false;
    if (old === null) store().setItem(key,value);
    return store().getItem(key) === value;
  } catch { return false; }
}

export function privateFile(records, legacy) {
  return JSON.stringify({ format:FORMAT, records, legacy });
}

export function importDrawRecords(text, family, kit) {
  let records;
  try {
    const supplied = JSON.parse(text);
    if (supplied?.format !== FORMAT || !Array.isArray(supplied.records)) throw new Error();
    records = supplied.records.filter(record => record?.family === family && record?.round === round(kit));
    if (supplied.legacy?.family === family) records.push(...legacyMatches(family,kit,supplied.legacy));
    if (!records.length) throw new Error();
    return records.map(row => {
      const match = recoveryRecord(family, kit, row.seat, row.reveal);
      if (recordKey(match) !== recordKey(row)) throw new Error();
      return match;
    });
  } catch { throw new Error('No matching backup for this draw. Check the board and seat first.'); }
}

function legacyMatches(family,kit,{ creator,tickets }) {
  // Early versions kept one unscoped list in purchase order. Accept only
  // entries whose hashes match this board, including its original spelling.
  let list = [];
  try {
    const decoded = JSON.parse(tickets);
    if (Array.isArray(decoded)) list = decoded.filter(secretValid);
  } catch { /* export the original verbatim even if it cannot be parsed */ }
  const byHash = new Map(list.map(text => [hash(text),text]));
  const matches = [];
  if (secretValid(creator) && hash(creator) === kit.commitment) matches.push(recoveryRecord(family,kit,0,creator));
  kit.slots.forEach((slot,i) => {
    const value = slot && byHash.get(slot.secretHash);
    if (value) matches.push(recoveryRecord(family,kit,i+1,value));
  });
  return matches;
}

export function readDrawRecords(family,kit,store=storage) {
  const found = [];
  try {
    const device = store();
    found.push(...legacyMatches(family,kit,{ creator:device.getItem(family+'.secret'), tickets:device.getItem(family+'.tickets') }));
    const prefix = privatePrefix(family) + round(kit) + '.';
    for (let i=0; i<device.length; i++) {
      const key = device.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const row = JSON.parse(device.getItem(key));
        const matched = recoveryRecord(family,kit,row.seat,row.reveal);
        if (recordKey(matched) === key) found.push(matched);
      } catch { /* leave malformed and superseded records untouched */ }
    }
  } catch { /* offline imports still work */ }
  return found;
}

export function legacyBackup(family,store=storage) {
  let creator, tickets;
  try {
    creator = store().getItem(family+'.secret');
    tickets = store().getItem(family+'.tickets');
  } catch { throw new Error('Device storage is blocked. Try the original browser profile.'); }
  if (!creator && !tickets) throw new Error('No legacy records are available in this browser.');
  return privateFile([], { family,creator,tickets });
}

export function currentRecords(family,kit,records) {
  const matched = new Map();
  for (const row of records) {
    if (row.family !== family || row.round !== round(kit)) continue;
    try {
      const match = recoveryRecord(family,kit,row.seat,row.reveal);
      if (recordKey(match) === recordKey(row)) matched.set(match.seat, match);
    } catch { /* different branch of this round */ }
  }
  return [...matched.values()];
}

export function drawReveals(family,kit,records,manualCreator) {
  const matched=new Map(currentRecords(family,kit,records).map(row=>[row.seat,row.reveal]));
  if (manualCreator) matched.set(0, recoveryRecord(family,kit,0,manualCreator).reveal);
  if (!matched.has(0)) throw new Error('Enter the matching creator secret or import its backup.');
  const encode = text => new TextEncoder().encode(text);
  return {
    creatorSecret:encode(matched.get(0)),
    ticketSecrets:kit.slots.map((_,i) => {
      if (!matched.has(i+1)) throw new Error(`Import the matching backup for seat ${i+1} before drawing.`);
      return encode(matched.get(i+1));
    }),
  };
}

export function downloadDrawFile(text) {
  const url = URL.createObjectURL(new Blob([text], { type:'application/json' }));
  try {
    const link=document.createElement('a');
    link.href=url;
    link.download='covex-private-draw-backup.json';
    link.click();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
}

// A rejected request or an older round may no longer be on the selected
// board. Keep an independent export for the device records of this game.
export function deviceBackup(family, store=storage) {
  const device=store(), prefix=privatePrefix(family);
  const items=[];
  for (let i=0;i<device.length;i++) {
    const key=device.key(i);
    if (!key?.startsWith(prefix)) continue;
    try {
      const row=JSON.parse(device.getItem(key));
      const match=recoveryRecord(family,row.kit,row.seat,row.reveal);
      if (recordKey(match)===key) items.push(match);
    } catch { /* never rewrite an unreadable record */ }
  }
  if (!items.length) throw new Error('No matching device backups.');
  return privateFile(items);
}

export function boardFromFile(text,family,codec) {
  try {
    const doc=JSON.parse(text);
    if (doc.format!==FORMAT || !Array.isArray(doc.records)) return '';
    const records=doc.records.filter(row=>row?.family===family);
    const first=records[0];
    if (!first || records.some(row=>row.round!==first.round)) return '';
    const largest=records.reduce((a,b)=>a.kit.slots.filter(Boolean).length>b.kit.slots.filter(Boolean).length?a:b);
    const source=publicBoard(JSON.stringify(largest.kit),codec);
    if (!source) return '';
    importDrawRecords(text,family,JSON.parse(source));
    return source;
  } catch { return ''; }
}
