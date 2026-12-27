import { TerminalSquare } from '../lib/icons.js';

// Tiny always-mounted Details control. Lives in its own file so App.jsx -> DetailsRail
// does not statically import SiteTerminal.jsx (covenantProfile, atlas, spend parsers)
// onto every homepage visit. Sits on the right of the Explore bar.
export function SiteTerminalInspectButton({ open, onClick, inline = false }) {
  return (
    <button
      type="button"
      data-site-terminal={open ? 'close' : 'open'}
      aria-expanded={inline ? undefined : open}
      aria-controls={inline ? 'covenant-terminal' : 'site-terminal-sheet'}
      aria-label={open ? 'Close details' : 'Open details'}
      onClick={onClick}
      className={open
        ? 'site-terminal-bar-close inline-flex h-12 w-12 items-center justify-center rounded-full border border-white/30 bg-[#16181f] text-[#f7f8fa]'
        : 'inline-flex min-h-12 items-center gap-2 rounded-full border border-white/20 bg-white/[0.12] px-5 text-[15px] font-semibold text-[#f7f8fa]'}
    >
      {open ? (
        <span aria-hidden="true" className="site-terminal-x">×</span>
      ) : (
        <>
          <TerminalSquare size={16} aria-hidden="true" />
          <span>Details</span>
        </>
      )}
    </button>
  );
}

export default SiteTerminalInspectButton;
