import { useLocation, useNavigate } from 'react-router-dom';
import { hashTargetId } from '../lib/scrollToHash.js';
import { keepScrollOnNextNavigation } from '../lib/scrollToTop.js';
import edition from '../lib/roadmapEdition.json';
import './roadmap.css';

const notes = 'https://github.com/CovexStudio/Covex/blob/main/docs/evolving-with-kaspa.md';
const reviewDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
}).format(new Date(edition.reviewed));

// These are bookmarks into a document. They never select a runtime or a network.
function reference(search, fragment) {
  const values = new URLSearchParams(search);
  const known = (name, keys) => {
    const choices = values.getAll(name);
    return choices.length === 1 && keys.includes(choices[0]) ? choices[0] : '';
  };
  const area = known('area', edition.legacy.areas);
  const opcode = known('opcode', edition.legacy.opcodes);
  const filters = new URLSearchParams();
  if (area) filters.set('area', area);
  if (opcode) filters.set('opcode', opcode);
  const legacy = ['history', 'opcodes', 'mainnet'].includes(fragment) ? fragment : '';
  const target = opcode.toLowerCase() || area || legacy;
  return { href: target ? notes + '#' + target : notes, search: filters.toString() };
}

function Milestone({ item, expanded, toggle }) {
  const { id, anchor, title, summary, detail, status } = item;
  return (
    <div className="rm-milestone" data-milestone={id}>
      <h2 data-title-plain="">
        <button type="button" className="rm-toggle" id={anchor} data-focus-fragment=""
          aria-labelledby={'title-' + id} aria-describedby={'summary-' + id + ' status-' + id}
          aria-expanded={expanded} aria-controls={'detail-' + id} onClick={toggle}>
          <span className="rm-number" aria-hidden="true">{id}</span>
          <span id={'title-' + id} className="rm-title">{title}</span>
          <span id={'summary-' + id} className="rm-summary">{summary}</span>
          <span id={'status-' + id} className="rm-status">{status}</span>
          <span className="rm-indicator" aria-hidden="true" />
        </button>
      </h2>
      <p className="rm-detail" id={'detail-' + id} hidden={!expanded}>{detail}</p>
    </div>
  );
}

export default function Roadmap() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const target = hashTargetId(hash);
  const source = reference(search, target);
  // A shared fragment opens one milestone. Local toggles keep the reader's
  // position and let Back and Forward restore any combination of rows.
  const bookmarked = edition.milestones.find(item => item.anchor === target);
  const saved = Array.isArray(state?.roadmapRows) ? state.roadmapRows : [];
  const expanded = item => bookmarked ? bookmarked === item : saved.includes(item.id);
  function toggle(item) {
    const rows = edition.milestones.filter(row => row === item ? !expanded(row) : expanded(row));
    keepScrollOnNextNavigation();
    navigate({ pathname, search: source.search, hash: '' }, {
      state: { roadmapRows: rows.map(row => row.id) },
    });
  }

  return (
    <article className="cx-readme rm-page" data-testid="covex-roadmap" aria-labelledby="rm-heading">
      <header className="rm-intro">
        <h1 className="h-display" id="rm-heading">{edition.title}</h1>
        <p className="lede">{edition.intro}</p>
      </header>
      <div className="rm-story" id="tracks" tabIndex={-1} data-focus-fragment="">
        {edition.milestones.map(item => (
          <Milestone key={item.id} item={item} expanded={expanded(item)} toggle={() => toggle(item)} />
        ))}
      </div>
      <div className="rm-end">
        <h2 id="open-future" data-title-plain="" tabIndex={-1} data-focus-fragment="">{edition.closing}</h2>
        <p>{edition.outlook}</p>
        <div className="rm-review" id="review" tabIndex={-1} data-focus-fragment="">
          <span>Last reviewed <time dateTime={edition.reviewed}>{reviewDate}</time></span>
          <span id="history"><span id="mainnet"><span id="opcodes">
            <a href={source.href} rel="noreferrer" referrerPolicy="no-referrer">Technical notes</a>
          </span></span></span>
        </div>
      </div>
    </article>
  );
}
