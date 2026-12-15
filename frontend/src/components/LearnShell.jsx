// Shared opening for Learn pages that still call a hero. The plate stays off.
// The title is the same size as the other Learn pages.

export function HeroScrim() {
  return null;
}

export function LearnHero({ kicker, title, lede, children, scrim = true, titleClass = 'text-white light:text-slate-900' }) {
  return (
    <header className="relative isolate mx-auto max-w-5xl px-5 sm:px-8 pt-8 sm:pt-12 pb-2">
      {scrim ? <HeroScrim /> : null}
      {kicker ? (
        <p className="relative z-10 mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">{kicker}</p>
      ) : null}
      <h1 className={`relative z-10 h-display max-w-3xl ${titleClass}`}>
        {title}
      </h1>
      {lede ? (
        <p className="lede relative z-10 mt-5 max-w-2xl">{lede}</p>
      ) : null}
      {children ? <div className="relative z-10 mt-6">{children}</div> : null}
    </header>
  );
}

export function LearnPanel({ children, className = '' }) {
  return (
    <div className={`rounded-3xl border border-white/[0.08] bg-[#161618] p-5 sm:p-6 ${className}`}>
      {children}
    </div>
  );
}
