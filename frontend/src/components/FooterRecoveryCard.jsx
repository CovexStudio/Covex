import { Link } from 'react-router-dom';

/**
 * Fourth footer column. The offline tool is the path that still works if this
 * site is gone. Recover stays in Product: that page needs Covex.
 * Save is a real download of /tools/cold-recovery/20261220-r2/covex-cold-recovery.html.
 */
const ROW =
  'inline-flex min-h-11 lg:min-h-9 items-center text-[14px] lg:text-[13px] text-white/80 light:text-slate-700 hover:text-kaspa-green light:hover:text-teal-700 transition-colors';

export default function FooterRecoveryCard() {
  return (
    <nav aria-label="Offline">
      <p className="site-footer-heading mb-1 lg:mb-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-white/45 light:text-slate-500">
        Offline
      </p>
      <ul className="site-footer-links flex flex-wrap gap-x-5 gap-y-0 lg:flex-col lg:gap-0">
        <li>
          <a
            href="/tools/cold-recovery/20261220-r2/covex-cold-recovery.html"
            download
            className={ROW}
          >
            Save the tool
          </a>
        </li>
        <li>
          <Link to="/tool" className={ROW}>
            covex.studio/tool
          </Link>
        </li>
      </ul>
    </nav>
  );
}
