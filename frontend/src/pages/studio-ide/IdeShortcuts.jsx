const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const M = MAC ? 'Cmd' : 'Ctrl';
const SHORTCUTS = [
  ['Studio', [[`${M} K`, 'Commands'], [`${M} P`, 'Open a file by name'], [`${M} /`, 'This sheet'], [`${M} B`, 'Show or hide the side panel'], [`${M} J`, 'Show or hide the console'], [`${M} Shift Enter`, 'Run the page checks'], ['Alt 1 to 0', 'Switch tools']]],
  ['Go to a tool', [['G F', 'Files'], ['G S', 'Search'], ['G A', 'Assets'], ['G P', 'Pages'], ['G D', 'Design'], ['G Y', 'Style'], ['G C', 'Covenant'], ['G T', 'Transactions'], ['G M', 'Simulate'], ['G E', 'Steps'], ['G R', 'Data'], ['G K', 'SDK'], ['G V', 'Versions'], ['G L', 'Deploy']]],
  ['Files', [[`${M} S`, 'Save and keep a version'], [`${M} Shift F`, 'Find in all files'], [`${M} Shift E`, 'Export the project as .zip']]],
  ['Editor', [[`${M} F`, 'Find and replace in this file'], ['Shift Alt F', 'Format this file'], [`${M} Alt G`, 'Go to a line'], [`${M} G`, 'Next match'], [`${M} D`, 'Select the next match too'], [`${M} Z`, 'Undo'], [`${M} Shift Z`, 'Redo'], ['Alt Up or Down', 'Move a line'], [`${M} ]`, 'Indent'], ['Ctrl Space', 'Suggest'], [`${M} Shift [`, 'Fold']]],
  ['Canvas', [
    ['V T R O L', 'Select, text, rectangle, ellipse or line'],
    ['Space + drag or arrows', 'Pan without moving layers'],
    ['+ / -', 'Zoom around the center'],
    ['Shift 1 / Shift 2', 'Fit board or selection'],
    ['Arrows / Alt + arrows', 'Move or resize on the board'],
    ['Up / Down', 'Navigate the layer list'],
    ['Shift + Up / Down', 'Extend the layer selection'],
    [`${M} F`, 'Find in the layer list'],
    ['F2', 'Rename the focused layer'],
    [`${M} D`, 'Duplicate selection'],
    [`${M} G / ${M} Shift G`, 'Group or ungroup layers'],
  ]],
  ['Preview', [[`${M} Enter`, 'Reload the preview'], ['Alt R', 'Turn the phone or tablet sideways'], ['Alt Z', 'Fit, half size or full size']]],
];

export default function IdeShortcuts({ onClose }) {
  return (
    <div className="ide-palette-back" onMouseDown={onClose}>
      <div className="ide-sheet" role="dialog" aria-modal="true" aria-labelledby="ide-keys-title" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <div className="ide-sheet-head">
          <h2 id="ide-keys-title" className="ide-sheet-title">Keyboard shortcuts</h2>
          <button type="button" className="ide-icon-btn" aria-label="Close" autoFocus onClick={onClose}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </div>
        <div className="ide-keys">
          {SHORTCUTS.map(([group, rows]) => (
            <section key={group} className="ide-keys-group">
              <h3 className="ide-keys-h">{group}</h3>
              {rows.map(([k, what]) => (
                <div key={k + what} className="ide-keys-row"><span>{what}</span><span className="ide-keys-k">{k.split(' ').map((p, i) => (p === 'to' || p === 'or' ? <span key={i} className="ide-keys-or">{p}</span> : <kbd key={i}>{p}</kbd>))}</span></div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
