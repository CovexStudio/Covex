// IdePages.jsx (owner 2026-12-09). Multi-page sites: the page list, titles, order, a new page that
// shares the home page's head, and the link each page gets. pages.json keeps order and titles.
import { useState } from 'react';
import { pageList, pagesJsonText, pageFileName, newPageHtml, paramFromPage, PAGES_FILE, HOME } from '../../lib/platform/sitePages.js';

export default function IdePages({ files, current, onShow, onOpenCode, onWrite, onToast, eventPath }) {
  const pages = pageList(files);
  const [name, setName] = useState('');
  const save = (list) => onWrite(PAGES_FILE, pagesJsonText(list));
  const move = (i, d) => {
    const list = [...pages];
    const j = i + d;
    if (j < 1 || j >= list.length || i < 1) return;
    [list[i], list[j]] = [list[j], list[i]];
    save(list);
  };
  const retitle = (path, title) => save(pages.map((p) => (p.path === path ? { ...p, title } : p)));
  const add = (e) => {
    e.preventDefault();
    const path = pageFileName(name);
    if (!path) { onToast('Name the page with letters and digits, for example Rules.'); return; }
    if (files[path]) { onToast(`${path} is already a page.`); return; }
    const title = name.trim().replace(/\.html$/, '');
    onWrite(path, newPageHtml(files[HOME]?.text, title));
    save([...pages, { path, title, home: false }]);
    setName('');
    onShow(path);
  };
  return (
    <div className="ide-pages">
      <p className="ide-fine ide-pad">Every .html file is a page with its own link. Link pages with a normal <code>&lt;a href="rules.html"&gt;</code> or <code>Covex.pages.go('rules')</code>. A page always opens at its top, and the back button returns.</p>
      <ol className="ide-pages-list" aria-label="Pages">
        {pages.map((p, i) => {
          const param = paramFromPage(p.path);
          const link = `${eventPath || '/studio/c/your-event'}${param ? `?page=${param}` : ''}`;
          return (
            <li key={p.path} className={`ide-page${current === p.path ? ' is-on' : ''}`}>
              <div className="ide-page-head">
                <button type="button" className="ide-page-show" aria-pressed={current === p.path} onClick={() => onShow(p.path)}>
                  <span className="ide-page-path">{p.path}</span>
                  <span className="ide-page-role">{p.home ? 'Home' : `Page ${i + 1}`}</span>
                </button>
                <div className="ide-page-acts">
                  {!p.home ? <button type="button" className="ide-icon-btn" aria-label={`Move ${p.path} up`} title="Move up" disabled={i < 2} onClick={() => move(i, -1)}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg></button> : null}
                  {!p.home ? <button type="button" className="ide-icon-btn" aria-label={`Move ${p.path} down`} title="Move down" disabled={i === pages.length - 1} onClick={() => move(i, 1)}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button> : null}
                  <button type="button" className="ide-btn ide-btn-sm" onClick={() => onOpenCode(p.path)}>Code</button>
                </div>
              </div>
              <label className="ide-page-field">
                <span className="ide-fine">Title in the page menu</span>
                <input className="ide-input" value={p.title} maxLength={80} onChange={(e) => retitle(p.path, e.target.value)} aria-label={`Title of ${p.path}`} />
              </label>
              <span className="ide-page-link" title={link}>{link}</span>
            </li>
          );
        })}
      </ol>
      <form className="ide-page-new" onSubmit={add}>
        <input className="ide-input" aria-label="New page name" placeholder="Page name, like Rules" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="ide-btn ide-btn-mint ide-btn-sm">Add page</button>
      </form>
      <p className="ide-fine ide-pad">Your code reads the list with <code>Covex.pages.list()</code> to draw its own nav. Links to the page that is open get <code>aria-current="page"</code> for styling.</p>
    </div>
  );
}
