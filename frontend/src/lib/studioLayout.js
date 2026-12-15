// A first page made from the covenant itself: its name, what it holds, and one
// wired button per entry it declares. Every block is an ordinary Studio tool,
// so the person edits or removes any of it. Nothing here is a stored page.
import { defaultEntryButtonText, humanEntryLabel, typeLabel } from './entryArgs.js';

export const COVENANT_LAYOUTS = Object.freeze([
  { id: 'column', label: 'One column' },
  { id: 'split', label: 'Two columns' },
]);

const ZONE = 'items';

function clean(value, max) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim().slice(0, max);
}

function words(name) {
  return clean(name, 40).replace(/_+/g, ' ').trim();
}

function entryLine(entry, human) {
  if (human.note) return human.note;
  const args = Array.isArray(entry.args) ? entry.args : [];
  const typed = args.filter((a) => !/^sig$/i.test(String(typeof a.type === 'string' ? a.type : a.type?.kind || '')));
  const signs = typed.length !== args.length;
  if (!typed.length) return signs ? 'One step. Your wallet adds the signature.' : 'One step. Nothing to fill in.';
  const list = typed.map((a) => `${words(a.name)} (${typeLabel(a.type)})`).join(', ');
  return `Fill in ${list}.${signs ? ' Your wallet adds the signature.' : ''}`;
}

/** Studio page data for these locks. locks: [{ name, entries: [{ name, args }] }]. */
export function covenantLayout(locks, { layout = 'column', title = '' } = {}) {
  const rows = (Array.isArray(locks) ? locks : []).filter(Boolean);
  const split = layout === 'split';
  let n = 0;
  const id = (type) => `${type}-cov${(n += 1).toString(36)}`;
  const zones = {};
  const block = (type, props, children) => {
    const b = { type, props: { id: id(type), ...props } };
    if (children) zones[`${b.props.id}:${ZONE}`] = children;
    return b;
  };
  const name = clean(title, 80) || clean(rows[0]?.name, 80) || 'Kaspa covenant';
  const allEntries = rows.flatMap((lock, index) => (lock.entries || []).map((entry) => ({ lock, index, entry, human: humanEntryLabel(entry.name) })));
  const visible = allEntries.filter((e) => e.human.role !== 'delegate');
  const labels = [...new Set(visible.map((e) => e.human.label))];
  const summary = labels.length
    ? `This covenant can be spent ${labels.length === 1 ? 'one way' : `${labels.length} ways`}: ${labels.join(', ')}. Each button below prepares a request for Covex Wallet.`
    : 'This page reads the covenant on Kaspa. Its script decides who can spend it.';

  const hero = block('Stack', { gap: 'half', align: 'left' }, [
    block('Text', { text: 'Kaspa covenant', tone: 'quiet', align: 'left' }),
    block('Heading', { text: name, size: 'xl', align: 'left' }),
    block('Text', { text: summary, tone: 'body', align: 'left' }),
  ]);
  const facts = rows.slice(0, 4).flatMap((lock, index) => [
    block('CoinValue', { lock: index, field: 'amount', label: rows.length > 1 ? `Held in lock ${index + 1}` : 'Held in this covenant' }),
    block('CoinValue', { lock: index, field: 'address', label: 'Address' }),
  ]);
  const factPanel = block('Stack', { gap: 'space', align: 'left', surface: 'panel' }, facts);

  const card = ({ index, entry, human }) => block('Stack', { gap: 'half', align: 'left', surface: 'panel' }, [
    block('Heading', { text: human.label, size: 'sm', align: 'left' }),
    block('Text', { text: entryLine(entry, human), tone: 'quiet', align: 'left' }),
    block('EntryButton', { lock: index, entry: entry.name, label: defaultEntryButtonText(entry.name) }),
  ]);
  const cards = allEntries.map(card);
  const actions = cards.length
    ? (split || cards.length > 1 ? block('Grid', { columns: split ? '2' : (cards.length > 2 ? '2' : String(Math.max(2, cards.length))), gap: 'space' }, cards) : cards[0])
    : block('Text', { text: 'No entry of this covenant is on this device, so no button is placed. Compile its source on Build to list them.', tone: 'quiet', align: 'left' });

  const content = [
    split ? block('Grid', { columns: '2', gap: 'double' }, [hero, factPanel]) : hero,
    ...(split ? [] : [factPanel]),
    block('Spacer', { size: 'sm' }),
    block('Heading', { text: 'Actions', size: 'md', align: 'left' }),
    actions,
  ];
  return {
    content,
    root: { props: { space: 'comfortable', radius: 'medium', maxWidth: split ? 'standard' : 'reading', typeScale: 'medium' } },
    zones,
  };
}
